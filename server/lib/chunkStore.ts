import crypto from 'node:crypto';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { config } from '../config';
import {
  assertInsideUploadDir,
  checkDiskSpaceForUpload,
  ensureUploadDir,
  markSessionActive,
  safeDeleteDir,
  safeDeleteFile,
  unmarkSessionActive,
} from './cleanup';
import { getSharedRedisClient } from './jobStore';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SHA256_REGEX = /^[0-9a-f]{64}$/i;
const REDIS_QUOTA_PREFIX = 'metascope:quota:';

// In-memory fallback quota map (used when REDIS_URL is not configured or unavailable)
const userReservedBytes = new Map<string, number>();

export interface UploadSessionMeta {
  uploadId: string;
  fileName: string;
  sizeBytes: number;
  mimeType: string;
  expectedSha256: string | null;
  lastModified: number | null;
  chunkSizeBytes: number;
  totalChunks: number;
  ownerKey: string;
  ownerTokenHash: string | null;
  status: 'active' | 'assembling' | 'completed' | 'cancelled';
  createdAt: string;
  expiresAt: string;
  chunkChecksums?: Record<number, string>;
}

function getChunksRoot(): string {
  return assertInsideUploadDir(path.join(config.uploadDir, 'chunks'));
}

function getSessionDir(uploadId: string): string {
  if (!UUID_REGEX.test(uploadId)) {
    throw new Error('Invalid upload session ID.');
  }
  return assertInsideUploadDir(path.join(getChunksRoot(), uploadId));
}

function getMetaPath(uploadId: string): string {
  return path.join(getSessionDir(uploadId), 'meta.json');
}

function getChunkPath(uploadId: string, chunkIndex: number): string {
  if (!Number.isInteger(chunkIndex) || chunkIndex < 0) {
    throw new Error('Invalid chunk index.');
  }
  return path.join(getSessionDir(uploadId), `chunk-${chunkIndex}.part`);
}

function getQuotaTtlSec(): number {
  return Math.max(3600, Math.ceil(config.uploadSessionTtlMs / 1000));
}

async function reserveQuota(ownerKey: string, bytes: number): Promise<boolean> {
  const redis = getSharedRedisClient();
  if (redis) {
    try {
      const key = `${REDIS_QUOTA_PREFIX}${ownerKey}`;
      const script = `
        local current = tonumber(redis.call("GET", KEYS[1]) or "0")
        local add = tonumber(ARGV[1])
        local limit = tonumber(ARGV[2])
        if current + add > limit then
          return 0
        end
        local updated = redis.call("INCRBY", KEYS[1], add)
        redis.call("EXPIRE", KEYS[1], ARGV[3])
        return updated
      `;
      const res = await redis.eval(
        script,
        1,
        key,
        String(Math.round(bytes)),
        String(Math.round(config.perUserQuotaBytes)),
        String(getQuotaTtlSec())
      );
      return Number(res) > 0;
    } catch {
      // Fallback to in-memory counter on transient Redis error
    }
  }

  const currentUsed = userReservedBytes.get(ownerKey) ?? 0;
  if (currentUsed + bytes > config.perUserQuotaBytes) {
    return false;
  }
  userReservedBytes.set(ownerKey, currentUsed + bytes);
  return true;
}

async function releaseQuota(ownerKey: string, bytes: number): Promise<void> {
  const redis = getSharedRedisClient();
  if (redis) {
    try {
      const key = `${REDIS_QUOTA_PREFIX}${ownerKey}`;
      const script = `
        local current = tonumber(redis.call("GET", KEYS[1]) or "0")
        local sub = tonumber(ARGV[1])
        local next = current - sub
        if next <= 0 then
          redis.call("DEL", KEYS[1])
          return 0
        end
        redis.call("SET", KEYS[1], next, "EX", ARGV[2])
        return next
      `;
      await redis.eval(script, 1, key, String(Math.round(bytes)), String(getQuotaTtlSec()));
      return;
    } catch {
      // Fallback to in-memory release on transient Redis error
    }
  }

  const current = userReservedBytes.get(ownerKey) ?? 0;
  const next = Math.max(0, current - bytes);
  if (next === 0) userReservedBytes.delete(ownerKey);
  else userReservedBytes.set(ownerKey, next);
}

