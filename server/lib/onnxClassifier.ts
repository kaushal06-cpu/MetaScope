import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import fsPromises from 'node:fs/promises';
import path from 'node:path';
import type * as OrtTypes from 'onnxruntime-node';
import { Trustmark } from '@contentauth/c2pa-node';
import { config } from '../config';
import { assertInsideUploadDir } from './cleanup';

export const DEFAULT_UNCERTAIN_LOW = 0.35;
export const DEFAULT_UNCERTAIN_HIGH = 0.65;

export interface ModelMetaConfig {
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
    shortestEdgeResize: number;
    cropSize: number;
    imageMean: [number, number, number];
    imageStd: [number, number, number];
    tileModeForLargeImages: boolean;
  };
  calibration?: {
    method?: string;
    temperature?: number;
    note?: string;
  };
  uncertainBand?: {
    low: number;
    high: number;
  };
}

export interface EvalCalibrationSummary {
  datasetDate: string | null;
  totalBaseSamples: number;
  realCount: number;
  aiCount: number;
  fprOnReal: number | null;
  temperature: number | null;
  advisoryOnly: boolean;
}

export type ClassifierBand = 'likely_ai' | 'inconclusive' | 'no_ai_evidence';

export interface TileClassificationResult {
  label: string;
  x: number;
  y: number;
  width: number;
  height: number;
  rawLogit: number;
  rawProbability: number;
  calibratedProbability: number;
  band: ClassifierBand;
}

export interface WatermarkCheckResult {
  status: 'detected' | 'not_detected' | 'not_checked';
  decoder: string;
  payload?: string | null;
  note: string;
}

export interface ImageClassifierOutput {
  available: boolean;
  status: 'ok' | 'unavailable' | 'error' | 'checksum_mismatch' | 'skipped';
  modelName: string;
  modelVersion: string;
  modelSha256: string | null;
  modelLicense: string;
  samplingMode: 'full-crop-384' | 'native-tiles-384' | 'resize-224' | null;
  rawLogit: number | null;
  rawProbability: number | null;
  calibratedProbability: number | null;
  temperature: number;
  calibrationMethod: string;
  uncertainBand: [number, number];
  band: ClassifierBand | null;
  advisoryOnly: boolean;
  advisoryReason: string | null;
  tileResults: TileClassificationResult[];
  watermark: WatermarkCheckResult;
  evalSummary: EvalCalibrationSummary | null;
  limits: string[];
  note: string;
}

export interface VideoFrameClassifierResult {
  frameIndex: number;
  timestampSec: number;
  rawProbability: number;
  calibratedProbability: number;
  band: ClassifierBand;
  samplingMode: 'full-crop-384' | 'native-tiles-384' | 'resize-224' | null;
}

export interface VideoClassifierOutput {
  available: boolean;
  status: 'ok' | 'unavailable' | 'error' | 'skipped';
  modelName: string;
  modelVersion: string;
  modelSha256: string | null;
  advisoryOnly: boolean;
  advisoryReason: string | null;
  uncertainBand: [number, number];
  framesAnalyzed: number;
  frames: VideoFrameClassifierResult[];
  stats: {
    minProb: number | null;
    medianProb: number | null;
    maxProb: number | null;
    likelyAiFrames: number;
    inconclusiveFrames: number;
    noEvidenceFrames: number;
  };
  limits: string[];
  note: string;
}

const MODELS_DIR = config.modelsDir;
const DEFAULT_META_PATH = path.join(MODELS_DIR, 'model-meta.json');
const DEFAULT_TRUSTMARK_DIR = path.join(MODELS_DIR, 'trustmark');
const BUNDLED_TRUSTMARK_DECODER_SHA256 =
  'ee3268f057c9dabef680e169302f5973d0589feea86189ed229a896cc3aa88df';
const DEFAULT_EVAL_PATH = path.join(config.appRoot, 'docs', 'evaluation-results.json');

const BASE_CLASSIFIER_LIMITS = [
  'Probabilistic visual pattern classifier — can be wrong in both directions (false positives and false negatives).',
  'Recompression, resizing, screenshots, and messaging-app transcoding degrade accuracy.',
  'New or unseen image generators may not be recognized by this model.',
  'Results in the uncertain band (0.35–0.65) are reported as Inconclusive.',
  'Never proves a file is real, authentic, or human-made.',
];

let cachedMeta: ModelMetaConfig | null = null;
let cachedSessionPromise: Promise<OrtTypes.InferenceSession> | null = null;
let cachedSessionPath: string | null = null;
const cachedChecksums = new Map<string, string>();
let cachedTrustmarkPromise: Promise<Trustmark | null> | null = null;
let cachedTrustmarkPath: string | null = null;

export function resolveTrustmarkModelDir(): string {
  const explicit = config.trustmarkModelPath.trim();
  if (explicit) return path.resolve(explicit);
  if (fs.existsSync(path.join(DEFAULT_TRUSTMARK_DIR, 'decoder_Q.onnx'))) {
    return DEFAULT_TRUSTMARK_DIR;
  }
  return '';
}

