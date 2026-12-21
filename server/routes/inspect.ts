import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import express, { type NextFunction, type Request, type Response } from 'express';
import { rateLimit } from 'express-rate-limit';
import multer from 'multer';
import { z } from 'zod';
import type { InspectionResult, StripMetadataResult } from '../../src/types/metadata';
import { config } from '../config';
import {
  assembleUploadSession,
  deleteUploadSession,
  getUploadSession,
  initUploadSession,
  saveUploadChunk,
} from '../lib/chunkStore';
import { assertInsideUploadDir, ensureUploadDir, safeDeleteFile } from '../lib/cleanup';
import { getExifToolVersion, stripMetadataWithExifTool } from '../lib/exiftoolService';
import { detectFileTypeFromPath } from '../lib/fileType';
import {
  InspectionPipelineError,
  runInspectionPipeline,
  runPasteCodeInspection,
  sanitizeDisplayFilename,
} from '../lib/inspectPipeline';
import { jobWorkerPool } from '../lib/jobQueue';
import {
  cancelJob,
  completeJob,
  createJob,
  failJob,
  getJobAsync,
  getJobStoreMode,
  getSharedRedisClient,
  sanitizeJobForClient,
  subscribeToJob,
  updateJobStage,
} from '../lib/jobStore';
import {
  attachOwnerToken,
  generateOwnerToken,
  hashOwnerToken,
  requestOwnsHash,
} from '../lib/ownership';
import { generatePdfReport } from '../lib/pdfReport';
import { HybridRateLimitStore } from '../lib/redisRateLimitStore';
import { getC2paHealthInfo } from '../lib/c2paVerifier';
import { getOnnxModelHealthInfo } from '../lib/onnxClassifier';
import { probeSystemTools } from '../lib/toolHealth';

function sanitizeDownloadBase(rawName: string): string {
  const withoutExt = rawName.replace(/\.[^/.]+$/, '');
  const slug = withoutExt
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
  return slug || 'media';
}

const storage = multer.diskStorage({
  destination: (_req, _file, cb) => {
    ensureUploadDir()
      .then(() => cb(null, config.uploadDir))
      .catch((err) => cb(err as Error, config.uploadDir));
  },
  filename: (_req, _file, cb) => {
    cb(null, `${crypto.randomUUID()}.tmp`);
  },
});

const upload = multer({
  storage,
  limits: {
    fileSize: config.maxUploadBytes,
    files: 1,
    fields: 6,
  },
});

function sendApiError(res: Response, status: number, code: string, error: string): void {
  res.status(status).type('application/json').json({
    error,
    code,
    requestId: res.locals.requestId,
  });
}

const inspectLimiter = rateLimit({
  windowMs: config.rateLimitWindowMs,
  max: config.rateLimitMaxInspect,
  standardHeaders: true,
  legacyHeaders: false,
  store: new HybridRateLimitStore('inspect', getSharedRedisClient),
  handler: (_req, res) => {
    sendApiError(res, 429, 'RATE_LIMITED', 'Too many uploads from this address. Please wait a few minutes and try again.');
  },
});

const chunkLimiter = rateLimit({
  windowMs: config.rateLimitWindowMs,
  max: config.rateLimitMaxChunks,
  standardHeaders: true,
  legacyHeaders: false,
  store: new HybridRateLimitStore('chunks', getSharedRedisClient),
  handler: (_req, res) => {
    sendApiError(res, 429, 'RATE_LIMITED', 'Too many upload chunk requests. Please wait a moment and retry.');
  },
});

const reportLimiter = rateLimit({
  windowMs: config.rateLimitWindowMs,
  max: config.rateLimitMaxReport,
  standardHeaders: true,
  legacyHeaders: false,
  store: new HybridRateLimitStore('report', getSharedRedisClient),
  handler: (_req, res) => {
    sendApiError(res, 429, 'RATE_LIMITED', 'Too many PDF report requests. Please wait a moment and try again.');
  },
});

