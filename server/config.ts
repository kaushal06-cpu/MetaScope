import os from 'node:os';
import path from 'node:path';
import { z } from 'zod';

export const ALLOWED_EXTENSIONS = [
  // Images & RAW
  'jpg', 'jpeg', 'png', 'heic', 'heif', 'avif', 'webp', 'tiff', 'tif', 'gif', 'bmp',
  'cr2', 'nef', 'arw', 'dng',
  // Video
  'mp4', 'mov', 'avi', 'mkv', 'webm', '3gp',
  // Audio
  'mp3', 'wav', 'flac', 'm4a', 'ogg',
  // Documents
  'pdf', 'docx', 'xlsx', 'pptx', 'odt', 'ods', 'odp',
] as const;

export const ALLOWED_MIME_TYPES = [
  'image/jpeg', 'image/png', 'image/heic', 'image/heif', 'image/avif', 'image/webp',
  'image/tiff', 'image/gif', 'image/bmp',
  'image/x-canon-cr2', 'image/x-nikon-nef', 'image/x-sony-arw', 'image/x-adobe-dng',
  'video/mp4', 'video/quicktime', 'video/x-msvideo', 'video/x-matroska', 'video/webm', 'video/3gpp',
  'audio/mpeg', 'audio/wav', 'audio/flac', 'audio/mp4', 'audio/ogg',
  'application/pdf',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  'application/vnd.oasis.opendocument.text',
  'application/vnd.oasis.opendocument.spreadsheet',
  'application/vnd.oasis.opendocument.presentation',
] as const;

export const STRICT_CATEGORIES = [
  'image',
  'video',
  'audio',
  'document',
  'archive',
  'code',
  'binary',
] as const;

export type StrictCategory = (typeof STRICT_CATEGORIES)[number];

export const DEFAULT_ALLOWED_CATEGORIES: readonly StrictCategory[] = [
  'image',
  'video',
  'audio',
  'document',
];