export async function initUploadSession(input: {
  fileName: string;
  sizeBytes: number;
  mimeType?: string;
  expectedSha256?: string;
  lastModified?: number;
  preferredChunkSizeBytes?: number;
  ownerKey?: string;
  ownerTokenHash?: string | null;
}): Promise<{ meta: UploadSessionMeta; uploadedChunks: number[] }> {
  await ensureUploadDir();
  if (!Number.isFinite(input.sizeBytes) || input.sizeBytes <= 0) {
    throw new Error('EMPTY_FILE');
  }
  if (input.sizeBytes > config.maxUploadBytes) {
    throw new Error(`FILE_TOO_LARGE:${config.maxUploadLabel}`);
  }

  const ownerKey = (input.ownerKey || 'anon').slice(0, 80);
  const roundedSize = Math.round(input.sizeBytes);
  const reserved = await reserveQuota(ownerKey, roundedSize);
  if (!reserved) {
    throw new Error('Upload quota exceeded for this client session. Wait for pending uploads to finish or cancel them.');
  }

  const disk = await checkDiskSpaceForUpload(roundedSize);
  if (!disk.ok) {
    await releaseQuota(ownerKey, roundedSize);
    throw new Error(disk.reason ?? 'Insufficient disk space for upload.');
  }

  const expectedSha256 =
    input.expectedSha256 && SHA256_REGEX.test(input.expectedSha256)
      ? input.expectedSha256.toLowerCase()
      : null;

  const uploadId = crypto.randomUUID();
  const sessionDir = getSessionDir(uploadId);
  try {
    await fs.mkdir(sessionDir, { recursive: true, mode: 0o700 });

    // Allow caller to negotiate chunk size up to configured server max (supports 5 MB proxy-safe up to 256 MB parts)
    const chunkSizeBytes =
      input.preferredChunkSizeBytes &&
      Number.isFinite(input.preferredChunkSizeBytes) &&
      input.preferredChunkSizeBytes >= 256 * 1024
        ? Math.min(256 * 1024 * 1024, Math.floor(input.preferredChunkSizeBytes))
        : config.chunkSizeBytes;

    const totalChunks = Math.ceil(roundedSize / chunkSizeBytes);
    const now = Date.now();

    const meta: UploadSessionMeta = {
      uploadId,
      fileName: input.fileName.slice(0, 220),
      sizeBytes: roundedSize,
      mimeType: (input.mimeType || 'application/octet-stream').slice(0, 120),
      expectedSha256,
      lastModified:
        typeof input.lastModified === 'number' && Number.isFinite(input.lastModified) && input.lastModified > 0
          ? input.lastModified
          : null,
      chunkSizeBytes,
      totalChunks,
      ownerKey,
      ownerTokenHash: input.ownerTokenHash ?? null,
      status: 'active',
      createdAt: new Date(now).toISOString(),
      expiresAt: new Date(now + config.uploadSessionTtlMs).toISOString(),
    };

    await fs.writeFile(getMetaPath(uploadId), JSON.stringify(meta), { encoding: 'utf8', mode: 0o600 });
    markSessionActive(uploadId);
    return { meta, uploadedChunks: [] };
  } catch (err) {
    await releaseQuota(ownerKey, roundedSize);
    await safeDeleteDir(sessionDir).catch(() => {});
    throw err;
  }
}

export async function getUploadSession(
  uploadId: string
): Promise<{ meta: UploadSessionMeta; uploadedChunks: number[] } | null> {
  if (!UUID_REGEX.test(uploadId)) return null;
  const sessionDir = getSessionDir(uploadId);
  try {
    const raw = await fs.readFile(getMetaPath(uploadId), 'utf8');
    const meta = JSON.parse(raw) as UploadSessionMeta;
    const files = await fs.readdir(sessionDir);
    const uploadedChunks: number[] = [];
    for (const f of files) {
      const m = /^chunk-(\d+)\.part$/.exec(f);
      if (m) uploadedChunks.push(Number.parseInt(m[1], 10));
    }
    uploadedChunks.sort((a, b) => a - b);
    return { meta, uploadedChunks };
  } catch {
    return null;
  }
}