const stripLimiter = rateLimit({
  windowMs: config.rateLimitWindowMs,
  max: config.rateLimitMaxStrip,
  standardHeaders: true,
  legacyHeaders: false,
  store: new HybridRateLimitStore('strip', getSharedRedisClient),
  handler: (_req, res) => {
    sendApiError(res, 429, 'RATE_LIMITED', 'Too many strip requests. Please wait a moment and try again.');
  },
});

const initChunkSchema = z.object({
  fileName: z.string().min(1).max(220),
  sizeBytes: z.number().int().nonnegative(),
  mimeType: z.string().max(120).optional(),
  expectedSha256: z.string().regex(/^[0-9a-fA-F]{64}$/).optional(),
  lastModified: z.number().finite().positive().optional(),
  preferredChunkSizeBytes: z.number().int().positive().max(256 * 1024 * 1024).optional(),
});

const pasteCodeSchema = z.object({
  code: z.string().min(1).max(2 * 1024 * 1024),
  fileName: z.string().max(180).optional(),
  languageHint: z.string().max(60).optional(),
});

const pdfRequestSchema = z.object({
  hideSensitive: z.boolean().default(false),
  includeThumbnail: z.boolean().default(true),
  includeMap: z.boolean().default(true),
  valueMode: z.enum(['interpreted', 'raw']).default('interpreted'),
  report: z.object({
    id: z.string().max(80),
    inspectedAt: z.string().max(80),
    processingMs: z.number().finite().nonnegative(),
    category: z.enum(['image', 'video', 'audio', 'document', 'code', 'archive', 'binary', 'generic']),
    file: z.object({
      name: z.string().max(220),
      sizeBytes: z.number().finite().nonnegative(),
      sizeFormatted: z.string().max(40),
      mimeType: z.string().max(120),
      sha256: z.string().max(128),
    }).passthrough(),
    image: z.record(z.string(), z.unknown()).nullable().optional(),
    video: z.record(z.string(), z.unknown()).nullable().optional(),
    audio: z.record(z.string(), z.unknown()).nullable().optional(),
    document: z.record(z.string(), z.unknown()).nullable().optional(),
    gps: z.record(z.string(), z.unknown()).nullable().optional(),
    privacy: z.record(z.string(), z.unknown()),
    insights: z.array(z.record(z.string(), z.unknown())).max(40).default([]),
    integrity: z.object({
      level: z.enum(['clean', 'caution', 'alert']),
      label: z.string().max(80),
      summary: z.string().max(400),
    }),
    conflicts: z.array(z.record(z.string(), z.unknown())).default([]),
    timeline: z.array(z.record(z.string(), z.unknown())).default([]),
    structure: z.record(z.string(), z.unknown()),
    sections: z.array(z.record(z.string(), z.unknown())).max(20),
    rawExifTool: z.record(z.string(), z.unknown()).nullable().optional(),
    rawExifToolInterpreted: z.record(z.string(), z.unknown()).nullable().optional(),
    tools: z.array(z.record(z.string(), z.unknown())).default([]),
    assets: z.record(z.string(), z.unknown()).optional(),
    thumbnailDataUrl: z.string().max(3_500_000).nullable().optional(),
    forensics: z.record(z.string(), z.unknown()).nullable().optional(),
    codeReport: z.record(z.string(), z.unknown()).nullable().optional(),
    binaryReport: z.record(z.string(), z.unknown()).nullable().optional(),
    archiveReport: z.record(z.string(), z.unknown()).nullable().optional(),
    integrityReport: z.record(z.string(), z.unknown()).nullable().optional(),
    extendedFormat: z.record(z.string(), z.unknown()).nullable().optional(),
    aiDetection: z.record(z.string(), z.unknown()).nullable().optional(),
    pixelAnalysis: z.record(z.string(), z.unknown()).nullable().optional(),
    validity: z.object({
      status: z.enum(['valid', 'damaged', 'unreadable']),
      reasons: z.array(z.string()),
    }).optional(),
    serverDeletedFile: z.boolean(),
  }),
});