export function isTrustmarkAvailable(): boolean {
  const dir = resolveTrustmarkModelDir();
  return Boolean(dir && fs.existsSync(path.join(dir, 'decoder_Q.onnx')));
}

export function sigmoid(x: number): number {
  if (x >= 0) {
    const z = Math.exp(-x);
    return 1 / (1 + z);
  }
  const z = Math.exp(x);
  return z / (1 + z);
}

export const MAX_CLASSIFIER_IMAGE_DIM = 16_384;
export const MAX_CLASSIFIER_IMAGE_PIXELS = 120_000_000;

export function validateModelPreprocessing(params: {
  inputSize: number;
  shortestEdgeResize?: number;
  imageMean: [number, number, number];
  imageStd: [number, number, number];
}): { valid: boolean; error: string | null } {
  const { inputSize, shortestEdgeResize, imageMean, imageStd } = params;
  if (!Number.isInteger(inputSize) || inputSize < 32 || inputSize > 2048) {
    return { valid: false, error: `Invalid model input size: ${inputSize}` };
  }
  if (shortestEdgeResize !== undefined) {
    if (!Number.isFinite(shortestEdgeResize) || shortestEdgeResize < inputSize || shortestEdgeResize > 4096) {
      return { valid: false, error: `shortestEdgeResize (${shortestEdgeResize}) must be >= inputSize (${inputSize}) and <= 4096` };
    }
  }
  if (!Array.isArray(imageMean) || imageMean.length !== 3 || !imageMean.every((v) => Number.isFinite(v) && v >= -1 && v <= 2)) {
    return { valid: false, error: 'imageMean must contain 3 finite channel values in [-1, 2]' };
  }
  if (!Array.isArray(imageStd) || imageStd.length !== 3 || !imageStd.every((v) => Number.isFinite(v) && v > 0 && v <= 4)) {
    return { valid: false, error: 'imageStd must contain 3 finite positive channel values in (0, 4]' };
  }
  return { valid: true, error: null };
}

export function classifyProbabilityBand(
  prob: number,
  low = DEFAULT_UNCERTAIN_LOW,
  high = DEFAULT_UNCERTAIN_HIGH
): ClassifierBand {
  if (prob > high) return 'likely_ai';
  if (prob < low) return 'no_ai_evidence';
  return 'inconclusive';
}

export function loadModelMeta(): ModelMetaConfig | null {
  if (cachedMeta) return cachedMeta;
  try {
    if (fs.existsSync(DEFAULT_META_PATH)) {
      cachedMeta = JSON.parse(fs.readFileSync(DEFAULT_META_PATH, 'utf8')) as ModelMetaConfig;
    }
  } catch {
    cachedMeta = null;
  }
  return cachedMeta;
}

export function loadEvalCalibrationSummary(): EvalCalibrationSummary | null {
  try {
    if (!fs.existsSync(DEFAULT_EVAL_PATH)) return null;
    const raw = JSON.parse(fs.readFileSync(DEFAULT_EVAL_PATH, 'utf8')) as {
      evaluatedAt?: string;
      dataset?: { baseCount?: number; realBaseCount?: number; aiBaseCount?: number };
      calibration?: { temperature?: number };
      overallTest?: { fprReal?: number | null };
      overall?: { fprReal?: number | null };
      advisoryOnly?: boolean;
    };
    const fpr =
      typeof raw.overallTest?.fprReal === 'number'
        ? raw.overallTest.fprReal
        : typeof raw.overall?.fprReal === 'number'
          ? raw.overall.fprReal
          : null;
    const realBaseCount = raw.dataset?.realBaseCount ?? 0;
    const minRealForPromotion = 30;
    const advisoryOnly =
      realBaseCount < minRealForPromotion
        ? true
        : typeof raw.advisoryOnly === 'boolean'
          ? raw.advisoryOnly
          : fpr === null
            ? true
            : fpr > 0.05;
    return {
      datasetDate: typeof raw.evaluatedAt === 'string' ? raw.evaluatedAt : null,
      totalBaseSamples: raw.dataset?.baseCount ?? 0,
      realCount: realBaseCount,
      aiCount: raw.dataset?.aiBaseCount ?? 0,
      fprOnReal: fpr,
      temperature: typeof raw.calibration?.temperature === 'number' ? raw.calibration.temperature : null,
      advisoryOnly,
    };
  } catch {
    return null;
  }
}

export function resolveModelPath(explicitPath?: string): string {
  const override = (explicitPath ?? config.pixelDetectorModelPath).trim();
  if (override) return path.resolve(override);
  const meta = loadModelMeta();
  return path.join(MODELS_DIR, meta?.localFile ?? 'community-forensics-vit-s-int8.onnx');
}

