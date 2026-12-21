import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import type { MediaCategory } from '../../src/types/metadata';
import { assertInsideUploadDir, safeDeleteFile } from './cleanup';

const execFileAsync = promisify(execFile);

/**
 * Generates a small JPEG thumbnail (max 640px wide) as a base64 data URL using ffmpeg.
 * Always restricts protocols via `-protocol_whitelist file` and uses argument arrays (no shell).
 */
export async function generateThumbnailDataUrl(
  inputPath: string,
  category: MediaCategory,
  tempId: string
): Promise<string | null> {
  if (category !== 'image' && category !== 'video') {
    return null;
  }

  const safeInput = assertInsideUploadDir(inputPath);
  const outputPath = assertInsideUploadDir(
    path.join(path.dirname(safeInput), `${tempId}-thumb.jpg`)
  );

  const baseArgs = ['-y', '-v', 'error', '-protocol_whitelist', 'file'];
  const args =
    category === 'video'
      ? [...baseArgs, '-ss', '0.5', '-i', safeInput, '-frames:v', '1', '-vf', 'scale=640:-2', '-q:v', '4', outputPath]
      : [...baseArgs, '-i', safeInput, '-frames:v', '1', '-vf', 'scale=640:-2', '-q:v', '4', outputPath];

  try {
    await execFileAsync('ffmpeg', args, { timeout: 12000, maxBuffer: 2 * 1024 * 1024 });
    const thumbBuf = await fs.readFile(outputPath);
    if (thumbBuf.length > 0 && thumbBuf.length < 1_500_000) {
      return `data:image/jpeg;base64,${thumbBuf.toString('base64')}`;
    }
  } catch {
    if (category === 'video') {
      try {
        await execFileAsync(
          'ffmpeg',
          [...baseArgs, '-i', safeInput, '-frames:v', '1', '-vf', 'scale=640:-2', '-q:v', '4', outputPath],
          { timeout: 10000, maxBuffer: 2 * 1024 * 1024 }
        );
        const thumbBuf = await fs.readFile(outputPath);
        if (thumbBuf.length > 0 && thumbBuf.length < 1_500_000) {
          return `data:image/jpeg;base64,${thumbBuf.toString('base64')}`;
        }
      } catch {
        return null;
      }
    }
    return null;
  } finally {
    await safeDeleteFile(outputPath);
  }

  return null;
}
