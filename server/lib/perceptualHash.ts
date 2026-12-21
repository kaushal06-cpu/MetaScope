import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { assertInsideUploadDir } from './cleanup';

const execFileAsync = promisify(execFile);

export interface PerceptualHashes {
  dHash: string | null;
  aHash: string | null;
  pHash: string | null;
}

function bitsToHex(bits: string): string {
  let hex = '';
  for (let i = 0; i < 64; i += 4) {
    hex += Number.parseInt(bits.slice(i, i + 4), 2).toString(16);
  }
  return hex;
}

async function extractGrayFrame(safeInput: string, width: number, height: number): Promise<Buffer | null> {
  try {
    const { stdout } = await execFileAsync(
      'ffmpeg',
      [
        '-v',
        'error',
        '-protocol_whitelist',
        'file',
        '-i',
        safeInput,
        '-frames:v',
        '1',
        '-vf',
        `scale=${width}:${height},format=gray`,
        '-f',
        'rawvideo',
        'pipe:1',
      ],
      {
        encoding: 'buffer',
        timeout: 8000,
        maxBuffer: 32 * 1024,
      }
    );
    if (!Buffer.isBuffer(stdout) || stdout.length < width * height) return null;
    return stdout;
  } catch {
    return null;
  }
}

function computeDHashFromFrame(frame: Buffer): string {
  let bits = '';
  for (let row = 0; row < 8; row += 1) {
    for (let col = 0; col < 8; col += 1) {
      bits += frame[row * 9 + col] > frame[row * 9 + col + 1] ? '1' : '0';
    }
  }
  return bitsToHex(bits);
}

function computeAHashFromFrame(frame: Buffer): string {
  let sum = 0;
  for (let i = 0; i < 64; i += 1) sum += frame[i];
  const mean = sum / 64;
  let bits = '';
  for (let i = 0; i < 64; i += 1) {
    bits += frame[i] >= mean ? '1' : '0';
  }
  return bitsToHex(bits);
}

// Precompute 8x32 cosine basis for 2D DCT-II low-frequency block
const DCT_COS: number[][] = Array.from({ length: 8 }, (_, u) =>
  Array.from({ length: 32 }, (_, x) => Math.cos(((2 * x + 1) * u * Math.PI) / 64))
);

function computePHashFrom32x32(frame: Buffer): string {
  // Separable 2D DCT-II: only compute top-left 8x8 coefficients
  const rowDct = Array.from({ length: 32 }, () => new Float64Array(8));
  for (let y = 0; y < 32; y += 1) {
    const rowOff = y * 32;
    for (let u = 0; u < 8; u += 1) {
      let acc = 0;
      const cosU = DCT_COS[u];
      for (let x = 0; x < 32; x += 1) {
        acc += frame[rowOff + x] * cosU[x];
      }
      rowDct[y][u] = acc;
    }
  }

  const coeffs: number[] = [];
  for (let v = 0; v < 8; v += 1) {
    const cosV = DCT_COS[v];
    for (let u = 0; u < 8; u += 1) {
      let acc = 0;
      for (let y = 0; y < 32; y += 1) {
        acc += rowDct[y][u] * cosV[y];
      }
      coeffs.push(acc);
    }
  }

  // Median of the 63 AC coefficients (excluding DC at index 0)
  const acSorted = coeffs.slice(1).sort((a, b) => a - b);
  const median = acSorted[Math.floor(acSorted.length / 2)];
  let bits = '';
  for (let i = 0; i < 64; i += 1) {
    bits += coeffs[i] > median ? '1' : '0';
  }
  return bitsToHex(bits);
}

/**
 * Computes 64-bit dHash, aHash, and pHash (DCT) returned as 16-char hex strings.
 * Uses ffmpeg with `-protocol_whitelist file` to extract raw grayscale frames safely.
 */
export async function computePerceptualHashes(filePath: string): Promise<PerceptualHashes> {
  try {
    const safeInput = assertInsideUploadDir(filePath);
    const [f9x8, f8x8, f32x32] = await Promise.all([
      extractGrayFrame(safeInput, 9, 8),
      extractGrayFrame(safeInput, 8, 8),
      extractGrayFrame(safeInput, 32, 32),
    ]);
    return {
      dHash: f9x8 ? computeDHashFromFrame(f9x8) : null,
      aHash: f8x8 ? computeAHashFromFrame(f8x8) : null,
      pHash: f32x32 ? computePHashFrom32x32(f32x32) : null,
    };
  } catch {
    return { dHash: null, aHash: null, pHash: null };
  }
}

export async function computePerceptualHash(filePath: string): Promise<string | null> {
  const { dHash } = await computePerceptualHashes(filePath);
  return dHash;
}