export async function verifyFileSha256(filePath: string, expectedSha256?: string | null): Promise<{
  ok: boolean;
  actualSha256: string;
}> {
  const cached = cachedChecksums.get(filePath);
  if (cached) {
    return {
      ok: expectedSha256 ? cached === expectedSha256.toLowerCase() : true,
      actualSha256: cached,
    };
  }
  const hash = crypto.createHash('sha256');
  const stream = fs.createReadStream(filePath);
  await new Promise<void>((resolve, reject) => {
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('end', () => resolve());
    stream.on('error', reject);
  });
  const actualSha256 = hash.digest('hex');
  cachedChecksums.set(filePath, actualSha256);
  const ok = expectedSha256 ? actualSha256 === expectedSha256.toLowerCase() : true;
  return { ok, actualSha256 };
}

export function getOnnxModelHealthInfo(): {
  detectorMode: string;
  modelName: string | null;
  modelVersion: string | null;
  modelChecksum: string | null;
  modelLicense: string | null;
  modelFileExists: boolean;
  advisoryOnly: boolean;
  calibrationTemperature: number;
  trustmarkAvailable: boolean;
  trustmarkChecksum: string | null;
} {
  const meta = loadModelMeta();
  const modelPath = resolveModelPath();
  const evalSum = loadEvalCalibrationSummary();
  const fileExists = fs.existsSync(modelPath);
  const temp = evalSum?.temperature ?? meta?.calibration?.temperature ?? 1.0;
  const tmDir = resolveTrustmarkModelDir();
  const tmAvailable = Boolean(tmDir && fs.existsSync(path.join(tmDir, 'decoder_Q.onnx')));
  const effectiveDetectorMode =
    config.pixelDetector === 'onnx' && !fileExists ? 'unavailable' : config.pixelDetector;
  return {
    detectorMode: effectiveDetectorMode,
    modelName: meta?.modelName ?? null,
    modelVersion: meta?.version ?? null,
    modelChecksum: meta?.sha256 ?? null,
    modelLicense: meta?.license ?? null,
    modelFileExists: fileExists,
    advisoryOnly: evalSum ? evalSum.advisoryOnly : true,
    calibrationTemperature: temp,
    trustmarkAvailable: tmAvailable,
    trustmarkChecksum: tmAvailable && tmDir === DEFAULT_TRUSTMARK_DIR ? BUNDLED_TRUSTMARK_DECODER_SHA256 : null,
  };
}

async function getOrtSession(modelPath: string, expectedSha256: string | null): Promise<OrtTypes.InferenceSession> {
  const check = await verifyFileSha256(modelPath, expectedSha256);
  if (!check.ok) {
    throw new Error(`ONNX model checksum mismatch (expected ${expectedSha256}, got ${check.actualSha256})`);
  }
  if (cachedSessionPromise && cachedSessionPath === modelPath) {
    return cachedSessionPromise;
  }
  cachedSessionPath = modelPath;
  cachedSessionPromise = (async () => {
    const ort = await import('onnxruntime-node');
    const requested = (process.env.ORT_PROVIDER ?? 'auto').toLowerCase();
    const executionProviders: string[] = ['cpu'];
    if (requested === 'cuda' || requested === 'dml') {
      executionProviders.unshift(requested);
    } else if (requested === 'auto' && typeof ort.listSupportedBackends === 'function') {
      try {
        const backends = ort.listSupportedBackends();
        if (backends.some((b) => b.name === 'cuda' && b.bundled)) {
          executionProviders.unshift('cuda');
        }
      } catch {
        // stay on CPU
      }
    }
    try {
      return await ort.InferenceSession.create(modelPath, {
        graphOptimizationLevel: 'all',
        executionProviders,
      });
    } catch {
      return ort.InferenceSession.create(modelPath, {
        graphOptimizationLevel: 'all',
        executionProviders: ['cpu'],
      });
    }
  })();
  try {
    return await cachedSessionPromise;
  } catch (err) {
    cachedSessionPromise = null;
    cachedSessionPath = null;
    throw err;
  }
}

function runFfmpegBuffer(
  cmd: string,
  args: string[],
  input: Buffer | null,
  timeoutMs: number,
  maxBuffer: number
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const child = execFile(
      cmd,
      args,
      { encoding: 'buffer', timeout: timeoutMs, maxBuffer },
      (err, stdout) => {
        if (err) {
          reject(err);
          return;
        }
        resolve(Buffer.isBuffer(stdout) ? stdout : Buffer.from(stdout));
      }
    );
    if (input && child.stdin) {
      child.stdin.on('error', () => undefined);
      child.stdin.end(input);
    }
  });
}