export const inspectRouter = express.Router();

function kickOffAsyncJob(opts: {
  tempPath: string;
  originalName: string;
  declaredMimeType: string;
  lastModifiedMs?: number | null;
  allowGeneric?: boolean;
  c2paOnlineVerify?: boolean;
  ownerTokenHash: string;
}) {
  const job = createJob(sanitizeDisplayFilename(opts.originalName), opts.ownerTokenHash);
  jobWorkerPool.enqueue(
    job.jobId,
    async (signal) => {
      try {
        const result = await runInspectionPipeline({
          tempPath: opts.tempPath,
          originalName: opts.originalName,
          declaredMimeType: opts.declaredMimeType,
          lastModifiedMs: opts.lastModifiedMs,
          allowGeneric: opts.allowGeneric,
          c2paOnlineVerify: opts.c2paOnlineVerify,
          signal,
          onStage: (stage) => updateJobStage(job.jobId, stage),
        });
        if (!signal.aborted) {
          completeJob(job.jobId, result);
        }
      } catch (err: unknown) {
        if (signal.aborted) {
          cancelJob(job.jobId);
          return;
        }
        const status = err instanceof InspectionPipelineError ? err.statusCode : 500;
        const code = err instanceof InspectionPipelineError ? err.code : 'INSPECTION_FAILED';
        const message =
          err instanceof Error && (err instanceof InspectionPipelineError || err.message.includes('zip bomb'))
            ? err.message
            : 'Could not parse this file. It may be corrupted, encrypted, or encoded in an unsupported variant.';
        console.error(`[MetaScope job ${job.jobId}] failed (${code}):`, err instanceof Error ? err.message : err);
        failJob(job.jobId, message, status, code);
      }
    },
    () => {
      cancelJob(job.jobId);
      void safeDeleteFile(opts.tempPath);
    }
  );
  return job;
}

inspectRouter.get('/health', async (_req: Request, res: Response) => {
  const toolStatus = await probeSystemTools();
  const c2paHealth = getC2paHealthInfo();
  const modelHealth = getOnnxModelHealthInfo();
  res.type('application/json').json({
    status: 'ok',
    service: 'metascope-api',
    maxUploadGb: config.maxUploadGb,
    maxUploadMb: config.maxUploadMb,
    maxUploadLabel: config.maxUploadLabel,
    chunkSizeMb: config.chunkSizeMb,
    uploadPolicy: config.uploadPolicy,
    allowedCategories: config.allowedCategories,
    strictValidation: config.strictValidation,
    asyncJobs: true,
    jobStore: getJobStoreMode(),
    pixelDetector: config.pixelDetector,
    detectorMode: modelHealth.detectorMode,
    modelName: modelHealth.modelName,
    modelVersion: modelHealth.modelVersion,
    modelChecksum: modelHealth.modelChecksum,
    modelLicense: modelHealth.modelLicense,
    modelFileExists: modelHealth.modelFileExists,
    advisoryOnly: modelHealth.advisoryOnly,
    calibrationTemperature: modelHealth.calibrationTemperature,
    c2paLibraryVersion: c2paHealth.libraryVersion,
    trustListDate: c2paHealth.trustListDate,
    trustListCommitSha: c2paHealth.trustListCommitSha,
    trustListAvailable: c2paHealth.trustListAvailable,
    c2paOnlineVerifyDefault: c2paHealth.onlineVerifyDefault,
    trustmarkAvailable: modelHealth.trustmarkAvailable,
    trustmarkChecksum: modelHealth.trustmarkChecksum,
    synthIdLocalDecoder: false,
    workerPool: jobWorkerPool.stats(),
    toolStatus,
    tools: {
      exiftool: toolStatus.exiftool.available ? (toolStatus.exiftool.version ?? 'available') : 'unavailable',
      ffmpeg: toolStatus.ffmpeg.available ? (toolStatus.ffmpeg.version ?? 'available') : 'unavailable',
      ffprobe: toolStatus.ffprobe.available ? (toolStatus.ffprobe.version ?? 'available') : 'unavailable',
      exifr: '7.x',
      musicMetadata: 'available',
      pdfLib: 'available',
      codeAnalyzer: '2.0',
      archiveStreamer: '2.0',
      c2paNode: c2paHealth.libraryVersion,
      onnxRuntime: modelHealth.modelFileExists ? (modelHealth.modelVersion ?? 'available') : 'unavailable',
    },
    timestamp: new Date().toISOString(),
  });
});