const optionalPositiveInt = (defaultValue: number) =>
  z.preprocess(
    (val) => (val === undefined || val === null || String(val).trim() === '' ? undefined : String(val).trim()),
    z
      .string()
      .regex(/^\d+$/, 'must be a positive integer')
      .transform((v) => Number.parseInt(v, 10))
      .refine((n) => n > 0, 'must be greater than 0')
      .optional()
      .default(defaultValue)
  );

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).optional().default('development'),
  PORT: optionalPositiveInt(3000),
  CORS_ORIGIN: z.string().optional().default(''),
  TRUST_PROXY: z.string().optional().default('1'),
  REDIS_URL: z.string().optional().default(''),
  UPLOAD_DIR: z.string().optional().default(''),
  MAX_UPLOAD_GB: optionalPositiveInt(2),
  MAX_UPLOAD_MB: z.preprocess(
    (val) => (val === undefined || val === null || String(val).trim() === '' ? undefined : String(val).trim()),
    z
      .string()
      .regex(/^\d+$/, 'must be a positive integer')
      .transform((v) => Number.parseInt(v, 10))
      .refine((n) => n > 0, 'must be greater than 0')
      .optional()
  ),
  UPLOAD_CHUNK_MB: optionalPositiveInt(5),
  JOB_TTL_MINUTES: optionalPositiveInt(15),
  UPLOAD_SESSION_TTL_HOURS: optionalPositiveInt(6),
  WORKER_CONCURRENCY: optionalPositiveInt(2),
  JOB_TIME_BUDGET_SEC: optionalPositiveInt(600),
  MIN_FREE_DISK_MB: optionalPositiveInt(128),
  PER_USER_QUOTA_GB: optionalPositiveInt(5),
  MAX_IMAGE_MB: optionalPositiveInt(1024),
  MAX_AUDIO_MB: optionalPositiveInt(2048),
  MAX_DOCUMENT_MB: optionalPositiveInt(1024),
  MAX_CODE_MB: optionalPositiveInt(128),
  STRICT_VALIDATION: z.preprocess(
    (val) => (val === undefined || val === null || String(val).trim() === '' ? undefined : String(val).trim().toLowerCase()),
    z.enum(['true', 'false', '1', '0']).optional()
  ),
  UPLOAD_POLICY: z.preprocess(
    (val) => (val === undefined || val === null || String(val).trim() === '' ? undefined : String(val).trim().toLowerCase()),
    z.enum(['strict', 'inspect-only']).optional()
  ),
  ALLOWED_CATEGORIES: z.string().optional().default(''),
  ARCHIVE_MAX_ENTRIES: optionalPositiveInt(150_000),
  EXIFTOOL_TIMEOUT_MS: optionalPositiveInt(20000),
  FFPROBE_TIMEOUT_MS: optionalPositiveInt(20000),
  PIXEL_DETECTOR: z
    .preprocess(
      (val) => (val === undefined || String(val).trim() === '' ? 'onnx' : String(val).trim().toLowerCase()),
      z.enum(['none', 'http', 'onnx'])
    ),
  APP_ROOT: z.string().optional().default(''),
  MODELS_DIR: z.string().optional().default(''),
  PIXEL_DETECTOR_URL: z.string().optional().default(''),
  PIXEL_DETECTOR_MODEL_PATH: z.string().optional().default(''),
  PIXEL_DETECTOR_TIMEOUT_MS: optionalPositiveInt(10000),
  PIXEL_DETECTOR_MAX_MB: optionalPositiveInt(25),
  C2PA_TRUST_ANCHORS_PATH: z.string().optional().default(''),
  C2PA_TSA_TRUST_ANCHORS_PATH: z.string().optional().default(''),
  C2PA_ONLINE_VERIFY: z.preprocess(
    (val) => (val === undefined || val === null || String(val).trim() === '' ? 'false' : String(val).trim().toLowerCase()),
    z.enum(['true', 'false', '1', '0'])
  ),
  TRUSTMARK_MODEL_PATH: z.string().optional().default(''),
  RATE_LIMIT_WINDOW_MIN: optionalPositiveInt(15),
  RATE_LIMIT_MAX_API: optionalPositiveInt(600),
  RATE_LIMIT_MAX_INSPECT: optionalPositiveInt(120),
  RATE_LIMIT_MAX_CHUNKS: optionalPositiveInt(100_000),
  RATE_LIMIT_MAX_REPORT: optionalPositiveInt(60),
  RATE_LIMIT_MAX_STRIP: optionalPositiveInt(30),
}).superRefine((val, ctx) => {
  if (val.PIXEL_DETECTOR === 'http' && val.PIXEL_DETECTOR_URL.trim().length > 0) {
    try {
      const parsed = new URL(val.PIXEL_DETECTOR_URL.trim());
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['PIXEL_DETECTOR_URL'],
          message: 'must use http:// or https://',
        });
      }
    } catch {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['PIXEL_DETECTOR_URL'],
        message: 'must be a valid URL',
      });
    }
  }
  if (val.REDIS_URL.trim().length > 0) {
    try {
      const parsed = new URL(val.REDIS_URL.trim());
      if (parsed.protocol !== 'redis:' && parsed.protocol !== 'rediss:') {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['REDIS_URL'],
          message: 'must use redis:// or rediss://',
        });
      }
    } catch {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['REDIS_URL'],
        message: 'must be a valid Redis connection URL',
      });
    }
  }
  if (val.ALLOWED_CATEGORIES.trim().length > 0) {
    const tokens = val.ALLOWED_CATEGORIES.split(',')
      .map((t) => t.trim().toLowerCase())
      .filter(Boolean);
    const invalid = tokens.filter((t) => !(STRICT_CATEGORIES as readonly string[]).includes(t));
    if (invalid.length > 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['ALLOWED_CATEGORIES'],
        message: `invalid category value(s): ${invalid.join(', ')}. Allowed: ${STRICT_CATEGORIES.join(', ')}`,
      });
    }
  }
});

export function formatSizeLimit(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const gb = 1024 * 1024 * 1024;
  const mb = 1024 * 1024;
  if (bytes >= gb && bytes % gb === 0) {
    return `${bytes / gb} GB`;
  }
  if (bytes >= mb) {
    const val = bytes / mb;
    return `${Number.isInteger(val) ? val : val.toFixed(1)} MB`;
  }
  const kb = 1024;
  if (bytes >= kb) {
    return `${Math.round(bytes / kb)} KB`;
  }
  return `${bytes} B`;
}

function parseTrustProxy(raw: string): boolean | number | string {
  const trimmed = raw.trim().toLowerCase();
  if (trimmed === '' || trimmed === 'false' || trimmed === '0') return false;
  if (trimmed === 'true') return true;
  if (/^\d+$/.test(trimmed)) return Number.parseInt(trimmed, 10);
  return raw.trim();
}