async function probeImageDims(buffer: Buffer, timeoutMs: number): Promise<{ width: number; height: number } | null> {
  try {
    const out = await runFfmpegBuffer(
      'ffprobe',
      [
        '-v', 'error',
        '-select_streams', 'v:0',
        '-show_entries', 'stream=width,height',
        '-of', 'csv=p=0:s=x',
        '-i', 'pipe:0',
      ],
      buffer,
      timeoutMs,
      64 * 1024
    );
    const m = out.toString('utf8').trim().match(/^(\d+)x(\d+)$/);
    if (!m) return null;
    const width = Number.parseInt(m[1], 10);
    const height = Number.parseInt(m[2], 10);
    if (!Number.isFinite(width) || !Number.isFinite(height) || width < 8 || height < 8) return null;
    return { width, height };
  } catch {
    return null;
  }
}

async function decodeShortestEdgeAndCrop(
  buffer: Buffer,
  shortestEdge: number,
  cropSize: number,
  timeoutMs: number
): Promise<Buffer | null> {
  try {
    const expected = cropSize * cropSize * 3;
    const filter = `scale='if(lt(iw,ih),${shortestEdge},-2)':'if(lt(iw,ih),-2,${shortestEdge})':flags=bicubic,crop=${cropSize}:${cropSize}`;
    const rgb = await runFfmpegBuffer(
      'ffmpeg',
      ['-v', 'error', '-i', 'pipe:0', '-frames:v', '1', '-vf', filter, '-f', 'rawvideo', '-pix_fmt', 'rgb24', 'pipe:1'],
      buffer,
      timeoutMs,
      expected + 64 * 1024
    );
    return rgb.length >= expected ? rgb.subarray(0, expected) : null;
  } catch {
    return null;
  }
}

async function decodeNativeCrop(
  buffer: Buffer,
  x: number,
  y: number,
  size: number,
  timeoutMs: number
): Promise<Buffer | null> {
  try {
    const expected = size * size * 3;
    const filter = `crop=${size}:${size}:${x}:${y}`;
    const rgb = await runFfmpegBuffer(
      'ffmpeg',
      ['-v', 'error', '-i', 'pipe:0', '-frames:v', '1', '-vf', filter, '-f', 'rawvideo', '-pix_fmt', 'rgb24', 'pipe:1'],
      buffer,
      timeoutMs,
      expected + 64 * 1024
    );
    return rgb.length >= expected ? rgb.subarray(0, expected) : null;
  } catch {
    return null;
  }
}

export function rgb24ToClipNchwTensor(
  rgb: Buffer,
  size: number,
  mean: [number, number, number],
  std: [number, number, number]
): Float32Array {
  const hw = size * size;
  const out = new Float32Array(3 * hw);
  const inv255 = 1 / 255;
  for (let i = 0; i < hw; i += 1) {
    const base = i * 3;
    out[i] = (rgb[base] * inv255 - mean[0]) / std[0];
    out[hw + i] = (rgb[base + 1] * inv255 - mean[1]) / std[1];
    out[2 * hw + i] = (rgb[base + 2] * inv255 - mean[2]) / std[2];
  }
  return out;
}

async function runSingleTensorInference(
  session: OrtTypes.InferenceSession,
  tensorData: Float32Array,
  size: number
): Promise<number> {
  const ort = await import('onnxruntime-node');
  const inputName = session.inputNames[0] ?? 'pixel_values';
  const outputName = session.outputNames[0] ?? 'logits';
  const input = new ort.Tensor('float32', tensorData, [1, 3, size, size]);
  const outputs = await session.run({ [inputName]: input });
  const outTensor = outputs[outputName];
  if (!outTensor || !outTensor.data || outTensor.data.length === 0) {
    throw new Error('ONNX model returned empty logits tensor');
  }
  const logit = Number(outTensor.data[0]);
  if (!Number.isFinite(logit)) {
    throw new Error('ONNX model returned non-finite logit');
  }
  return logit;
}

function buildNativeTileCoords(
  width: number,
  height: number,
  cropSize: number
): Array<{ label: string; x: number; y: number }> {
  const cx = Math.max(0, Math.floor((width - cropSize) / 2));
  const cy = Math.max(0, Math.floor((height - cropSize) / 2));
  const coords: Array<{ label: string; x: number; y: number }> = [{ label: 'center', x: cx, y: cy }];

  if (width >= cropSize * 2 && height >= cropSize * 2) {
    const qx1 = Math.floor(width * 0.25 - cropSize / 2);
    const qy1 = Math.floor(height * 0.25 - cropSize / 2);
    const qx2 = Math.floor(width * 0.75 - cropSize / 2);
    const qy2 = Math.floor(height * 0.75 - cropSize / 2);
    coords.push(
      { label: 'top-left', x: Math.max(0, Math.min(width - cropSize, qx1)), y: Math.max(0, Math.min(height - cropSize, qy1)) },
      { label: 'top-right', x: Math.max(0, Math.min(width - cropSize, qx2)), y: Math.max(0, Math.min(height - cropSize, qy1)) },
      { label: 'bottom-left', x: Math.max(0, Math.min(width - cropSize, qx1)), y: Math.max(0, Math.min(height - cropSize, qy2)) },
      { label: 'bottom-right', x: Math.max(0, Math.min(width - cropSize, qx2)), y: Math.max(0, Math.min(height - cropSize, qy2)) }
    );
  }
  return coords;
}