/* ---------------- Paste Code Virtual File Inspection ---------------- */

inspectRouter.post('/inspect/paste', inspectLimiter, (req: Request, res: Response) => {
  const parsed = pasteCodeSchema.safeParse(req.body);
  if (!parsed.success) {
    sendApiError(res, 400, 'INVALID_PAYLOAD', 'Invalid code paste payload. Code must be non-empty and under 2 MB.');
    return;
  }
  const result = runPasteCodeInspection(parsed.data);
  res.type('application/json').json(result);
});

/* ---------------- Chunked Resumable Upload Endpoints ---------------- */

inspectRouter.post('/upload/init', inspectLimiter, async (req: Request, res: Response) => {
  const parsed = initChunkSchema.safeParse(req.body);
  if (!parsed.success) {
    sendApiError(res, 400, 'INVALID_PAYLOAD', `Invalid upload init payload. Max size is ${config.maxUploadLabel}.`);
    return;
  }
  if (parsed.data.sizeBytes === 0) {
    sendApiError(res, 400, 'EMPTY_FILE', 'The file is empty (0 bytes) and cannot be inspected.');
    return;
  }
  if (parsed.data.sizeBytes > config.maxUploadBytes) {
    sendApiError(
      res,
      413,
      'FILE_TOO_LARGE',
      `File exceeds the ${config.maxUploadLabel} upload limit. Choose a smaller file.`
    );
    return;
  }
  try {
    const ownerKey = req.ip || 'anon';
    const ownerToken = generateOwnerToken();
    const ownerTokenHash = hashOwnerToken(ownerToken);
    const { meta, uploadedChunks } = await initUploadSession({ ...parsed.data, ownerKey, ownerTokenHash });
    attachOwnerToken(req, res, ownerToken);
    res.status(201).type('application/json').json({
      uploadId: meta.uploadId,
      chunkSizeBytes: meta.chunkSizeBytes,
      totalChunks: meta.totalChunks,
      uploadedChunks,
      expiresAt: meta.expiresAt,
    });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : 'Unable to initialize upload session.';
    if (msg === 'EMPTY_FILE') {
      sendApiError(res, 400, 'EMPTY_FILE', 'The file is empty (0 bytes) and cannot be inspected.');
      return;
    }
    if (msg.startsWith('FILE_TOO_LARGE:')) {
      const limitLabel = msg.slice('FILE_TOO_LARGE:'.length) || config.maxUploadLabel;
      sendApiError(res, 413, 'FILE_TOO_LARGE', `File exceeds the ${limitLabel} upload limit. Choose a smaller file.`);
      return;
    }
    sendApiError(res, 400, 'UPLOAD_INIT_FAILED', msg);
  }
});

inspectRouter.get('/upload/:id', async (req: Request, res: Response) => {
  const session = await getUploadSession(req.params.id);
  if (!session || !requestOwnsHash(req, session.meta.ownerTokenHash)) {
    sendApiError(res, 404, 'SESSION_NOT_FOUND', 'Upload session not found or expired.');
    return;
  }
  res.type('application/json').json({
    uploadId: session.meta.uploadId,
    fileName: session.meta.fileName,
    sizeBytes: session.meta.sizeBytes,
    chunkSizeBytes: session.meta.chunkSizeBytes,
    totalChunks: session.meta.totalChunks,
    uploadedChunks: session.uploadedChunks,
    expiresAt: session.meta.expiresAt,
  });
});

