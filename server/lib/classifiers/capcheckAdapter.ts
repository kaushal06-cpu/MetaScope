import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type * as OrtTypes from 'onnxruntime-node';
import {
  DEFAULT_UNCERTAIN_HIGH,
  DEFAULT_UNCERTAIN_LOW,
  classifyProbabilityBand,
  rgb24ToClipNchwTensor,
  sigmoid,
  validateModelPreprocessing,
  verifyFileSha256,
  type ImageClassifierOutput,
} from '../onnxClassifier';
import { config } from '../../config';
import type { ClassifierDescriptor, ImageForensicClassifier } from './registry';

interface CapcheckMeta {
  modelName: string;
  repoId: string;
  revision: string;
  file: string;
  localFile: string;
  version: string;
  license: string;
  architecture: string;
  sha256: string;
  sizeBytes: number;
  preprocessing: {
    size: number;
    imageMean: [number, number, number];
    imageStd: [number, number, number];
  };
  trainingScope: string;
}

const MODELS_DIR = config.modelsDir;
const CAPCHECK_META_PATH = path.join(MODELS_DIR, 'capcheck-meta.json');
const DEFAULT_CAPCHECK_SHA256 = '08b349f1b535f2f0cc2a8610bbf57c27593a0364e78b6c91205c0ff2bf29d714';

let cachedMeta: CapcheckMeta | null = null;
let cachedSessionPromise: Promise<OrtTypes.InferenceSession> | null = null;
let cachedSessionPath: string | null = null;

function loadCapcheckMeta(): CapcheckMeta | null {
  if (cachedMeta) return cachedMeta;
  try {
    if (fs.existsSync(CAPCHECK_META_PATH)) {
      cachedMeta = JSON.parse(fs.readFileSync(CAPCHECK_META_PATH, 'utf8')) as CapcheckMeta;
    }
  } catch {
    cachedMeta = null;
  }
  return cachedMeta;
}

export function resolveCapcheckModelPath(): string {
  const meta = loadCapcheckMeta();
  return path.join(MODELS_DIR, meta?.localFile ?? 'capcheck-vit-cifake-int8.onnx');
}

function runFfmpegDecode224(buffer: Buffer, size: number, timeoutMs: number): Promise<Buffer> {
  const expected = size * size * 3;
  return new Promise((resolve, reject) => {
    const child = execFile(
      'ffmpeg',
      [
        '-v', 'error',
        '-i', 'pipe:0',
        '-frames:v', '1',
        '-vf', `scale=${size}:${size}:flags=bicubic`,
        '-f', 'rawvideo',
        '-pix_fmt', 'rgb24',
        'pipe:1',
      ],
      { encoding: 'buffer', timeout: timeoutMs, maxBuffer: expected + 64 * 1024 },
      (err, stdout) => {
        if (err) return reject(err);
        const out = Buffer.isBuffer(stdout) ? stdout : Buffer.from(stdout);
        if (out.length < expected) {
          return reject(new Error(`FFmpeg decoded ${out.length} bytes, expected ${expected}`));
        }
        resolve(out.subarray(0, expected));
      }
    );
    child.stdin?.on('error', () => undefined);
    child.stdin?.end(buffer);
  });
}

async function getSession(modelPath: string): Promise<OrtTypes.InferenceSession> {
  if (cachedSessionPromise && cachedSessionPath === modelPath) {
    return cachedSessionPromise;
  }
  cachedSessionPath = modelPath;
  cachedSessionPromise = (async () => {
    const ort = await import('onnxruntime-node');
    return ort.InferenceSession.create(modelPath, {
      executionProviders: ['cpu'],
      graphOptimizationLevel: 'basic',
    });
  })();
  try {
    return await cachedSessionPromise;
  } catch (err) {
    cachedSessionPromise = null;
    cachedSessionPath = null;
    throw err;
  }
}

function emptyOutput(
  meta: CapcheckMeta | null,
  status: ImageClassifierOutput['status'],
  note: string,
  actualSha256: string | null = null
): ImageClassifierOutput {
  return {
    available: status === 'ok',
    status,
    modelName: meta?.modelName ?? 'capcheck/ai-image-detection (onnx-community int8)',
    modelVersion: meta?.version ?? '1.0-int8',
    modelSha256: actualSha256 ?? meta?.sha256 ?? DEFAULT_CAPCHECK_SHA256,
    modelLicense: meta?.license ?? 'Apache-2.0',
    samplingMode: null,
    rawLogit: null,
    rawProbability: null,
    calibratedProbability: null,
    temperature: 1.0,
    calibrationMethod: 'none',
    uncertainBand: [DEFAULT_UNCERTAIN_LOW, DEFAULT_UNCERTAIN_HIGH],
    band: null,
    advisoryOnly: true,
    advisoryReason: 'Comparative benchmark adapter (CIFAKE-trained) — not recommended as primary detector.',
    tileResults: [],
    watermark: {
      status: 'not_checked',
      decoder: 'Adobe Trustmark (skipped in comparative adapter)',
      payload: null,
      note: 'Watermark decoding is handled by the primary pipeline adapter.',
    },
    evalSummary: null,
    limits: [
      'Trained on CIFAKE (low-resolution CIFAR-10 / Stable Diffusion 1.4) — narrow generator generalization.',
      'Comparative benchmark adapter only; does not replace CommunityForensics without independent large-scale evidence.',
      'Recompression, resizing, and modern diffusion generators significantly reduce accuracy.',
    ],
    note,
  };
}