export async function checkTrustmarkWatermark(
  buffer: Buffer,
  options?: { modelDir?: string; expectedDecoderSha256?: string | null }
): Promise<WatermarkCheckResult> {
  const modelDir = options?.modelDir ? path.resolve(options.modelDir) : resolveTrustmarkModelDir();
  if (!modelDir) {
    return {
      status: 'not_checked',
      decoder: 'Adobe Trustmark (not configured)',
      payload: null,
      note: 'Invisible watermark decoding skipped (no local Trustmark decoder directory available; no data leaves the server). Note: watermarks can be removed by editing or re-encoding.',
    };
  }
  const decoderPath = path.join(modelDir, 'decoder_Q.onnx');
  if (!fs.existsSync(modelDir) || !fs.existsSync(decoderPath)) {
    return {
      status: 'not_checked',
      decoder: 'Adobe Trustmark (Q / BCH_5)',
      payload: null,
      note: 'Local Trustmark decoder file (decoder_Q.onnx) was not found.',
    };
  }
  const expectedSha =
    options?.expectedDecoderSha256 !== undefined
      ? options.expectedDecoderSha256
      : modelDir === DEFAULT_TRUSTMARK_DIR
        ? BUNDLED_TRUSTMARK_DECODER_SHA256
        : null;
  if (expectedSha) {
    try {
      const check = await verifyFileSha256(decoderPath, expectedSha);
      if (!check.ok) {
        return {
          status: 'not_checked',
          decoder: 'Adobe Trustmark (Q / BCH_5)',
          payload: null,
          note: `Refused to load Trustmark decoder: SHA-256 checksum mismatch (expected ${expectedSha}, got ${check.actualSha256}).`,
        };
      }
    } catch {
      return {
        status: 'not_checked',
        decoder: 'Adobe Trustmark (Q / BCH_5)',
        payload: null,
        note: 'Could not verify SHA-256 checksum of local Trustmark decoder.',
      };
    }
  }
  try {
    if (!cachedTrustmarkPromise || cachedTrustmarkPath !== modelDir) {
      cachedTrustmarkPath = modelDir;
      cachedTrustmarkPromise = Trustmark.newTrustmark({
        variant: 'Q',
        version: 'BCH_5',
        modelPath: modelDir,
        loadRemover: false,
      }).catch(() => null);
    }
    const tm = await cachedTrustmarkPromise;
    if (!tm) {
      cachedTrustmarkPromise = null;
      cachedTrustmarkPath = null;
      return {
        status: 'not_checked',
        decoder: 'Adobe Trustmark (Q / BCH_5)',
        payload: null,
        note: 'Local Trustmark decoder could not initialize from local model directory.',
      };
    }
    const decoded = await tm.decode(buffer);
    const trimmed = decoded ? decoded.trim() : '';
    const isValidBch5Binary = /^[01]+$/.test(trimmed) && trimmed.length === 61;
    const isNonBinaryPayload = trimmed.length > 0 && !/^[01]+$/.test(trimmed);
    if (isValidBch5Binary || isNonBinaryPayload) {
      return {
        status: 'detected',
        decoder: 'Adobe Trustmark (Q / BCH_5)',
        payload: trimmed,
        note: 'Public Trustmark invisible watermark detected locally (strong evidence of watermarked pipeline, though watermark payloads are not cryptographic signatures).',
      };
    }
    return {
      status: 'not_detected',
      decoder: 'Adobe Trustmark (Q / BCH_5)',
      payload: null,
      note: 'Not detected (no meaning — watermarks are easily removed by cropping, resizing, screenshots, or recompression, and many generators do not use Trustmark).',
    };
  } catch {
    return {
      status: 'not_detected',
      decoder: 'Adobe Trustmark (Q / BCH_5)',
      payload: null,
      note: 'Not detected (no meaning — watermarks are removable and many generators do not embed Trustmark).',
    };
  }
}