export function validateTrustProxy(trustProxy: boolean | number | string, isProduction: boolean): {
  valid: boolean;
  source: string;
  warning?: string;
} {
  if (trustProxy === false) {
    return {
      valid: true,
      source: 'socket remote address (TRUST_PROXY=false)',
      warning: isProduction
        ? 'TRUST_PROXY is false in production. If running behind a reverse proxy (Render, Fly, Railway, Nginx, Cloudflare), req.ip will resolve to the proxy IP instead of the client IP.'
        : undefined,
    };
  }
  if (trustProxy === true) {
    return {
      valid: true,
      source: 'leftmost X-Forwarded-For (TRUST_PROXY=true)',
      warning: isProduction
        ? 'TRUST_PROXY=true trusts the entire X-Forwarded-For chain and allows clients to spoof rate-limit IPs. Prefer a numeric hop count (e.g. TRUST_PROXY=1) or explicit proxy CIDR.'
        : undefined,
    };
  }
  if (typeof trustProxy === 'number') {
    if (!Number.isInteger(trustProxy) || trustProxy < 0 || trustProxy > 16) {
      return {
        valid: false,
        source: `invalid hop count (${trustProxy})`,
      };
    }
    return {
      valid: true,
      source: `X-Forwarded-For with ${trustProxy} trusted proxy hop(s) (TRUST_PROXY=${trustProxy})`,
    };
  }
  const trimmed = trustProxy.trim();
  const allowedKeywords = new Set(['loopback', 'linklocal', 'uniquelocal']);
  const tokens = trimmed.split(',').map((t) => t.trim()).filter(Boolean);
  const ipOrCidrPattern = /^(?:\d{1,3}(?:\.\d{1,3}){3}(?:\/\d{1,2})?|[0-9a-fA-F:]+(?:\/\d{1,3})?)$/;
  const allValid = tokens.length > 0 && tokens.every((t) => allowedKeywords.has(t.toLowerCase()) || ipOrCidrPattern.test(t));
  if (!allValid) {
    return {
      valid: false,
      source: `invalid TRUST_PROXY value "${trimmed}"`,
    };
  }
  return {
    valid: true,
    source: `trusted proxy addresses (${trimmed})`,
  };
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env) {
  const parsed = envSchema.safeParse(env);
  if (!parsed.success) {
    const details = parsed.error.issues
      .map((issue) => `  - ${issue.path.join('.') || 'env'}: ${issue.message}`)
      .join('\n');
    throw new Error(`Invalid environment configuration:\n${details}`);
  }
  const e = parsed.data;
  const isProduction = e.NODE_ENV === 'production';
  const trustProxy = parseTrustProxy(e.TRUST_PROXY);
  if (isProduction) {
    const tpCheck = validateTrustProxy(trustProxy, true);
    if (!tpCheck.valid) {
      throw new Error(`Invalid environment configuration:\n  - TRUST_PROXY: ${tpCheck.source}`);
    }
  }
  const maxUploadGb = e.MAX_UPLOAD_GB;
  const maxUploadMb = e.MAX_UPLOAD_MB ?? maxUploadGb * 1024;
  const maxUploadBytes = maxUploadMb * 1024 * 1024;
  const maxUploadLabel = formatSizeLimit(maxUploadBytes);
  const chunkSizeMb = Math.min(256, Math.max(1, e.UPLOAD_CHUNK_MB));
  const strictValidation =
    e.STRICT_VALIDATION === undefined
      ? isProduction
      : e.STRICT_VALIDATION === 'true' || e.STRICT_VALIDATION === '1';
  const uploadPolicy: 'strict' | 'inspect-only' =
    e.UPLOAD_POLICY ?? (isProduction ? 'strict' : 'inspect-only');
  const parsedAllowedCategories = e.ALLOWED_CATEGORIES.trim()
    ? Array.from(
        new Set(
          e.ALLOWED_CATEGORIES.split(',')
            .map((t) => t.trim().toLowerCase())
            .filter((t): t is StrictCategory => (STRICT_CATEGORIES as readonly string[]).includes(t))
        )
      )
    : [...DEFAULT_ALLOWED_CATEGORIES];
  const uploadDir = e.UPLOAD_DIR.trim()
    ? path.resolve(e.UPLOAD_DIR.trim())
    : path.resolve(os.tmpdir(), 'metascope-uploads');
  const appRoot = e.APP_ROOT.trim() ? path.resolve(e.APP_ROOT.trim()) : process.cwd();
  const modelsDir = e.MODELS_DIR.trim()
    ? path.resolve(e.MODELS_DIR.trim())
    : path.join(appRoot, 'server', 'assets', 'models');

  return {
    appRoot,
    modelsDir,
    port: e.PORT,
    nodeEnv: e.NODE_ENV,
    isProduction,
    strictValidation,
    uploadPolicy,
    allowedCategories: parsedAllowedCategories,
    trustProxy,
    redisUrl: e.REDIS_URL.trim(),
    corsOrigins: e.CORS_ORIGIN
      .split(',')
      .map((origin) => origin.trim())
      .filter(Boolean),
    maxUploadGb,
    maxUploadMb,
    maxUploadBytes,
    maxUploadLabel,
    chunkSizeMb,
    chunkSizeBytes: chunkSizeMb * 1024 * 1024,
    singleShotMaxBytes: 4 * 1024 * 1024,
    jobTtlMs: e.JOB_TTL_MINUTES * 60 * 1000,
    uploadSessionTtlMs: e.UPLOAD_SESSION_TTL_HOURS * 60 * 60 * 1000,
    workerPoolConcurrency: Math.min(8, Math.max(1, e.WORKER_CONCURRENCY)),
    jobTimeBudgetMs: e.JOB_TIME_BUDGET_SEC * 1000,
    minFreeDiskBytes: e.MIN_FREE_DISK_MB * 1024 * 1024,
    perUserQuotaBytes: e.PER_USER_QUOTA_GB * 1024 * 1024 * 1024,
    largeFileSampleThresholdBytes: 32 * 1024 * 1024,
    sampleBlockBytes: 256 * 1024,
    sampleBlockCount: 8,
    perCategoryMaxBytes: {
      image: e.MAX_IMAGE_MB * 1024 * 1024,
      video: maxUploadBytes,
      audio: e.MAX_AUDIO_MB * 1024 * 1024,
      document: e.MAX_DOCUMENT_MB * 1024 * 1024,
      code: e.MAX_CODE_MB * 1024 * 1024,
      archive: maxUploadBytes,
      binary: maxUploadBytes,
      generic: maxUploadBytes,
    },
    zipLimits: {
      maxEntries: e.ARCHIVE_MAX_ENTRIES,
      maxTotalUncompressedBytes: 2 * 1024 * 1024 * 1024,
      maxCompressionRatio: 100,
      maxSingleXmlBytes: 10 * 1024 * 1024,
      maxRecursionDepth: 5,
      maxAnalysisTimeMs: 30_000,
    },
    exiftoolTimeoutMs: e.EXIFTOOL_TIMEOUT_MS,
    ffprobeTimeoutMs: e.FFPROBE_TIMEOUT_MS,
    pixelDetector: e.PIXEL_DETECTOR,
    pixelDetectorUrl: e.PIXEL_DETECTOR_URL.trim(),
    pixelDetectorModelPath: e.PIXEL_DETECTOR_MODEL_PATH.trim(),
    pixelDetectorTimeoutMs: e.PIXEL_DETECTOR_TIMEOUT_MS,
    pixelDetectorMaxBytes: e.PIXEL_DETECTOR_MAX_MB * 1024 * 1024,
    c2paTrustAnchorsPath: e.C2PA_TRUST_ANCHORS_PATH.trim(),
    c2paTsaTrustAnchorsPath: e.C2PA_TSA_TRUST_ANCHORS_PATH.trim(),
    c2paOnlineVerify: e.C2PA_ONLINE_VERIFY === 'true' || e.C2PA_ONLINE_VERIFY === '1',
    trustmarkModelPath: e.TRUSTMARK_MODEL_PATH.trim(),
    rateLimitWindowMs: e.RATE_LIMIT_WINDOW_MIN * 60 * 1000,
    rateLimitMaxApi: e.RATE_LIMIT_MAX_API,
    rateLimitMaxInspect: e.RATE_LIMIT_MAX_INSPECT,
    rateLimitMaxChunks: e.RATE_LIMIT_MAX_CHUNKS,
    rateLimitMaxReport: e.RATE_LIMIT_MAX_REPORT,
    rateLimitMaxStrip: e.RATE_LIMIT_MAX_STRIP,
    uploadDir,
    staleFileAgeMs: 30 * 60 * 1000,
  };
}

export const config = loadConfig();
