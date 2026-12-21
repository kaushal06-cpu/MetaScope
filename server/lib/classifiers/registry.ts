import fs from 'node:fs';
import {
  type ImageClassifierOutput,
  loadModelMeta,
  resolveModelPath,
  runOnnxImageClassifier,
} from '../onnxClassifier';
import { createCapcheckClassifier } from './capcheckAdapter';

export interface ClassifierDescriptor {
  id: string;
  displayName: string;
  repoId: string;
  revision: string;
  license: string;
  architecture: string;
  trainingScope: string;
  recommendedRole: 'primary' | 'comparative_benchmark' | 'researched_rejected';
  status: 'installed' | 'optional_uninstalled' | 'not_integrated';
  expectedSha256: string | null;
  approxSizeBytes: number | null;
  notes: string;
}

export interface ImageForensicClassifier {
  readonly descriptor: ClassifierDescriptor;
  isAvailable(): boolean;
  classify(
    buffer: Buffer,
    options?: {
      timeoutMs?: number;
      checkWatermark?: boolean;
      expectedSha256?: string | null;
    }
  ): Promise<ImageClassifierOutput>;
}

/**
 * Catalog of verified primary and researched comparative image forensic models.
 * Only models with verified local weights and pinned SHA-256 checksums are marked "installed".
 */
export const IMAGE_CLASSIFIER_CATALOG: ClassifierDescriptor[] = [
  {
    id: 'community-forensics-vit-s-int8',
    displayName: 'CommunityForensics-DeepfakeDet-ViT (int8 ONNX)',
    repoId: 'buildborderless/CommunityForensics-DeepfakeDet-ViT',
    revision: 'ac6ee457bea904a373065754107451793b56db00',
    license: 'MIT',
    architecture: 'ViT-Small patch16 384x384 (int8 ONNX, single sigmoid logit)',
    trainingScope: 'Multi-generator (thousands of diffusion/GAN generators, CVPR 2025 Community Forensics corpus)',
    recommendedRole: 'primary',
    status: 'installed',
    expectedSha256: '968f113f1107d58bfc73444b6e87020e2d541780ad43b7a1ac3e3b18b86c2bbd',
    approxSizeBytes: 23_028_026,
    notes: 'Default offline local classifier. Never replaced without comparative benchmarking on a large multi-generator held-out set.',
  },
  {
    id: 'capcheck-vit-cifake-int8',
    displayName: 'capcheck/ai-image-detection (onnx-community int8)',
    repoId: 'onnx-community/ai-image-detection-ONNX',
    revision: 'e3cfe99f2841930a040a6281682c10c989965603',
    license: 'Apache-2.0',
    architecture: 'ViT-Base patch16 224x224 (int8 ONNX, id2label REAL/FAKE)',
    trainingScope: 'CIFAKE (32x32 upscaled CIFAR-10 / Stable Diffusion 1.4)',
    recommendedRole: 'comparative_benchmark',
    status: 'optional_uninstalled',
    expectedSha256: '08b349f1b535f2f0cc2a8610bbf57c27593a0364e78b6c91205c0ff2bf29d714',
    approxSizeBytes: 87_333_629,
    notes: 'Researched as a comparative baseline only. Because CIFAKE is narrow (low-res SD 1.4), it must NOT replace CommunityForensics for general photographs.',
  },
];

const communityForensicsAdapter: ImageForensicClassifier = {
  get descriptor(): ClassifierDescriptor {
    const meta = loadModelMeta();
    const installed = fs.existsSync(resolveModelPath());
    return {
      ...IMAGE_CLASSIFIER_CATALOG[0],
      displayName: meta?.modelName ?? IMAGE_CLASSIFIER_CATALOG[0].displayName,
      expectedSha256: meta?.sha256 ?? IMAGE_CLASSIFIER_CATALOG[0].expectedSha256,
      status: installed ? 'installed' : 'optional_uninstalled',
    };
  },
  isAvailable(): boolean {
    return fs.existsSync(resolveModelPath());
  },
  async classify(buffer, options) {
    return runOnnxImageClassifier(buffer, options);
  },
};

const capcheckAdapter = createCapcheckClassifier();

const registeredClassifiers = new Map<string, ImageForensicClassifier>([
  [communityForensicsAdapter.descriptor.id, communityForensicsAdapter],
  [capcheckAdapter.descriptor.id, capcheckAdapter],
]);