export async function runOnnxImageClassifier(
  buffer: Buffer,
  options?: {
    modelPath?: string;
    expectedSha256?: string | null;
    temperature?: number;
    timeoutMs?: number;
    checkWatermark?: boolean;
    skipEvalAdvisory?: boolean;
  }
): Promise<ImageClassifierOutput> {
  const meta = loadModelMeta();
  const modelName = meta?.modelName ?? 'CommunityForensics-DeepfakeDet-ViT (int8 ONNX)';
  const modelVersion = meta?.version ?? '1.1-int8';
  const modelLicense = meta?.license ?? 'MIT';
  const expectedSha256 =
    options?.expectedSha256 !== undefined ? options.expectedSha256 : (meta?.sha256 ?? null);
  const modelPath = resolveModelPath(options?.modelPath);
  const evalSum = loadEvalCalibrationSummary();
  const temperature =
    options?.temperature ?? evalSum?.temperature ?? meta?.calibration?.temperature ?? 1.0;
  const calibrationMethod = evalSum?.temperature
    ? 'temperature_scaling'
    : (meta?.calibration?.method ?? 'none');
  const uncertainLow = meta?.uncertainBand?.low ?? DEFAULT_UNCERTAIN_LOW;
  const uncertainHigh = meta?.uncertainBand?.high ?? DEFAULT_UNCERTAIN_HIGH;
  const timeoutMs = options?.timeoutMs ?? config.pixelDetectorTimeoutMs;

  const advisoryOnly = options?.skipEvalAdvisory
    ? false
    : evalSum
      ? evalSum.advisoryOnly
      : true;
  const advisoryReason = !advisoryOnly
    ? null
    : evalSum && typeof evalSum.fprOnReal === 'number' && evalSum.fprOnReal > 0.05
      ? `Display-only advisory mode: measured false-positive rate on real photos is ${(evalSum.fprOnReal * 100).toFixed(1)}% (above the 5% threshold).`
      : 'Display-only advisory mode: no passing held-out evaluation (real-photo FPR ≤ 5%) is currently loaded.';

  const shouldCheckWatermark =
    options?.checkWatermark !== undefined ? options.checkWatermark : isTrustmarkAvailable();
  const watermark = shouldCheckWatermark
    ? await checkTrustmarkWatermark(buffer)
    : {
        status: 'not_checked' as const,
        decoder: isTrustmarkAvailable() ? 'Adobe Trustmark (skipped)' : 'Adobe Trustmark (not configured)',
        payload: null,
        note: isTrustmarkAvailable()
          ? 'Invisible watermark check was skipped for this call.'
          : 'Invisible watermark decoding skipped (no local Trustmark decoder available; no data leaves the server).',
      };

  const baseError = (
    status: ImageClassifierOutput['status'],
    note: string,
    actualSha256: string | null = null
  ): ImageClassifierOutput => ({
    available: false,
    status,
    modelName,
    modelVersion,
    modelSha256: actualSha256 ?? expectedSha256,
    modelLicense,
    samplingMode: null,
    rawLogit: null,
    rawProbability: null,
    calibratedProbability: null,
    temperature,
    calibrationMethod,
    uncertainBand: [uncertainLow, uncertainHigh],
    band: null,
    advisoryOnly,
    advisoryReason,
    tileResults: [],
    watermark,
    evalSummary: evalSum,
    limits: BASE_CLASSIFIER_LIMITS,
    note,
  });

  if (!fs.existsSync(modelPath)) {
    return baseError('unavailable', `Local ONNX model file not found at ${modelPath}.`);
  }

  let actualSha256: string;
  try {
    const check = await verifyFileSha256(modelPath, expectedSha256);
    actualSha256 = check.actualSha256;
    if (!check.ok) {
      return baseError(
        'checksum_mismatch',
        `Refused to load ONNX model: SHA-256 mismatch (expected ${expectedSha256}, got ${actualSha256}).`,
        actualSha256
      );
    }
  } catch (err) {
    return baseError('error', `Failed to verify ONNX model checksum: ${err instanceof Error ? err.message : String(err)}`);
  }

  const dims = await probeImageDims(buffer, timeoutMs);
  if (!dims) {
    return baseError('skipped', 'Could not decode image dimensions for ONNX classifier.', actualSha256);
  }

  if (
    dims.width > MAX_CLASSIFIER_IMAGE_DIM ||
    dims.height > MAX_CLASSIFIER_IMAGE_DIM ||
    dims.width * dims.height > MAX_CLASSIFIER_IMAGE_PIXELS
  ) {
    return baseError(
      'skipped',
      `Image dimensions (${dims.width}×${dims.height}) exceed safe classifier limit (${MAX_CLASSIFIER_IMAGE_DIM}px / ${MAX_CLASSIFIER_IMAGE_PIXELS / 1e6} MP).`,
      actualSha256
    );
  }

  const cropSize = meta?.preprocessing.cropSize ?? 384;
  const shortestEdge = meta?.preprocessing.shortestEdgeResize ?? 440;
  const mean: [number, number, number] = meta?.preprocessing.imageMean ?? [0.48145466, 0.4578275, 0.40821073];
  const std: [number, number, number] = meta?.preprocessing.imageStd ?? [0.26862954, 0.26130258, 0.27577711];

  const preCheck = validateModelPreprocessing({
    inputSize: cropSize,
    shortestEdgeResize: shortestEdge,
    imageMean: mean,
    imageStd: std,
  });
  if (!preCheck.valid) {
    return baseError('error', `Invalid model preprocessing configuration: ${preCheck.error}`, actualSha256);
  }

  try {
    const session = await getOrtSession(modelPath, expectedSha256);
    const useTiles =
      Boolean(meta?.preprocessing.tileModeForLargeImages) &&
      dims.width >= cropSize * 2 &&
      dims.height >= cropSize * 2;

    const tileResults: TileClassificationResult[] = [];
    let samplingMode: 'full-crop-384' | 'native-tiles-384' = 'full-crop-384';

    if (useTiles) {
      samplingMode = 'native-tiles-384';
      const coords = buildNativeTileCoords(dims.width, dims.height, cropSize);
      for (const c of coords) {
        const rgb = await decodeNativeCrop(buffer, c.x, c.y, cropSize, timeoutMs);
        if (!rgb) continue;
        const tensor = rgb24ToClipNchwTensor(rgb, cropSize, mean, std);
        const logit = await runSingleTensorInference(session, tensor, cropSize);
        const rawProb = sigmoid(logit);
        const calProb = sigmoid(logit / Math.max(0.05, temperature));
        tileResults.push({
          label: c.label,
          x: c.x,
          y: c.y,
          width: cropSize,
          height: cropSize,
          rawLogit: Number(logit.toFixed(4)),
          rawProbability: Number(rawProb.toFixed(4)),
          calibratedProbability: Number(calProb.toFixed(4)),
          band: classifyProbabilityBand(calProb, uncertainLow, uncertainHigh),
        });
      }
    }

    if (tileResults.length === 0) {
      samplingMode = 'full-crop-384';
      const rgb = await decodeShortestEdgeAndCrop(buffer, shortestEdge, cropSize, timeoutMs);
      if (!rgb) {
        return baseError('skipped', 'Image decoding failed during preprocessing for ONNX classifier.', actualSha256);
      }
      const tensor = rgb24ToClipNchwTensor(rgb, cropSize, mean, std);
      const logit = await runSingleTensorInference(session, tensor, cropSize);
      const rawProb = sigmoid(logit);
      const calProb = sigmoid(logit / Math.max(0.05, temperature));
      tileResults.push({
        label: 'center-crop',
        x: 0,
        y: 0,
        width: cropSize,
        height: cropSize,
        rawLogit: Number(logit.toFixed(4)),
        rawProbability: Number(rawProb.toFixed(4)),
        calibratedProbability: Number(calProb.toFixed(4)),
        band: classifyProbabilityBand(calProb, uncertainLow, uncertainHigh),
      });
    }

    // Aggregate logits by mean across tiles (preserves balanced calibration without single-outlier spike)
    const meanLogit = tileResults.reduce((acc, t) => acc + t.rawLogit, 0) / tileResults.length;
    const rawProbability = sigmoid(meanLogit);
    const calibratedProbability = sigmoid(meanLogit / Math.max(0.05, temperature));
    const band = classifyProbabilityBand(calibratedProbability, uncertainLow, uncertainHigh);

    const noteParts = [
      `Analyzed locally via ${modelName} (${samplingMode === 'native-tiles-384' ? `${tileResults.length} native ${cropSize}×${cropSize} tiles, no downscaling` : `shortest-edge ${shortestEdge}px + center crop ${cropSize}×${cropSize}`}).`,
      calibrationMethod === 'temperature_scaling'
        ? `Temperature scaling applied (T=${temperature.toFixed(3)}).`
        : 'Default uncalibrated temperature (T=1.000).',
    ];
    if (advisoryReason) noteParts.push(advisoryReason);

    return {
      available: true,
      status: 'ok',
      modelName,
      modelVersion,
      modelSha256: actualSha256,
      modelLicense,
      samplingMode,
      rawLogit: Number(meanLogit.toFixed(4)),
      rawProbability: Number(rawProbability.toFixed(4)),
      calibratedProbability: Number(calibratedProbability.toFixed(4)),
      temperature: Number(temperature.toFixed(4)),
      calibrationMethod,
      uncertainBand: [uncertainLow, uncertainHigh],
      band,
      advisoryOnly,
      advisoryReason,
      tileResults,
      watermark,
      evalSummary: evalSum,
      limits: BASE_CLASSIFIER_LIMITS,
      note: noteParts.join(' '),
    };
  } catch (err) {
    return baseError(
      'error',
      `ONNX classifier error: ${err instanceof Error ? err.message : String(err)}`,
      actualSha256
    );
  }
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
}