async function handleChunkUpload(req: Request, res: Response): Promise<void> {
  const session = await getUploadSession(req.params.id);
  if (!session || !requestOwnsHash(req, session.meta.ownerTokenHash)) {
    sendApiError(res, 404, 'SESSION_NOT_FOUND', 'Upload session not found or expired.');
    return;
  }

  const chunkIndex = Number.parseInt(req.params.n, 10);
  if (!Number.isInteger(chunkIndex) || chunkIndex < 0) {
    sendApiError(res, 400, 'INVALID_CHUNK_INDEX', 'Invalid chunk index.');
    return;
  }

  let chunkBuffer: Buffer = Buffer.alloc(0);
  if (Buffer.isBuffer(req.body)) {
    chunkBuffer = req.body;
  } else if (
    req.body &&
    typeof req.body === 'object' &&
    typeof (req.body as { dataBase64?: unknown }).dataBase64 === 'string'
  ) {
    const rawB64 = (req.body as { dataBase64: string }).dataBase64;
    if (rawB64.length > Math.ceil((config.chunkSizeBytes + 256 * 1024) * 1.4)) {
      sendApiError(res, 413, 'CHUNK_TOO_LARGE', 'Chunk exceeds configured chunk size limit.');
      return;
    }
    chunkBuffer = Buffer.from(rawB64, 'base64');
  }

  if (chunkBuffer.length === 0) {
    sendApiError(res, 400, 'EMPTY_CHUNK', 'Chunk body is empty.');
    return;
  }

  try {
    const expectedChunkSha256 = req.header('x-chunk-sha256') || undefined;
    const saved = await saveUploadChunk(req.params.id, chunkIndex, chunkBuffer, { expectedChunkSha256 });
    res.type('application/json').json(saved);
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : 'Failed to store chunk.';
    if (msg === 'SESSION_NOT_FOUND') {
      sendApiError(res, 404, 'SESSION_NOT_FOUND', 'Upload session not found or expired.');
      return;
    }
    if (msg === 'CHUNK_TOO_LARGE') {
      sendApiError(res, 413, 'CHUNK_TOO_LARGE', 'Chunk exceeds configured chunk size limit.');
      return;
    }
    if (msg === 'CHUNK_CHECKSUM_MISMATCH') {
      sendApiError(res, 400, 'CHUNK_CHECKSUM_MISMATCH', 'Chunk SHA-256 checksum mismatch. Retrying part.');
      return;
    }
    sendApiError(res, 400, 'CHUNK_UPLOAD_FAILED', msg);
  }
}

inspectRouter.put('/upload/:id/chunk/:n', chunkLimiter, handleChunkUpload);
inspectRouter.post('/upload/:id/chunk/:n', chunkLimiter, handleChunkUpload);