export function registerImageClassifier(classifier: ImageForensicClassifier): void {
  if (!classifier.descriptor.id.trim()) {
    throw new Error('Classifier descriptor id must be non-empty.');
  }
  registeredClassifiers.set(classifier.descriptor.id, classifier);
}

export function getImageClassifier(id = 'community-forensics-vit-s-int8'): ImageForensicClassifier | null {
  return registeredClassifiers.get(id) ?? null;
}

export function listRegisteredImageClassifiers(): ClassifierDescriptor[] {
  const registered = Array.from(registeredClassifiers.values()).map((c) => c.descriptor);
  const seen = new Set(registered.map((d) => d.id));
  const catalogExtras = IMAGE_CLASSIFIER_CATALOG.filter((d) => !seen.has(d.id));
  return [...registered, ...catalogExtras];
}

export function getPrimaryImageClassifier(): ImageForensicClassifier {
  const requestedId = (process.env.IMAGE_CLASSIFIER_ID ?? '').trim();
  if (requestedId) {
    const found = registeredClassifiers.get(requestedId);
    if (found) return found;
  }
  return communityForensicsAdapter;
}

/**
 * Audio candidate models evaluated during research (none bundled due to missing ONNX weights,
 * replay-only training scope, or license/runtime constraints).
 * Verified directly via Hugging Face API in this repository.
 */
export const AUDIO_MODEL_RESEARCH_NOTES = [
  {
    repoId: 'ai8shiro/deepfake-audio-wav2vec2-ONNX',
    revision: '78a7991b7f413bd6ce15efd7cb27000736acc78a',
    category: 'speech' as const,
    license: 'MIT',
    hasOnnx: true,
    baseModel: 'Vansh180/deepfake-audio-wav2vec2',
    approxSizeBytes: 89_855_582,
    trainingDataset: 'Balanced ASVspoof 2021 PA (physical access replay)',
    decision: 'not_integrated' as const,
    reason: 'Trained on replay/PA spoofing rather than modern TTS or voice cloning; 0 likes, unvalidated on modern synthesis.',
  },
  {
    repoId: 'onnx-community/deepfake-audio-wav2vec2-ONNX',
    revision: '41350516658d3034f93747c84b9aac65261a6f3f',
    category: 'speech' as const,
    license: 'unknown',
    hasOnnx: false,
    trainingDataset: 'none (empty repo)',
    decision: 'not_integrated' as const,
    reason: 'Repository contains only .gitattributes (0 bytes of weights).',
  },
  {
    repoId: 'mo-thecreator/Deepfake-audio-detection',
    revision: 'main',
    category: 'speech' as const,
    license: 'apache-2.0',
    hasOnnx: false,
    trainingDataset: 'unspecified',
    decision: 'not_integrated' as const,
    reason: 'PyTorch safetensors only (no ONNX export) and container has no torch/transformers runtime.',
  },
  {
    repoId: 'MelodyMachine/Deepfake-audio-detection-V2',
    revision: 'main',
    category: 'speech' as const,
    license: 'apache-2.0',
    hasOnnx: false,
    trainingDataset: 'audiofolder (unspecified providers)',
    decision: 'not_integrated' as const,
    reason: 'PyTorch safetensors only (no ONNX export) and container has no torch/transformers runtime.',
  },
  {
    repoId: 'Gustking/wav2vec2-large-xlsr-deepfake-audio-classification',
    revision: 'main',
    category: 'speech' as const,
    license: 'apache-2.0',
    hasOnnx: false,
    trainingDataset: 'unspecified',
    decision: 'not_integrated' as const,
    reason: 'PyTorch safetensors only (no ONNX export) and container has no torch/transformers runtime.',
  },
  {
    repoId: 'Sadanie/pellav3-audio-deepfake-detector',
    revision: 'main',
    category: 'speech' as const,
    license: 'other',
    hasOnnx: false,
    trainingDataset: 'unspecified',
    decision: 'not_integrated' as const,
    reason: 'Custom license ("other") and .pt PyTorch checkpoint only (no ONNX).',
  },
  {
    repoId: 'AI-Music-Detection/ai_music_detection_large_60s',
    revision: 'main',
    category: 'music' as const,
    license: 'unspecified',
    hasOnnx: false,
    trainingDataset: 'SleepyJesse/ai_music_large',
    decision: 'not_integrated' as const,
    reason: 'No license declared and PyTorch safetensors only (no ONNX export). AI music detection kept strictly separate from speech.',
  },
];