export async function runVideoFrameClassifier(
  videoPath: string,
  durationSeconds: number | null,
  options?: { maxFrames?: number; timeoutMs?: number }
): Promise<VideoClassifierOutput> {
  const meta = loadModelMeta();
  const evalSum = loadEvalCalibrationSummary();
  const modelName = meta?.modelName ?? 'CommunityForensics-DeepfakeDet-ViT (int8 ONNX)';
  const modelVersion = meta?.version ?? '1.1-int8';
  const modelSha256 = meta?.sha256 ?? null;
  const uncertainLow = meta?.uncertainBand?.low ?? DEFAULT_UNCERTAIN_LOW;
  const uncertainHigh = meta?.uncertainBand?.high ?? DEFAULT_UNCERTAIN_HIGH;
  const advisoryOnly = evalSum ? evalSum.advisoryOnly : true;
  const advisoryReason = !advisoryOnly
    ? null
    : evalSum && typeof evalSum.fprOnReal === 'number' && evalSum.fprOnReal > 0.05
      ? `Display-only advisory mode: measured false-positive rate on real photos is ${(evalSum.fprOnReal * 100).toFixed(1)}% (>5%).`
      : 'Display-only advisory mode: no passing held-out evaluation loaded.';

  const emptyVideo = (status: VideoClassifierOutput['status'], note: string): VideoClassifierOutput => ({
    available: false,
    status,
    modelName,
    modelVersion,
    modelSha256,
    advisoryOnly,
    advisoryReason,
    uncertainBand: [uncertainLow, uncertainHigh],
    framesAnalyzed: 0,
    frames: [],
    stats: {
      minProb: null,
      medianProb: null,
      maxProb: null,
      likelyAiFrames: 0,
      inconclusiveFrames: 0,
      noEvidenceFrames: 0,
    },
    limits: [
      'Video sampling runs an image classifier on individual frames — it does not analyze temporal motion or audio.',
      'Video compression (H.264/H.265/VP9) severely reduces pixel-level classifier accuracy.',
      ...BASE_CLASSIFIER_LIMITS.slice(0, 3),
    ],
    note,
  });

  if (!fs.existsSync(resolveModelPath())) {
    return emptyVideo('unavailable', 'Local ONNX model file is not available for video frame sampling.');
  }

  const maxFrames = Math.max(1, Math.min(8, options?.maxFrames ?? 5));
  const dur = durationSeconds && durationSeconds > 0 ? durationSeconds : 1;
  const timestamps: number[] = [];
  for (let i = 0; i < maxFrames; i += 1) {
    const frac = (i + 0.5) / maxFrames;
    timestamps.push(Number((dur * frac).toFixed(2)));
  }

  const timeoutMs = options?.timeoutMs ?? config.pixelDetectorTimeoutMs;
  const frames: VideoFrameClassifierResult[] = [];
  const tempFrames: string[] = [];

  const safeVideoPath = assertInsideUploadDir(videoPath);
  try {
    for (let idx = 0; idx < timestamps.length; idx += 1) {
      const ts = timestamps[idx];
      const framePath = path.join(config.uploadDir, `vid-frame-${crypto.randomUUID()}.png`);
      tempFrames.push(framePath);
      try {
        await runFfmpegBuffer(
          'ffmpeg',
          ['-v', 'error', '-y', '-protocol_whitelist', 'file', '-ss', String(ts), '-i', safeVideoPath, '-frames:v', '1', framePath],
          null,
          timeoutMs,
          1024 * 1024
        );
        const buf = await fsPromises.readFile(framePath);
        if (buf.length === 0) continue;
        const out = await runOnnxImageClassifier(buf, { timeoutMs, checkWatermark: false });
        if (out.status === 'ok' && out.calibratedProbability !== null && out.rawProbability !== null && out.band) {
          frames.push({
            frameIndex: idx,
            timestampSec: ts,
            rawProbability: out.rawProbability,
            calibratedProbability: out.calibratedProbability,
            band: out.band,
            samplingMode: out.samplingMode,
          });
        }
      } catch {
        // skip unreadable timestamp
      }
    }
  } finally {
    await Promise.all(tempFrames.map((p) => fsPromises.rm(p, { force: true }).catch(() => undefined)));
  }

  if (frames.length === 0) {
    return emptyVideo('skipped', 'Could not extract video frames for classifier sampling.');
  }

  const probs = frames.map((f) => f.calibratedProbability);
  return {
    available: true,
    status: 'ok',
    modelName,
    modelVersion,
    modelSha256,
    advisoryOnly,
    advisoryReason,
    uncertainBand: [uncertainLow, uncertainHigh],
    framesAnalyzed: frames.length,
    frames,
    stats: {
      minProb: Number(Math.min(...probs).toFixed(4)),
      medianProb: Number(median(probs).toFixed(4)),
      maxProb: Number(Math.max(...probs).toFixed(4)),
      likelyAiFrames: frames.filter((f) => f.band === 'likely_ai').length,
      inconclusiveFrames: frames.filter((f) => f.band === 'inconclusive').length,
      noEvidenceFrames: frames.filter((f) => f.band === 'no_ai_evidence').length,
    },
    limits: [
      'Per-frame image classifier stats only — no single score represents the entire video.',
      'Video codec compression (H.264/H.265/VP9) degrades pixel classifier reliability.',
      'Temporal consistency, lip-sync, and audio synthesis are NOT evaluated.',
      'Results in the uncertain band (0.35–0.65) are reported as Inconclusive.',
    ],
    note: `Sampled ${frames.length} frame(s) across ${dur.toFixed(1)}s. Showing per-frame probabilities (min=${Math.min(...probs).toFixed(2)}, median=${median(probs).toFixed(2)}, max=${Math.max(...probs).toFixed(2)}).`,
  };
}