inspectRouter.post('/upload/:id/complete', inspectLimiter, async (req: Request, res: Response) => {
  const session = await getUploadSession(req.params.id);
  if (!session || !requestOwnsHash(req, session.meta.ownerTokenHash)) {
    sendApiError(res, 404, 'SESSION_NOT_FOUND', 'Upload session not found or expired.');
    return;
  }

  try {
    const assembled = await assembleUploadSession(req.params.id);
    if (assembled.actualSizeBytes === 0) {
      await safeDeleteFile(assembled.assembledPath);
      sendApiError(res, 400, 'EMPTY_FILE', 'The uploaded file is empty (0 bytes) and cannot be inspected.');
      return;
    }
    const ownerTokenHash = assembled.meta.ownerTokenHash ?? session.meta.ownerTokenHash ?? '';
    const c2paOnlineVerify = req.body?.c2paOnlineVerify === true || req.body?.c2paOnlineVerify === 'true' || req.body?.c2paOnlineVerify === '1';
    const job = kickOffAsyncJob({
      tempPath: assembled.assembledPath,
      originalName: assembled.meta.fileName,
      declaredMimeType: assembled.meta.mimeType,
      lastModifiedMs: assembled.meta.lastModified,
      allowGeneric: config.uploadPolicy !== 'strict',
      c2paOnlineVerify: c2paOnlineVerify ? true : undefined,
      ownerTokenHash,
    });
    res.status(202).type('application/json').json({
      jobId: job.jobId,
      status: job.status,
      stage: job.stage,
      sizeBytes: assembled.actualSizeBytes,
      sha256: assembled.sha256,
    });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : 'Failed to assemble upload.';
    if (msg === 'SESSION_NOT_FOUND') {
      sendApiError(res, 404, 'SESSION_NOT_FOUND', 'Upload session not found or expired.');
      return;
    }
    if (msg.startsWith('MISSING_CHUNKS:')) {
      sendApiError(res, 400, 'MISSING_CHUNKS', `Upload incomplete; missing chunk(s): ${msg.slice('MISSING_CHUNKS:'.length)}`);
      return;
    }
    if (msg.startsWith('SIZE_MISMATCH:') || msg === 'SHA256_MISMATCH') {
      sendApiError(res, 400, 'INTEGRITY_CHECK_FAILED', `Upload integrity check failed (${msg}). Please re-upload the file.`);
      return;
    }
    sendApiError(res, 500, 'ASSEMBLE_FAILED', msg);
  }
});

inspectRouter.delete('/upload/:id', async (req: Request, res: Response) => {
  const session = await getUploadSession(req.params.id);
  if (!session || !requestOwnsHash(req, session.meta.ownerTokenHash)) {
    sendApiError(res, 404, 'SESSION_NOT_FOUND', 'Upload session not found or expired.');
    return;
  }
  await deleteUploadSession(req.params.id);
  res.type('application/json').json({ ok: true });
});

/* ---------------- Single-Shot Inspect (Returns Async Job Immediately) ---------------- */

function handleSingleUpload(req: Request, res: Response, next: NextFunction): void {
  upload.single('file')(req, res, (err: unknown) => {
    if (!err) return next();
    if (err instanceof multer.MulterError) {
      if (err.code === 'LIMIT_FILE_SIZE') {
        sendApiError(
          res,
          413,
          'FILE_TOO_LARGE',
          `File exceeds the ${config.maxUploadLabel} upload limit. Choose a smaller file.`
        );
        return;
      }
      sendApiError(res, 400, 'UPLOAD_REJECTED', `Upload rejected: ${err.message}`);
      return;
    }
    sendApiError(res, 400, 'UPLOAD_FAILED', 'Unable to process uploaded file.');
  });
}

