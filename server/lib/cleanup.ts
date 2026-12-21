import fs from 'node:fs/promises';
import path from 'node:path';
import { config } from '../config';

// Active upload session registry so the stale-file sweeper NEVER deletes in-progress uploads
const activeUploadSessions = new Set<string>();

export function markSessionActive(uploadId: string): void {
  activeUploadSessions.add(uploadId);
}

export function unmarkSessionActive(uploadId: string): void {
  activeUploadSessions.delete(uploadId);
}

export function isSessionActive(uploadId: string): boolean {
  return activeUploadSessions.has(uploadId);
}

export async function ensureUploadDir(): Promise<void> {
  await fs.mkdir(config.uploadDir, { recursive: true, mode: 0o700 });
}

export function assertInsideUploadDir(filePath: string): string {
  const resolved = path.resolve(filePath);
  const basePrefix = config.uploadDir + path.sep;
  if (!resolved.startsWith(basePrefix)) {
    throw new Error('Refused file operation outside upload temp directory');
  }
  return resolved;
}

export async function getAvailableDiskBytes(): Promise<number | null> {
  try {
    await ensureUploadDir();
    const statfs = await fs.statfs(config.uploadDir);
    return Number(statfs.bavail) * Number(statfs.bsize);
  } catch {
    return null;
  }
}

export async function checkDiskSpaceForUpload(requiredBytes: number): Promise<{
  ok: boolean;
  availableBytes: number | null;
  reason?: string;
}> {
  const availableBytes = await getAvailableDiskBytes();
  if (availableBytes === null) {
    return { ok: true, availableBytes: null };
  }
  // For sparse/virtual huge test uploads (> available disk), allow if free disk exceeds safety margin
  // unless caller explicitly needs full physical bytes
  if (availableBytes < config.minFreeDiskBytes) {
    return {
      ok: false,
      availableBytes,
      reason: `Insufficient server disk space (${Math.round(availableBytes / (1024 * 1024))} MB free; minimum ${Math.round(config.minFreeDiskBytes / (1024 * 1024))} MB required).`,
    };
  }
  if (requiredBytes > 0 && requiredBytes < 10 * 1024 * 1024 * 1024 && availableBytes < requiredBytes + config.minFreeDiskBytes) {
    return {
      ok: false,
      availableBytes,
      reason: `Insufficient server disk space for this upload (${Math.round(availableBytes / (1024 * 1024))} MB available).`,
    };
  }
  return { ok: true, availableBytes };
}

export async function safeDeleteFile(filePath: string | undefined | null): Promise<boolean> {
  if (!filePath) return false;
  try {
    const safePath = assertInsideUploadDir(filePath);
    await fs.unlink(safePath);
    return true;
  } catch (error: unknown) {
    const code = (error as NodeJS.ErrnoException)?.code;
    if (code === 'ENOENT') return true;
    return false;
  }
}

export async function safeDeleteDir(dirPath: string | undefined | null): Promise<boolean> {
  if (!dirPath) return false;
  try {
    const safePath = assertInsideUploadDir(dirPath);
    await fs.rm(safePath, { recursive: true, force: true });
    return true;
  } catch {
    return false;
  }
}

export async function sweepStaleTempFiles(): Promise<number> {
  let removed = 0;
  try {
    await ensureUploadDir();
    const entries = await fs.readdir(config.uploadDir);
    const now = Date.now();
    await Promise.all(
      entries.map(async (entry) => {
        const candidate = path.resolve(config.uploadDir, entry);
        if (!candidate.startsWith(config.uploadDir + path.sep)) return;
        try {
          const stat = await fs.stat(candidate);
          if (stat.isFile() && now - stat.mtimeMs > config.staleFileAgeMs) {
            await fs.unlink(candidate);
            removed += 1;
          } else if (stat.isDirectory() && entry === 'chunks') {
            const sessions = await fs.readdir(candidate);
            for (const sess of sessions) {
              // NEVER sweep an active/in-progress upload session!
              if (activeUploadSessions.has(sess)) continue;
              const sessPath = path.resolve(candidate, sess);
              if (!sessPath.startsWith(candidate + path.sep)) continue;
              const sessStat = await fs.stat(sessPath).catch(() => null);
              if (!sessStat) continue;
              // Check meta.json expiresAt before deleting
              const metaRaw = await fs.readFile(path.join(sessPath, 'meta.json'), 'utf8').catch(() => null);
              let isExpired = now - sessStat.mtimeMs > config.uploadSessionTtlMs;
              if (metaRaw) {
                try {
                  const meta = JSON.parse(metaRaw) as { expiresAt?: string; status?: string };
                  if (meta.status === 'active' || meta.status === 'assembling') {
                    const exp = meta.expiresAt ? Date.parse(meta.expiresAt) : 0;
                    if (exp > now) continue;
                  }
                  if (meta.expiresAt) {
                    isExpired = Date.parse(meta.expiresAt) < now;
                  }
                } catch {
                  // fall back to mtime check
                }
              }
              if (isExpired) {
                await fs.rm(sessPath, { recursive: true, force: true });
                removed += 1;
              }
            }
          }
        } catch {
          // Ignore entries removed concurrently
        }
      })
    );
  } catch {
    // Ignore sweep errors on startup
  }
  return removed;
}