export function createCapcheckClassifier(): ImageForensicClassifier {
  return {
    get descriptor(): ClassifierDescriptor {
      const meta = loadCapcheckMeta();
      const installed = fs.existsSync(resolveCapcheckModelPath());
      return {
        id: 'capcheck-vit-cifake-int8',
        displayName: meta?.modelName ?? 'capcheck/ai-image-detection (onnx-community int8)',
        repoId: meta?.repoId ?? 'onnx-community/ai-image-detection-ONNX',
        revision: meta?.revision ?? 'e3cfe99f2841930a040a6281682c10c989965603',
        license: meta?.license ?? 'Apache-2.0',
        architecture: meta?.architecture ?? 'ViT-Base patch16 224x224 (int8 ONNX, 2 logits REAL/FAKE)',
        trainingScope: meta?.trainingScope ?? 'CIFAKE (32x32 upscaled CIFAR-10 / Stable Diffusion 1.4)',
        recommendedRole: 'comparative_benchmark',
        status: installed ? 'installed' : 'optional_uninstalled',
        expectedSha256: meta?.sha256 ?? DEFAULT_CAPCHECK_SHA256,
        approxSizeBytes: meta?.sizeBytes ?? 87_333_629,
        notes: 'Comparative benchmark adapter verified via pinned SHA-256. Keep CommunityForensics as primary unless held-out multi-generator benchmarks justify switching.',
      };
    },
    isAvailable(): boolean {
      return fs.existsSync(resolveCapcheckModelPath());
    },
    async classify(buffer, options): Promise<ImageClassifierOutput> {
      const meta = loadCapcheckMeta();
      const modelPath = resolveCapcheckModelPath();
      if (!fs.existsSync(modelPath)) {
        return emptyOutput(
          meta,
          'unavailable',
          'capcheck ONNX model file not installed. Run `npx tsx scripts/fetch-models.ts --include-comparative`.'
        );
      }

      const expectedSha = options?.expectedSha256 ?? meta?.sha256 ?? DEFAULT_CAPCHECK_SHA256;
      const check = await verifyFileSha256(modelPath, expectedSha);
      if (!check.ok) {
        return emptyOutput(
          meta,
          'checksum_mismatch',
          `SHA-256 mismatch for capcheck ONNX model (expected ${expectedSha.slice(0, 12)}…, got ${check.actualSha256.slice(0, 12)}…).`,
          check.actualSha256
        );
      }

      const size = meta?.preprocessing?.size ?? 224;
      const mean: [number, number, number] = meta?.preprocessing?.imageMean ?? [0.5, 0.5, 0.5];
      const std: [number, number, number] = meta?.preprocessing?.imageStd ?? [0.5, 0.5, 0.5];
      const preCheck = validateModelPreprocessing({ inputSize: size, imageMean: mean, imageStd: std });
      if (!preCheck.valid) {
        return emptyOutput(meta, 'error', `Invalid capcheck preprocessing configuration: ${preCheck.error}`, check.actualSha256);
      }
      const timeoutMs = options?.timeoutMs ?? 20_000;

      try {
        const rgb = await runFfmpegDecode224(buffer, size, timeoutMs);
        const tensorData = rgb24ToClipNchwTensor(rgb, size, mean, std);
        const session = await getSession(modelPath);
        const ort = await import('onnxruntime-node');
        const inputName = session.inputNames[0] ?? 'pixel_values';
        const outputName = session.outputNames[0] ?? 'logits';
        const input = new ort.Tensor('float32', tensorData, [1, 3, size, size]);
        const outputs = await session.run({ [inputName]: input });
        const outTensor = outputs[outputName];
        if (!outTensor || !outTensor.data || outTensor.data.length < 2) {
          throw new Error(`Expected 2 logits (REAL, FAKE), got length ${outTensor?.data?.length ?? 0}`);
        }
        const realLogit = Number(outTensor.data[0]);
        const fakeLogit = Number(outTensor.data[1]);
        if (!Number.isFinite(realLogit) || !Number.isFinite(fakeLogit)) {
          throw new Error('Model returned non-finite logits');
        }
        // Equivalent to 2-class softmax P(FAKE) = exp(fake)/(exp(real)+exp(fake))
        const diffLogit = fakeLogit - realLogit;
        const prob = sigmoid(diffLogit);
        const band = classifyProbabilityBand(prob, DEFAULT_UNCERTAIN_LOW, DEFAULT_UNCERTAIN_HIGH);

        return {
          ...emptyOutput(
            meta,
            'ok',
            `capcheck CIFAKE comparative score: ${(prob * 100).toFixed(1)}% (REAL=${realLogit.toFixed(2)}, FAKE=${fakeLogit.toFixed(2)}). Advisory comparative benchmark only.`,
            check.actualSha256
          ),
          available: true,
          status: 'ok',
          samplingMode: 'resize-224',
          rawLogit: Number(diffLogit.toFixed(4)),
          rawProbability: Number(prob.toFixed(4)),
          calibratedProbability: Number(prob.toFixed(4)),
          band,
        };
      } catch (err) {
        return emptyOutput(
          meta,
          'error',
          `capcheck inference error: ${err instanceof Error ? err.message : String(err)}`,
          check.actualSha256
        );
      }
    },
  };
}