inspectRouter.post('/inspect', inspectLimiter, handleSingleUpload, async (req: Request, res: Response) => {
  const uploadedFile = req.file;
  if (!uploadedFile) {
    sendApiError(res, 400, 'MISSING_FILE', 'No file received. Please attach a file.');
    return;
  }

  if (uploadedFile.size === 0) {
    await safeDeleteFile(uploadedFile.path);
    sendApiError(res, 400, 'EMPTY_FILE', 'The uploaded file is empty (0 bytes) and cannot be inspected.');
    return;
  }

  const rawClientModified = Number(req.body?.lastModified);
  try {
    const ownerToken = generateOwnerToken();
    const ownerTokenHash = hashOwnerToken(ownerToken);
    const c2paOnlineVerify = req.body?.c2paOnlineVerify === 'true' || req.body?.c2paOnlineVerify === '1';
    const job = kickOffAsyncJob({
      tempPath: uploadedFile.path,
      originalName: uploadedFile.originalname,
      declaredMimeType: uploadedFile.mimetype || 'application/octet-stream',
      lastModifiedMs: Number.isFinite(rawClientModified) && rawClientModified > 0 ? rawClientModified : null,
      allowGeneric: config.uploadPolicy === 'strict' ? false : req.body?.allowGeneric !== 'false',
      c2paOnlineVerify: c2paOnlineVerify ? true : undefined,
      ownerTokenHash,
    });

    attachOwnerToken(req, res, ownerToken);
    res.status(202).type('application/json').json({
      jobId: job.jobId,
      status: job.status,
      stage: job.stage,
      percent: job.percent,
      fileName: job.fileName,
    });
  } catch (err: unknown) {
    await safeDeleteFile(uploadedFile.path);
    console.error('[MetaScope inspect enqueue error]', err instanceof Error ? err.message : err);
    sendApiError(res, 500, 'ENQUEUE_FAILED', 'Unable to enqueue inspection job.');
  }
});

inspectRouter.get('/inspect', (_req: Request, res: Response) => {
  sendApiError(res, 405, 'METHOD_NOT_ALLOWED', 'Method not allowed. Use POST /api/inspect with multipart form-data or chunked upload.');
});

/* ---------------- Async Job Status Polling & SSE ---------------- */

inspectRouter.get('/jobs/:id', async (req: Request, res: Response) => {
  const job = await getJobAsync(req.params.id);
  if (!job || !requestOwnsHash(req, job.ownerTokenHash)) {
    sendApiError(res, 404, 'JOB_NOT_FOUND', 'Inspection job not found or expired.');
    return;
  }
  res.type('application/json').json({ ...sanitizeJobForClient(job), requestId: res.locals.requestId });
});

inspectRouter.post('/jobs/:id/cancel', async (req: Request, res: Response) => {
  const job = await getJobAsync(req.params.id);
  if (!job || !requestOwnsHash(req, job.ownerTokenHash)) {
    sendApiError(res, 404, 'JOB_NOT_FOUND', 'Inspection job not found or expired.');
    return;
  }
  const cancelledPool = jobWorkerPool.cancel(req.params.id);
  const cancelledStore = cancelJob(req.params.id);
  res.type('application/json').json({ ok: cancelledPool || cancelledStore, jobId: req.params.id });
});

inspectRouter.get('/jobs/:id/events', async (req: Request, res: Response) => {
  const job = await getJobAsync(req.params.id);
  if (!job || !requestOwnsHash(req, job.ownerTokenHash)) {
    sendApiError(res, 404, 'JOB_NOT_FOUND', 'Inspection job not found or expired.');
    return;
  }

  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders?.();

  const send = (payload: unknown) => {
    res.write(`data: ${JSON.stringify(payload)}\n\n`);
  };

  send(sanitizeJobForClient(job));
  if (job.status === 'done' || job.status === 'error' || job.status === 'cancelled') {
    res.end();
    return;
  }

  let closed = false;
  const unsub = subscribeToJob(job.jobId, (updated) => {
    if (closed) return;
    send(updated);
    if (updated.status === 'done' || updated.status === 'error' || updated.status === 'cancelled') {
      closed = true;
      unsub();
      res.end();
    }
  });

  req.on('close', () => {
    closed = true;
    unsub();
  });
});

/* ---------------- Metadata Strip & PDF Report ---------------- */