export async function saveUploadChunk(
  uploadId: string,
  chunkIndex: number,
  chunkBuffer: Buffer,
  options?: { expectedChunkSha256?: string }
): Promise<{ chunkIndex: number; receivedBytes: number; chunkSha256: string; uploadedChunks: number[] }> {
  const session = await getUploadSession(uploadId);
  if (!session) {
    throw new Error('SESSION_NOT_FOUND');
  }
  const { meta } = session;
  if (!Number.isInteger(chunkIndex) || chunkIndex < 0 || chunkIndex >= meta.totalChunks) {
    throw new Error(`INVALID_CHUNK_INDEX:${meta.totalChunks}`);
  }
  if (chunkBuffer.length === 0) {
    throw new Error('EMPTY_CHUNK');
  }
  const maxAllowed = meta.chunkSizeBytes + 256 * 1024;
  if (chunkBuffer.length > maxAllowed) {
    throw new Error('CHUNK_TOO_LARGE');
  }

  const chunkSha256 = crypto.createHash('sha256').update(chunkBuffer).digest('hex');
  if (
    options?.expectedChunkSha256 &&
    SHA256_REGEX.test(options.expectedChunkSha256) &&
    options.expectedChunkSha256.toLowerCase() !== chunkSha256
  ) {
    throw new Error('CHUNK_CHECKSUM_MISMATCH');
  }

  markSessionActive(uploadId);
  const target = getChunkPath(uploadId, chunkIndex);
  const tmpTarget = `${target}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  await fs.writeFile(tmpTarget, chunkBuffer, { mode: 0o600 });
  await fs.rename(tmpTarget, target);

  // Touch session dir mtime & refresh expiration
  const now = new Date();
  await fs.utimes(getSessionDir(uploadId), now, now).catch(() => {});

  const updated = await getUploadSession(uploadId);
  return {
    chunkIndex,
    receivedBytes: chunkBuffer.length,
    chunkSha256,
    uploadedChunks: updated?.uploadedChunks ?? [chunkIndex],
  };
}

export interface AssembledUpload {
  assembledPath: string;
  tempId: string;
  meta: UploadSessionMeta;
  sha256: string;
  actualSizeBytes: number;
}

export async function assembleUploadSession(uploadId: string): Promise<AssembledUpload> {
  const session = await getUploadSession(uploadId);
  if (!session) {
    throw new Error('SESSION_NOT_FOUND');
  }
  const { meta, uploadedChunks } = session;

  // Verify every chunk 0..totalChunks-1 exists
  const present = new Set(uploadedChunks);
  const missing: number[] = [];
  for (let i = 0; i < meta.totalChunks; i += 1) {
    if (!present.has(i)) missing.push(i);
  }
  if (missing.length > 0) {
    throw new Error(`MISSING_CHUNKS:${missing.slice(0, 10).join(',')}`);
  }

  markSessionActive(uploadId);
  meta.status = 'assembling';
  await fs.writeFile(getMetaPath(uploadId), JSON.stringify(meta), { encoding: 'utf8', mode: 0o600 }).catch(() => {});

  const tempId = crypto.randomUUID();
  const assembledPath = assertInsideUploadDir(path.join(config.uploadDir, `${tempId}.tmp`));
  const hash = crypto.createHash('sha256');
  let actualSizeBytes = 0;

  try {
    const outStream = fsSync.createWriteStream(assembledPath, { mode: 0o600 });
    for (let i = 0; i < meta.totalChunks; i += 1) {
      const chunkPath = getChunkPath(uploadId, i);
      const readStream = fsSync.createReadStream(chunkPath, { highWaterMark: 1024 * 1024 });
      for await (const raw of readStream) {
        const b = Buffer.isBuffer(raw) ? raw : Buffer.from(raw);
        actualSizeBytes += b.length;
        hash.update(b);
        if (!outStream.write(b)) {
          await new Promise<void>((resolve, reject) => {
            const onDrain = () => {
              outStream.off('error', onError);
              resolve();
            };
            const onError = (err: Error) => {
              outStream.off('drain', onDrain);
              reject(err);
            };
            outStream.once('drain', onDrain);
            outStream.once('error', onError);
          });
        }
      }
      // Remove consumed chunk immediately to halve peak disk usage on huge uploads
      await fs.unlink(chunkPath).catch(() => {});
    }
    await new Promise<void>((resolve, reject) => {
      outStream.once('error', reject);
      outStream.end(() => resolve());
    });

    if (actualSizeBytes !== meta.sizeBytes) {
      await safeDeleteFile(assembledPath);
      throw new Error(`SIZE_MISMATCH:expected=${meta.sizeBytes},actual=${actualSizeBytes}`);
    }

    const sha256 = hash.digest('hex');
    if (meta.expectedSha256 && sha256.toLowerCase() !== meta.expectedSha256.toLowerCase()) {
      await safeDeleteFile(assembledPath);
      throw new Error('SHA256_MISMATCH');
    }

    return { assembledPath, tempId, meta, sha256, actualSizeBytes };
  } catch (err) {
    await safeDeleteFile(assembledPath);
    throw err;
  } finally {
    unmarkSessionActive(uploadId);
    await releaseQuota(meta.ownerKey, meta.sizeBytes);
    await safeDeleteDir(getSessionDir(uploadId));
  }
}

export async function deleteUploadSession(uploadId: string): Promise<boolean> {
  if (!UUID_REGEX.test(uploadId)) return false;
  const session = await getUploadSession(uploadId);
  unmarkSessionActive(uploadId);
  if (session) {
    await releaseQuota(session.meta.ownerKey, session.meta.sizeBytes);
  }
  return safeDeleteDir(getSessionDir(uploadId));
}
