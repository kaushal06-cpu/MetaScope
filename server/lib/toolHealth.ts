import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { getExifToolVersion } from './exiftoolService';

const execFileAsync = promisify(execFile);

export interface ToolProbeResult {
  available: boolean;
  version: string | null;
}

export interface SystemToolsHealth {
  exiftool: ToolProbeResult;
  ffmpeg: ToolProbeResult;
  ffprobe: ToolProbeResult;
}

const CACHE_TTL_MS = 60_000;
let cachedBinaryHealth: {
  checkedAt: number;
  ffmpeg: ToolProbeResult;
  ffprobe: ToolProbeResult;
} | null = null;

async function probeBinaryVersion(binary: 'ffmpeg' | 'ffprobe'): Promise<ToolProbeResult> {
  try {
    const { stdout, stderr } = await execFileAsync(binary, ['-version'], {
      timeout: 5000,
      maxBuffer: 256 * 1024,
    });
    const firstLine = (stdout || stderr || '').split(/\r?\n/)[0]?.trim() ?? '';
    const match = firstLine.match(new RegExp(`${binary}\\s+version\\s+([^\\s]+)`, 'i'));
    const version = match?.[1] ?? (firstLine ? firstLine.slice(0, 64) : 'available');
    return { available: true, version };
  } catch {
    return { available: false, version: null };
  }
}

export async function probeSystemTools(forceRefresh = false): Promise<SystemToolsHealth> {
  const now = Date.now();
  if (!forceRefresh && cachedBinaryHealth && now - cachedBinaryHealth.checkedAt < CACHE_TTL_MS) {
    const exiftoolVersion = await getExifToolVersion();
    return {
      exiftool: { available: Boolean(exiftoolVersion), version: exiftoolVersion },
      ffmpeg: cachedBinaryHealth.ffmpeg,
      ffprobe: cachedBinaryHealth.ffprobe,
    };
  }

  const [exiftoolVersion, ffmpeg, ffprobe] = await Promise.all([
    getExifToolVersion(),
    probeBinaryVersion('ffmpeg'),
    probeBinaryVersion('ffprobe'),
  ]);

  cachedBinaryHealth = {
    checkedAt: now,
    ffmpeg,
    ffprobe,
  };

  return {
    exiftool: { available: Boolean(exiftoolVersion), version: exiftoolVersion },
    ffmpeg,
    ffprobe,
  };
}