inspectRouter.post('/strip', stripLimiter, handleSingleUpload, async (req: Request, res: Response) => {
  const uploadedFile = req.file;
  if (!uploadedFile) {
    sendApiError(res, 400, 'MISSING_FILE', 'No file received for metadata stripping.');
    return;
  }
  if (uploadedFile.size === 0) {
    await safeDeleteFile(uploadedFile.path);
    sendApiError(res, 400, 'EMPTY_FILE', 'The uploaded file is empty (0 bytes) and cannot be processed.');
    return;
  }

  const mode = req.body?.mode === 'gps' ? 'gps' : 'all';
  const tempPath = uploadedFile.path;
  const tempId = path.basename(tempPath, '.tmp');
  const outPath = assertInsideUploadDir(path.join(path.dirname(tempPath), `${tempId}-clean.bin`));

  try {
    const exiftoolVersion = await getExifToolVersion();
    if (!exiftoolVersion) {
      sendApiError(
        res,
        503,
        'TOOL_UNAVAILABLE',
        'Metadata stripping is unavailable because ExifTool is not installed or could not be started on this server.'
      );
      return;
    }

    const detected = await detectFileTypeFromPath(tempPath, { allowGeneric: false });
    if (!detected || (detected.category !== 'image' && detected.category !== 'video')) {
      sendApiError(
        res,
        415,
        'UNSUPPORTED_TYPE',
        'Metadata stripping supports images (JPG, PNG, WEBP, TIFF, HEIC, AVIF, GIF) and videos (MP4, MOV).'
      );
      return;
    }

    const originalStat = await fs.stat(tempPath);
    const stripRes = await stripMetadataWithExifTool(tempPath, outPath, mode);
    const base = sanitizeDownloadBase(uploadedFile.originalname);
    const suffix = mode === 'gps' ? 'no-gps' : 'clean';
    const filename = `${base}-${suffix}.${detected.extension}`;

    const payload: StripMetadataResult = {
      filename,
      mode,
      originalSizeBytes: originalStat.size,
      strippedSizeBytes: stripRes.outputBuffer.length,
      originalFieldCount: stripRes.originalTags.length,
      remainingFieldCount: stripRes.remainingTags.length,
      removedTags: stripRes.removedTags,
      remainingTags: stripRes.remainingTags,
      mimeType: detected.mimeType,
      fileBase64: stripRes.outputBuffer.toString('base64'),
    };

    res.type('application/json').json(payload);
  } catch (err: unknown) {
    const code = (err as NodeJS.ErrnoException)?.code;
    if (code === 'ENOENT') {
      sendApiError(
        res,
        503,
        'TOOL_UNAVAILABLE',
        'Metadata stripping is unavailable because ExifTool is missing on this server.'
      );
      return;
    }
    console.error('[MetaScope strip error]', err instanceof Error ? err.message : err);
    sendApiError(res, 500, 'STRIP_FAILED', 'Could not strip metadata from this file format.');
  } finally {
    await safeDeleteFile(tempPath);
    await safeDeleteFile(outPath);
  }
});

inspectRouter.post('/report/pdf', reportLimiter, async (req: Request, res: Response) => {
  const parsed = pdfRequestSchema.safeParse(req.body);
  if (!parsed.success) {
    sendApiError(res, 400, 'INVALID_PAYLOAD', 'Invalid report payload. Please re-inspect the file and try downloading again.');
    return;
  }

  try {
    const pdfBuffer = await generatePdfReport({
      report: parsed.data.report as unknown as InspectionResult,
      hideSensitive: parsed.data.hideSensitive,
      includeThumbnail: parsed.data.includeThumbnail,
      includeMap: parsed.data.includeMap,
      valueMode: parsed.data.valueMode,
    });

    const base = sanitizeDownloadBase(parsed.data.report.file.name);
    const suffix = parsed.data.hideSensitive ? '-redacted' : '';
    const filename = `metascope-${base}${suffix}.pdf`;

    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.setHeader('Content-Length', String(pdfBuffer.length));
    res.setHeader('Cache-Control', 'no-store');
    res.send(pdfBuffer);
  } catch (err: unknown) {
    console.error('[MetaScope PDF error]', err instanceof Error ? err.message : err);
    sendApiError(res, 500, 'PDF_GENERATION_FAILED', 'Failed to generate the PDF report. Please try again.');
  }
});
