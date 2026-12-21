import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import type { PixelAnalysisIndicators, PixelAnalysisReport } from '../../src/types/metadata';
import { config } from '../config';
import { readFileRange } from './streamingReader';

const SUPPORTED_PIXEL_MIMES = new Set([
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/avif',
  'image/heic',
  'image/heif',
  'image/tiff',
  'image/bmp',
  'image/gif',
]);

const FULL_RES_MAX_DIM = 1600;
const FULL_RES_MAX_PIXELS = 2_560_000;
const TILE_SIZE = 512;

export const PIXEL_LABELS = {
  clean: 'No editing indicators',
  splice: 'Possible local editing/splice',
  recompression: 'Possible recompression',
  insufficient: 'Not enough signal',
} as const;

const BASELINE_LIMITS = [
  'Editing/compression indicators only — NOT an AI-image detector.',
  'False-positive rates are unknown; no benchmarked accuracy or error rate is claimed.',
  'Screenshots, messaging apps, social-media re-encoding, and heavy JPEG compression frequently trigger elevated indicators.',
  'Always inspect independently from metadata provenance; agreement does not prove authenticity.',
];

export interface PixelDetector {
  analyze(buffer: Buffer, mime: string): Promise<PixelAnalysisReport>;
}

interface JpegQuantCheck {
  quantTableCount: number;
  doubleJpegSuspected: boolean | null;
}

/**
 * Pure-TS inspection of JPEG DQT (0xFFDB) markers.
 * Flags unusually high table counts or strongly periodic/even quantization steps
 * often seen after double JPEG compression (editing/re-saving indicator only).
 */
export function inspectJpegQuantTables(buffer: Buffer): JpegQuantCheck {
  if (buffer.length < 4 || buffer[0] !== 0xff || buffer[1] !== 0xd8) {
    return { quantTableCount: 0, doubleJpegSuspected: null };
  }

  let offset = 2;
  let tableCount = 0;
  let suspiciousTables = 0;

  while (offset + 4 <= buffer.length) {
    if (buffer[offset] !== 0xff) {
      offset += 1;
      continue;
    }
    while (offset < buffer.length && buffer[offset] === 0xff) {
      offset += 1;
    }
    if (offset >= buffer.length) break;
    const marker = buffer[offset];
    offset += 1;

    // SOS (Start of Scan) or EOI: stop scanning header markers
    if (marker === 0xda || marker === 0xd9) break;
    // Standalone markers without length
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;

    if (offset + 2 > buffer.length) break;
    const segLen = buffer.readUInt16BE(offset);
    if (segLen < 2 || offset + segLen > buffer.length) break;

    if (marker === 0xdb) {
      let pos = offset + 2;
      const segEnd = offset + segLen;
      while (pos < segEnd) {
        const pqTq = buffer[pos];
        pos += 1;
        const precision = (pqTq >> 4) & 0x0f;
        const stepSize = precision === 0 ? 1 : 2;
        const tableBytes = 64 * stepSize;
        if (pos + tableBytes > segEnd) break;

        tableCount += 1;
        const coeffs: number[] = [];
        for (let i = 0; i < 64; i += 1) {
          coeffs.push(
            stepSize === 1
              ? buffer[pos + i]
              : buffer.readUInt16BE(pos + i * 2)
          );
        }
        const nonUnit = coeffs.filter((c) => c > 1);
        const evenNonUnit = nonUnit.filter((c) => c % 2 === 0).length;
        const lowFreqMean = coeffs.slice(0, 16).reduce((a, b) => a + b, 0) / 16;
        const highFreqMean = coeffs.slice(32).reduce((a, b) => a + b, 0) / 32;
        const allFlatHeavy = highFreqMean >= 40 && highFreqMean / Math.max(1, lowFreqMean) > 3.5;
        const strongEvenBias = nonUnit.length >= 24 && evenNonUnit / nonUnit.length >= 0.85;
        if (strongEvenBias && allFlatHeavy) {
          suspiciousTables += 1;
        }
        pos += tableBytes;
      }
    }

    offset += segLen;
  }

  if (tableCount === 0) {
    return { quantTableCount: 0, doubleJpegSuspected: null };
  }

  const suspected = tableCount > 2 || suspiciousTables > 0;
  return { quantTableCount: tableCount, doubleJpegSuspected: suspected };
}

interface RawRgbImage {
  width: number;
  height: number;
  rgb: Buffer;
}

interface ImageDimensions {
  width: number;
  height: number;
}

function runProcessWithBuffer(
  cmd: string,
  args: string[],
  input: Buffer,
  timeoutMs: number,
  maxOutputBytes: number
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const child = execFile(
      cmd,
      args,
      { encoding: 'buffer', timeout: timeoutMs, maxBuffer: maxOutputBytes },
      (err, stdout) => {
        if (err) {
          reject(err);
          return;
        }
        resolve(Buffer.isBuffer(stdout) ? stdout : Buffer.from(stdout));
      }
    );
    if (child.stdin) {
      child.stdin.on('error', () => {
        // Ignore EPIPE when ffmpeg exits early on invalid input
      });
      child.stdin.end(input);
    }
  });
}

async function probeDimensions(buffer: Buffer, timeoutMs: number): Promise<ImageDimensions | null> {
  try {
    const dimsBuf = await runProcessWithBuffer(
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
    const match = dimsBuf.toString('utf8').trim().match(/^(\d+)x(\d+)$/);
    if (!match) return null;
    const width = Number.parseInt(match[1], 10);
    const height = Number.parseInt(match[2], 10);
    if (!Number.isFinite(width) || !Number.isFinite(height) || width < 4 || height < 4) return null;
    return { width, height };
  } catch {
    return null;
  }
}

async function decodeNativeFullRes(
  buffer: Buffer,
  dims: ImageDimensions,
  timeoutMs: number
): Promise<RawRgbImage | null> {
  try {
    const expected = dims.width * dims.height * 3;
    const rgb = await runProcessWithBuffer(
      'ffmpeg',
      [
        '-v', 'error',
        '-i', 'pipe:0',
        '-frames:v', '1',
        '-f', 'rawvideo',
        '-pix_fmt', 'rgb24',
        'pipe:1',
      ],
      buffer,
      timeoutMs,
      expected + 64 * 1024
    );
    if (rgb.length < expected) return null;
    return { width: dims.width, height: dims.height, rgb: rgb.subarray(0, expected) };
  } catch {
    return null;
  }
}

async function decodeNativeTile(
  buffer: Buffer,
  cropX: number,
  cropY: number,
  cropW: number,
  cropH: number,
  timeoutMs: number
): Promise<RawRgbImage | null> {
  try {
    const expected = cropW * cropH * 3;
    const rgb = await runProcessWithBuffer(
      'ffmpeg',
      [
        '-v', 'error',
        '-i', 'pipe:0',
        '-frames:v', '1',
        '-vf', `crop=${cropW}:${cropH}:${cropX}:${cropY}`,
        '-f', 'rawvideo',
        '-pix_fmt', 'rgb24',
        'pipe:1',
      ],
      buffer,
      timeoutMs,
      expected + 64 * 1024
    );
    if (rgb.length < expected) return null;
    return { width: cropW, height: cropH, rgb: rgb.subarray(0, expected) };
  } catch {
    return null;
  }
}

async function reencodeJpeg(buffer: Buffer, timeoutMs: number): Promise<Buffer | null> {
  try {
    return await runProcessWithBuffer(
      'ffmpeg',
      [
        '-v', 'error',
        '-i', 'pipe:0',
        '-frames:v', '1',
        '-q:v', '4',
        '-f', 'image2pipe',
        '-vcodec', 'mjpeg',
        'pipe:1',
      ],
      buffer,
      timeoutMs,
      32 * 1024 * 1024
    );
  } catch {
    return null;
  }
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function round3(n: number): number {
  return Math.round(n * 1000) / 1000;
}

function quantile(values: number[], q: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const pos = Math.min(sorted.length - 1, Math.max(0, (sorted.length - 1) * q));
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  if (lo === hi) return sorted[lo];
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
}

function toLuma(img: RawRgbImage): Float32Array {
  const { width, height, rgb } = img;
  const luma = new Float32Array(width * height);
  for (let i = 0; i < width * height; i += 1) {
    const idx = i * 3;
    luma[i] = 0.299 * rgb[idx] + 0.587 * rgb[idx + 1] + 0.114 * rgb[idx + 2];
  }
  return luma;
}

interface ElaStats {
  elaMean: number;
  elaMax: number;
  elaBlockVariance: number;
  elaLocalizationRatio: number;
}

function computeElaStats(orig: RawRgbImage, reenc: RawRgbImage): ElaStats | null {
  if (orig.width !== reenc.width || orig.height !== reenc.height) return null;
  const { width, height } = orig;
  const totalPixels = width * height;
  if (totalPixels === 0) return null;

  let sum = 0;
  let maxDiff = 0;
  const diffMap = new Float32Array(totalPixels);

  for (let i = 0; i < totalPixels; i += 1) {
    const idx = i * 3;
    const dr = Math.abs(orig.rgb[idx] - reenc.rgb[idx]);
    const dg = Math.abs(orig.rgb[idx + 1] - reenc.rgb[idx + 1]);
    const db = Math.abs(orig.rgb[idx + 2] - reenc.rgb[idx + 2]);
    const d = (dr + dg + db) / 3;
    diffMap[i] = d;
    sum += d;
    if (d > maxDiff) maxDiff = d;
  }

  const block = 16;
  const blockMeans: number[] = [];
  for (let by = 0; by + block <= height; by += block) {
    for (let bx = 0; bx + block <= width; bx += block) {
      let bSum = 0;
      for (let y = by; y < by + block; y += 1) {
        const rowOffset = y * width;
        for (let x = bx; x < bx + block; x += 1) {
          bSum += diffMap[rowOffset + x];
        }
      }
      blockMeans.push(bSum / (block * block));
    }
  }

  let blockVariance = 0;
  let localizationRatio = 0;
  if (blockMeans.length > 1) {
    const m = blockMeans.reduce((a, b) => a + b, 0) / blockMeans.length;
    blockVariance = blockMeans.reduce((a, b) => a + (b - m) ** 2, 0) / blockMeans.length;
    const med = quantile(blockMeans, 0.5);
    const p95 = quantile(blockMeans, 0.95);
    localizationRatio = Math.max(0, (p95 - med) / Math.max(0.5, med));
  }

  return {
    elaMean: round2(sum / totalPixels),
    elaMax: round2(maxDiff),
    elaBlockVariance: round2(blockVariance),
    elaLocalizationRatio: round2(localizationRatio),
  };
}

interface NoiseStats {
  noiseResidualStd: number;
  noiseBlockVariance: number;
  noiseLocalizationRatio: number;
  twoAxisNoiseSteps: number;
  twoAxisStepDensity: number;
  flatBlockRatio: number;
  blockCount: number;
}

function computeNoiseResidualStats(img: RawRgbImage): NoiseStats {
  const { width, height } = img;
  const luma = toLuma(img);

  // 3x3 Laplacian high-pass noise residual
  const residual = new Float32Array(width * height);
  let sum = 0;
  let sumSq = 0;
  let count = 0;

  for (let y = 1; y < height - 1; y += 1) {
    for (let x = 1; x < width - 1; x += 1) {
      const i = y * width + x;
      const lap =
        4 * luma[i] -
        luma[i - 1] -
        luma[i + 1] -
        luma[i - width] -
        luma[i + width];
      residual[i] = lap;
      sum += lap;
      sumSq += lap * lap;
      count += 1;
    }
  }

  const mean = count > 0 ? sum / count : 0;
  const variance = count > 0 ? Math.max(0, sumSq / count - mean * mean) : 0;
  const noiseResidualStd = Math.sqrt(variance);

  const block = 16;
  const bw = Math.floor((width - 2) / block);
  const bh = Math.floor((height - 2) / block);
  const blockStds: number[] = [];
  let flatBlocks = 0;
  for (let gy = 0; gy < bh; gy += 1) {
    for (let gx = 0; gx < bw; gx += 1) {
      let bSum = 0;
      let bSq = 0;
      let lSum = 0;
      let lSq = 0;
      const bCount = block * block;
      for (let dy = 0; dy < block; dy += 1) {
        const row = (1 + gy * block + dy) * width + (1 + gx * block);
        for (let dx = 0; dx < block; dx += 1) {
          const v = residual[row + dx];
          bSum += v;
          bSq += v * v;
          const lv = luma[row + dx];
          lSum += lv;
          lSq += lv * lv;
        }
      }
      const bMean = bSum / bCount;
      blockStds.push(Math.sqrt(Math.max(0, bSq / bCount - bMean * bMean)));
      const lMean = lSum / bCount;
      const lStd = Math.sqrt(Math.max(0, lSq / bCount - lMean * lMean));
      if (lStd < 1.5) flatBlocks += 1;
    }
  }

  let noiseBlockVariance = 0;
  let noiseLocalizationRatio = 0;
  let twoAxisNoiseSteps = 0;
  let twoAxisStepDensity = 0;
  const flatBlockRatio = blockStds.length > 0 ? flatBlocks / blockStds.length : 1;
  if (blockStds.length > 1) {
    const m = blockStds.reduce((a, b) => a + b, 0) / blockStds.length;
    noiseBlockVariance = blockStds.reduce((a, b) => a + (b - m) ** 2, 0) / blockStds.length;
    const med = quantile(blockStds, 0.5);
    const p02 = quantile(blockStds, 0.02);
    const p98 = quantile(blockStds, 0.98);
    // Bidirectional tail ratio catches both noisier-patch-on-clean and cleaner-patch-on-noisy
    const highTail = Math.max(0, (p98 - med) / Math.max(0.75, med));
    const lowTail = Math.max(0, (med - p02) / Math.max(0.75, med));
    noiseLocalizationRatio = Math.max(highTail, lowTail);

    // 2-axis adjacent block log-ratio steps distinguish closed pasted-patch boundaries
    // from single-axis horizons (e.g. sky-to-grass) and uniform or globally noisy images.
    if (bw >= 4 && bh >= 4) {
      const logGrid = blockStds.map((v) => Math.log(v + 1));
      const JUMP_THRESHOLD = 0.75; // ~2.1x sudden noise-level shift between adjacent 16x16 blocks
      let sharpH = 0;
      let totalH = 0;
      let sharpV = 0;
      let totalV = 0;
      for (let gy = 0; gy < bh; gy += 1) {
        const rowOff = gy * bw;
        for (let gx = 1; gx < bw; gx += 1) {
          totalH += 1;
          if (Math.abs(logGrid[rowOff + gx] - logGrid[rowOff + gx - 1]) >= JUMP_THRESHOLD) {
            sharpH += 1;
          }
        }
      }
      for (let gy = 1; gy < bh; gy += 1) {
        const rowOff = gy * bw;
        const prevOff = (gy - 1) * bw;
        for (let gx = 0; gx < bw; gx += 1) {
          totalV += 1;
          if (Math.abs(logGrid[rowOff + gx] - logGrid[prevOff + gx]) >= JUMP_THRESHOLD) {
            sharpV += 1;
          }
        }
      }
      twoAxisNoiseSteps = Math.min(sharpH, sharpV);
      twoAxisStepDensity = Math.max(
        totalH > 0 ? sharpH / totalH : 0,
        totalV > 0 ? sharpV / totalV : 0
      );
    }
  }

  return {
    noiseResidualStd: round2(noiseResidualStd),
    noiseBlockVariance: round2(noiseBlockVariance),
    noiseLocalizationRatio: round2(noiseLocalizationRatio),
    twoAxisNoiseSteps,
    twoAxisStepDensity: round3(twoAxisStepDensity),
    flatBlockRatio: round3(flatBlockRatio),
    blockCount: blockStds.length,
  };
}

// Precompute 8x8 orthonormal DCT cosine table
const DCT_COS: number[][] = Array.from({ length: 8 }, (_, u) => {
  const alpha = u === 0 ? Math.SQRT1_2 : 1;
  return Array.from({ length: 8 }, (_, x) => 0.5 * alpha * Math.cos(((2 * x + 1) * u * Math.PI) / 16));
});

const AC_COORDS: ReadonlyArray<[number, number]> = [
  [0, 1],
  [1, 0],
  [1, 1],
  [2, 0],
  [0, 2],
];

interface DctPeriodicityStats {
  dctPeriodicityScore: number;
  blockinessRatio: number;
}

/**
 * Computes two classic double-JPEG / recompression indicators on native-resolution luma pixels:
 * 1) 8x8 JPEG block-boundary gradient ratio (blockinessRatio).
 * 2) Low-frequency 8x8 DCT AC-coefficient integer histogram periodicity / comb-gap score.
 */
export function computeDctPeriodicityAndBlockiness(img: RawRgbImage): DctPeriodicityStats {
  const { width, height } = img;
  if (width < 32 || height < 32) {
    return { dctPeriodicityScore: 0, blockinessRatio: 1 };
  }

  const luma = toLuma(img);

  // 1) 8x8 block boundary vs interior gradient ratio
  let boundarySum = 0;
  let boundaryCount = 0;
  let interiorSum = 0;
  let interiorCount = 0;

  for (let y = 0; y < height; y += 1) {
    const row = y * width;
    for (let x = 1; x < width; x += 1) {
      const diff = Math.abs(luma[row + x] - luma[row + x - 1]);
      if (x % 8 === 0) {
        boundarySum += diff;
        boundaryCount += 1;
      } else {
        interiorSum += diff;
        interiorCount += 1;
      }
    }
  }
  for (let y = 1; y < height; y += 1) {
    const row = y * width;
    const prevRow = (y - 1) * width;
    const isBoundary = y % 8 === 0;
    for (let x = 0; x < width; x += 1) {
      const diff = Math.abs(luma[row + x] - luma[prevRow + x]);
      if (isBoundary) {
        boundarySum += diff;
        boundaryCount += 1;
      } else {
        interiorSum += diff;
        interiorCount += 1;
      }
    }
  }

  const boundaryMean = boundaryCount > 0 ? boundarySum / boundaryCount : 0;
  const interiorMean = interiorCount > 0 ? interiorSum / interiorCount : 0;
  // Require meaningful interior texture (> 4.0) so smooth skies/gradients never inflate ratio
  const blockinessRatio =
    interiorMean > 4.0 ? round3(boundaryMean / interiorMean) : 1;

  // 2) 8x8 DCT AC histogram periodicity
  const blocksX = Math.floor(width / 8);
  const blocksY = Math.floor(height / 8);
  const totalBlocks = blocksX * blocksY;
  const maxSampleBlocks = 4096;
  const step = Math.max(1, Math.floor(totalBlocks / maxSampleBlocks));

  const HIST_RADIUS = 64;
  const HIST_LEN = HIST_RADIUS * 2 + 1;
  const histograms = AC_COORDS.map(() => new Int32Array(HIST_LEN));
  const rowTmp = new Float32Array(8);
  let activeBlocks = 0;

  let blockIdx = 0;
  for (let by = 0; by < blocksY; by += 1) {
    for (let bx = 0; bx < blocksX; bx += 1) {
      if (blockIdx % step !== 0) {
        blockIdx += 1;
        continue;
      }
      blockIdx += 1;

      const x0 = bx * 8;
      const y0 = by * 8;

      // Skip nearly flat blocks (smooth gradients produce artificial zero-variance spikes)
      let minL = 255;
      let maxL = 0;
      for (let y = 0; y < 8; y += 1) {
        const row = (y0 + y) * width + x0;
        for (let x = 0; x < 8; x += 1) {
          const v = luma[row + x];
          if (v < minL) minL = v;
          if (v > maxL) maxL = v;
        }
      }
      if (maxL - minL < 6) continue;
      activeBlocks += 1;

      for (let cIdx = 0; cIdx < AC_COORDS.length; cIdx += 1) {
        const [u, v] = AC_COORDS[cIdx];
        const cu = DCT_COS[u];
        const cv = DCT_COS[v];
        let coeff = 0;
        for (let y = 0; y < 8; y += 1) {
          const row = (y0 + y) * width + x0;
          let s = 0;
          for (let x = 0; x < 8; x += 1) {
            s += (luma[row + x] - 128) * cv[x];
          }
          rowTmp[y] = s;
        }
        for (let y = 0; y < 8; y += 1) {
          coeff += rowTmp[y] * cu[y];
        }
        const bin = Math.round(coeff) + HIST_RADIUS;
        if (bin >= 0 && bin < HIST_LEN) {
          histograms[cIdx][bin] += 1;
        }
      }
    }
  }

  if (activeBlocks < 48) {
    return { dctPeriodicityScore: 0, blockinessRatio };
  }

  // Evaluate comb-gap & periodic modulation across symmetric AC histograms (excluding bin 0 and +/-1)
  let totalPeriodicity = 0;
  let validCoeffs = 0;

  for (const hist of histograms) {
    let energy = 0;
    let emptyInner = 0;
    let totalInner = 0;
    let emptyAll = 0;
    const totalAll = 47; // k = 2..48
    for (let k = 2; k <= 48; k += 1) {
      const sym = hist[HIST_RADIUS + k] + hist[HIST_RADIUS - k];
      energy += sym;
      if (sym === 0) emptyAll += 1;
      const prevSym = hist[HIST_RADIUS + k - 1] + hist[HIST_RADIUS - k + 1];
      const nextSym = hist[HIST_RADIUS + k + 1] + hist[HIST_RADIUS - k - 1];
      if ((prevSym + nextSym) / 2 >= 2) {
        totalInner += 1;
        if (sym === 0) emptyInner += 1;
      }
    }
    if (energy < 40) continue;
    validCoeffs += 1;

    const zeroGapRatio = totalInner >= 6 ? emptyInner / totalInner : 0;
    const emptyAllRatio = emptyAll / totalAll;

    // Best comb modulation depth over candidate periods p in [2..12]
    let bestMod = 0;
    for (let p = 2; p <= 12; p += 1) {
      let onSum = 0;
      let onCnt = 0;
      let offSum = 0;
      let offCnt = 0;
      for (let k = 2; k <= 44; k += 1) {
        const symCount = hist[HIST_RADIUS + k] + hist[HIST_RADIUS - k];
        if (k % p === 0) {
          onSum += symCount;
          onCnt += 1;
        } else {
          offSum += symCount;
          offCnt += 1;
        }
      }
      if (onCnt >= 3 && offCnt >= 3) {
        const onMean = onSum / onCnt;
        const offMean = offSum / offCnt;
        const mod = Math.abs(onMean - offMean) / (onMean + offMean + 1e-6);
        if (mod > bestMod) bestMod = mod;
      }
    }

    // Weight comb periodicity, overall quantization sparsity, and interior zero-gaps (0..1)
    // Pure clean images/PNGs score ~0.0-0.55; single-pass high-quality JPEG ~0.70;
    // multi-pass recompressed JPEGs with heavy comb quantization gaps score >= 0.93.
    const coeffScore = Math.min(1, bestMod * 0.45 + emptyAllRatio * 0.45 + zeroGapRatio * 0.15);
    totalPeriodicity += coeffScore;
  }

  const dctPeriodicityScore =
    validCoeffs > 0 ? round3(totalPeriodicity / validCoeffs) : 0;

  return { dctPeriodicityScore, blockinessRatio };
}

function buildTileOrigins(dims: ImageDimensions): Array<{ x: number; y: number; w: number; h: number }> {
  const tileW = Math.min(TILE_SIZE, dims.width);
  const tileH = Math.min(TILE_SIZE, dims.height);
  const xs =
    dims.width <= tileW
      ? [0]
      : [0, Math.floor((dims.width - tileW) / 2), dims.width - tileW];
  const ys =
    dims.height <= tileH
      ? [0]
      : [0, Math.floor((dims.height - tileH) / 2), dims.height - tileH];

  const tiles: Array<{ x: number; y: number; w: number; h: number }> = [];
  for (const y of ys) {
    for (const x of xs) {
      tiles.push({ x, y, w: tileW, h: tileH });
    }
  }
  return tiles;
}

interface ScoringContext {
  mime: string;
  quantTableSuspicious: boolean;
  flatBlockRatio: number;
  blockCount: number;
  decodedWidth: number | null;
  decodedHeight: number | null;
  twoAxisNoiseSteps: number;
  twoAxisStepDensity: number;
}

function scoreEditingIndicators(
  ind: PixelAnalysisIndicators,
  ctx: ScoringContext
): { score: number | null; label: string } {
  const hasPixelData =
    ind.elaBlockVariance !== null ||
    ind.noiseBlockVariance !== null ||
    (ind.dctPeriodicityScore !== undefined && ind.dctPeriodicityScore !== null);
  const hasQuantData = ind.doubleJpegSuspected !== null;

  if (!hasPixelData && !hasQuantData) {
    return {
      score: null,
      label: PIXEL_LABELS.insufficient,
    };
  }

  // Tiny images or images with too few 16x16 blocks cannot be reliably analyzed
  const tooSmall =
    ctx.decodedWidth === null ||
    ctx.decodedHeight === null ||
    ctx.decodedWidth < 64 ||
    ctx.decodedHeight < 64 ||
    ctx.blockCount < 16;
  if (tooSmall) {
    return { score: null, label: PIXEL_LABELS.insufficient };
  }

  const isLosslessPng = ctx.mime === 'image/png';
  const isFlatGraphic = ctx.flatBlockRatio >= 0.45;
  const nearlyUniform = ctx.flatBlockRatio >= 0.96;

  // Never flag lossless PNGs or flat graphics (screenshots, logos, UI captures)
  // as local splice or JPEG recompression.
  if (isLosslessPng) {
    if (nearlyUniform) {
      return { score: null, label: PIXEL_LABELS.insufficient };
    }
    return { score: 0, label: PIXEL_LABELS.clean };
  }

  if (isFlatGraphic) {
    if (nearlyUniform) {
      return { score: null, label: PIXEL_LABELS.insufficient };
    }
    return { score: 0, label: PIXEL_LABELS.clean };
  }

  const elaVar = ind.elaBlockVariance ?? 0;
  const noiseVar = ind.noiseBlockVariance ?? 0;
  const elaLoc = ind.elaLocalizationRatio ?? 0;
  const noiseLoc = ind.noiseLocalizationRatio ?? 0;
  const dctP = ind.dctPeriodicityScore ?? 0;
  const blockiness = ind.blockinessRatio ?? 1;

  // Localized splice anomaly component (0..100)
  // Combines:
  // 1) Localized ELA + noise-residual spike
  // 2) Extreme localized ELA jump
  // 3) Localized 2-axis block noise-residual inconsistency (catches pasted patches
  //    from another image with a different noise level — noisier-on-clean OR cleaner-on-noisy —
  //    while staying 0 on single-axis natural horizons and clean JPEGs).
  const strongJointSplice =
    elaVar >= 0.65 && elaLoc >= 2.0 && noiseVar >= 180 && noiseLoc >= 6.0;
  const extremeElaSplice = elaVar >= 3.0 && elaLoc >= 2.5;
  const localizedNoiseInconsistency =
    ctx.twoAxisNoiseSteps >= 10 &&
    ctx.twoAxisStepDensity <= 0.12 &&
    noiseVar >= 45;
  const isSplice = strongJointSplice || extremeElaSplice || localizedNoiseInconsistency;

  let spliceScore = 0;
  if (strongJointSplice) spliceScore += 55;
  if (extremeElaSplice) spliceScore += 50;
  if (localizedNoiseInconsistency) {
    spliceScore += Math.min(55, 36 + Math.round(ctx.twoAxisNoiseSteps * 0.8));
  }
  if (!isSplice && elaVar >= 0.45 && elaLoc >= 1.8 && noiseVar >= 120) {
    spliceScore = 24;
  }

  // Recompression / double-JPEG component (0..100) — NO double counting from dctDoubleJpegFlag!
  let recompScore = 0;
  if (ctx.mime === 'image/jpeg') {
    if (dctP >= 0.82) recompScore += 52;
    else if (dctP >= 0.78) recompScore += 22;

    if (blockiness >= 1.28) recompScore += 32;
    else if (blockiness >= 1.18) recompScore += 18;

    if (ctx.quantTableSuspicious) recompScore += 30;
  }

  const isRecompression =
    !isSplice &&
    ctx.mime === 'image/jpeg' &&
    (dctP >= 0.82 || recompScore >= 46 || (ctx.quantTableSuspicious && (blockiness >= 1.16 || dctP >= 0.74)));

  if (isSplice) {
    return {
      score: Math.min(100, Math.round(Math.max(spliceScore, 48) + Math.min(15, recompScore * 0.2))),
      label: PIXEL_LABELS.splice,
    };
  }
  if (isRecompression) {
    return {
      score: Math.min(100, Math.round(Math.max(recompScore, 42))),
      label: PIXEL_LABELS.recompression,
    };
  }

  // Ambiguous / borderline signal zone — report honestly instead of guessing
  if (ctx.mime === 'image/jpeg' && dctP >= 0.78 && dctP < 0.82) {
    return { score: null, label: PIXEL_LABELS.insufficient };
  }

  return {
    score: Math.min(20, Math.round(Math.max(spliceScore * 0.5, recompScore * 0.35))),
    label: PIXEL_LABELS.clean,
  };
}

interface ExtendedImageForensicsStats {
  frequencyHighLowRatio: number | null;
  radialSpectralSlope: number | null;
  resamplingPeriodicityScore: number | null;
  chromaNoiseConsistency: number | null;
  textureEntropyVariance: number | null;
}

function fft1d(re: Float64Array, im: Float64Array): void {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i += 1) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      const tr = re[i]; re[i] = re[j]; re[j] = tr;
      const ti = im[i]; im[i] = im[j]; im[j] = ti;
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const half = len >> 1;
    const ang = (-2 * Math.PI) / len;
    const wLenRe = Math.cos(ang);
    const wLenIm = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let wRe = 1;
      let wIm = 0;
      for (let j = 0; j < half; j += 1) {
        const uRe = re[i + j];
        const uIm = im[i + j];
        const vRe = re[i + j + half] * wRe - im[i + j + half] * wIm;
        const vIm = re[i + j + half] * wIm + im[i + j + half] * wRe;
        re[i + j] = uRe + vRe;
        im[i + j] = uIm + vIm;
        re[i + j + half] = uRe - vRe;
        im[i + j + half] = uIm - vIm;
        const nr = wRe * wLenRe - wIm * wLenIm;
        wIm = wRe * wLenIm + wIm * wLenRe;
        wRe = nr;
      }
    }
  }
}

function computeExtendedImageForensics(img: RawRgbImage): ExtendedImageForensicsStats {
  const { width, height, rgb } = img;
  if (width < 32 || height < 32 || rgb.length < width * height * 3) {
    return {
      frequencyHighLowRatio: null,
      radialSpectralSlope: null,
      resamplingPeriodicityScore: null,
      chromaNoiseConsistency: null,
      textureEntropyVariance: null,
    };
  }

  // 1) 2D FFT radial power spectrum on centered N×N luma patch (N=64 or 128)
  const N = width >= 128 && height >= 128 ? 128 : 64;
  const x0 = Math.floor((width - N) / 2);
  const y0 = Math.floor((height - N) / 2);
  const realGrid = new Float64Array(N * N);
  const imagGrid = new Float64Array(N * N);
  let meanLuma = 0;
  for (let y = 0; y < N; y += 1) {
    for (let x = 0; x < N; x += 1) {
      const p = ((y0 + y) * width + (x0 + x)) * 3;
      const luma = 0.299 * rgb[p] + 0.587 * rgb[p + 1] + 0.114 * rgb[p + 2];
      realGrid[y * N + x] = luma;
      meanLuma += luma;
    }
  }
  meanLuma /= N * N;
  for (let y = 0; y < N; y += 1) {
    const wy = 0.5 * (1 - Math.cos((2 * Math.PI * y) / (N - 1)));
    for (let x = 0; x < N; x += 1) {
      const wx = 0.5 * (1 - Math.cos((2 * Math.PI * x) / (N - 1)));
      realGrid[y * N + x] = (realGrid[y * N + x] - meanLuma) * wx * wy;
    }
  }

  const rowRe = new Float64Array(N);
  const rowIm = new Float64Array(N);
  for (let y = 0; y < N; y += 1) {
    const base = y * N;
    for (let x = 0; x < N; x += 1) { rowRe[x] = realGrid[base + x]; rowIm[x] = imagGrid[base + x]; }
    fft1d(rowRe, rowIm);
    for (let x = 0; x < N; x += 1) { realGrid[base + x] = rowRe[x]; imagGrid[base + x] = rowIm[x]; }
  }
  const colRe = new Float64Array(N);
  const colIm = new Float64Array(N);
  for (let x = 0; x < N; x += 1) {
    for (let y = 0; y < N; y += 1) { colRe[y] = realGrid[y * N + x]; colIm[y] = imagGrid[y * N + x]; }
    fft1d(colRe, colIm);
    for (let y = 0; y < N; y += 1) { realGrid[y * N + x] = colRe[y]; imagGrid[y * N + x] = colIm[y]; }
  }

  const half = N >> 1;
  const radialSum = new Float64Array(half);
  const radialCnt = new Uint32Array(half);
  let lowEnergy = 0;
  let highEnergy = 0;
  for (let y = 0; y < N; y += 1) {
    const fy = y <= half ? y : y - N;
    for (let x = 0; x < N; x += 1) {
      const fx = x <= half ? x : x - N;
      const r = Math.hypot(fx, fy);
      const ri = Math.round(r);
      if (ri < 1 || ri >= half) continue;
      const idx = y * N + x;
      const power = realGrid[idx] * realGrid[idx] + imagGrid[idx] * imagGrid[idx];
      radialSum[ri] += power;
      radialCnt[ri] += 1;
      if (ri <= half * 0.25) lowEnergy += power;
      else if (ri >= half * 0.55) highEnergy += power;
    }
  }

  const frequencyHighLowRatio = lowEnergy > 1e-9 ? round4(highEnergy / lowEnergy) : null;
  let sumX = 0; let sumY = 0; let sumXX = 0; let sumXY = 0; let pts = 0;
  for (let r = 2; r < half - 1; r += 1) {
    if (radialCnt[r] === 0) continue;
    const meanP = radialSum[r] / radialCnt[r];
    if (meanP <= 1e-9) continue;
    const lx = Math.log(r);
    const ly = Math.log(meanP);
    sumX += lx; sumY += ly; sumXX += lx * lx; sumXY += lx * ly; pts += 1;
  }
  const denom = pts * sumXX - sumX * sumX;
  const radialSpectralSlope = pts >= 4 && Math.abs(denom) > 1e-9 ? round3((pts * sumXY - sumX * sumY) / denom) : null;

  // 2) Resampling / interpolation periodicity via row-wise second-derivative variance
  const d2Var = new Float64Array(Math.min(64, width - 2));
  const rowStep = Math.max(1, Math.floor(height / 128));
  let rowCnt = 0;
  for (let y = 0; y < height; y += rowStep) {
    rowCnt += 1;
    const rowOff = y * width;
    for (let x = 1; x < d2Var.length + 1; x += 1) {
      const p0 = (rowOff + x - 1) * 3;
      const p1 = (rowOff + x) * 3;
      const p2 = (rowOff + x + 1) * 3;
      const l0 = 0.299 * rgb[p0] + 0.587 * rgb[p0 + 1] + 0.114 * rgb[p0 + 2];
      const l1 = 0.299 * rgb[p1] + 0.587 * rgb[p1 + 1] + 0.114 * rgb[p1 + 2];
      const l2 = 0.299 * rgb[p2] + 0.587 * rgb[p2 + 1] + 0.114 * rgb[p2 + 2];
      const d2 = l0 - 2 * l1 + l2;
      d2Var[x - 1] += d2 * d2;
    }
  }
  let resamplingPeriodicityScore: number | null = null;
  if (rowCnt > 4 && d2Var.length >= 16) {
    const d2Mean = d2Var.reduce((a, b) => a + b, 0) / d2Var.length;
    if (d2Mean > 1e-6) {
      let bestCorr = 0;
      for (const lag of [2, 3, 4, 5, 6]) {
        let num = 0; let den = 0;
        for (let i = 0; i + lag < d2Var.length; i += 1) {
          const a = d2Var[i] - d2Mean;
          const b = d2Var[i + lag] - d2Mean;
          num += a * b;
          den += a * a;
        }
        if (den > 1e-9) bestCorr = Math.max(bestCorr, num / den);
      }
      resamplingPeriodicityScore = round3(Math.max(0, Math.min(1, bestCorr)));
    }
  }

  // 3) Cross-channel chromatic Laplacian noise consistency (R-G vs B-G residual std ratio)
  let rgSq = 0; let bgSq = 0; let cCount = 0;
  for (let y = 1; y < height - 1; y += 2) {
    for (let x = 1; x < width - 1; x += 2) {
      const idx = (y * width + x) * 3;
      const rgC = rgb[idx] - rgb[idx + 1];
      const bgC = rgb[idx + 2] - rgb[idx + 1];
      const rgL =
        (rgb[idx - 3] - rgb[idx - 2]) +
        (rgb[idx + 3] - rgb[idx + 4]) +
        (rgb[idx - width * 3] - rgb[idx - width * 3 + 1]) +
        (rgb[idx + width * 3] - rgb[idx + width * 3 + 1]) -
        4 * rgC;
      const bgL =
        (rgb[idx - 1] - rgb[idx - 2]) +
        (rgb[idx + 5] - rgb[idx + 4]) +
        (rgb[idx - width * 3 + 2] - rgb[idx - width * 3 + 1]) +
        (rgb[idx + width * 3 + 2] - rgb[idx + width * 3 + 1]) -
        4 * bgC;
      rgSq += rgL * rgL;
      bgSq += bgL * bgL;
      cCount += 1;
    }
  }
  const chromaNoiseConsistency =
    cCount > 0 && bgSq > 1e-6 ? round3(Math.sqrt(rgSq / cCount) / Math.max(0.01, Math.sqrt(bgSq / cCount))) : null;

  // 4) Local 16×16 block Shannon texture entropy variance
  const blockEntropies: number[] = [];
  const stepB = Math.max(16, Math.floor(Math.min(width, height) / 16));
  const hist = new Uint32Array(32);
  for (let by = 0; by + 16 <= height && blockEntropies.length < 256; by += stepB) {
    for (let bx = 0; bx + 16 <= width && blockEntropies.length < 256; bx += stepB) {
      hist.fill(0);
      for (let y = 0; y < 16; y += 1) {
        for (let x = 0; x < 16; x += 1) {
          const p = ((by + y) * width + (bx + x)) * 3;
          const l = Math.min(255, Math.max(0, Math.round(0.299 * rgb[p] + 0.587 * rgb[p + 1] + 0.114 * rgb[p + 2])));
          hist[l >> 3] += 1;
        }
      }
      let ent = 0;
      for (let b = 0; b < 32; b += 1) {
        if (hist[b] === 0) continue;
        const p = hist[b] / 256;
        ent -= p * Math.log2(p);
      }
      blockEntropies.push(ent);
    }
  }
  let textureEntropyVariance: number | null = null;
  if (blockEntropies.length >= 2) {
    const m = blockEntropies.reduce((a, b) => a + b, 0) / blockEntropies.length;
    textureEntropyVariance = round3(blockEntropies.reduce((a, b) => a + (b - m) ** 2, 0) / blockEntropies.length);
  }

  return {
    frequencyHighLowRatio,
    radialSpectralSlope,
    resamplingPeriodicityScore,
    chromaNoiseConsistency,
    textureEntropyVariance,
  };
}

function round4(n: number): number {
  return Math.round(n * 10000) / 10000;
}

export class BaselinePixelDetector implements PixelDetector {
  readonly modelName = 'MetaScope Baseline Pixel Indicators';
  readonly version = '2.0.0';
  private readonly timeoutMs: number;

  constructor(timeoutMs = Math.min(8000, config.pixelDetectorTimeoutMs)) {
    this.timeoutMs = timeoutMs;
  }

  async analyze(buffer: Buffer, mime: string): Promise<PixelAnalysisReport> {
    if (!SUPPORTED_PIXEL_MIMES.has(mime)) {
      return {
        score: null,
        label: 'Pixel analysis not applicable to this format',
        limits: BASELINE_LIMITS,
        modelName: this.modelName,
        version: this.version,
        provider: 'baseline',
        status: 'skipped',
        indicators: {
          elaMean: null,
          elaMax: null,
          elaBlockVariance: null,
          doubleJpegSuspected: null,
          quantTableCount: null,
          noiseResidualStd: null,
          noiseBlockVariance: null,
          dctPeriodicityScore: null,
          blockinessRatio: null,
          elaLocalizationRatio: null,
          noiseLocalizationRatio: null,
          samplingMode: null,
        },
        note: 'Baseline pixel indicators support JPEG, PNG, WEBP, AVIF, HEIC, HEIF, TIFF, BMP, and GIF.',
      };
    }

    const quant =
      mime === 'image/jpeg'
        ? inspectJpegQuantTables(buffer)
        : { quantTableCount: null, doubleJpegSuspected: null };

    const dims = await probeDimensions(buffer, this.timeoutMs);
    const useFullRes =
      dims !== null &&
      Math.max(dims.width, dims.height) <= FULL_RES_MAX_DIM &&
      dims.width * dims.height <= FULL_RES_MAX_PIXELS;

    let elaStats: ElaStats | null = null;
    let noiseStats: NoiseStats | null = null;
    let dctStats: DctPeriodicityStats | null = null;
    let extStats: ExtendedImageForensicsStats | null = null;
    let samplingMode: 'full-resolution' | 'sampled-tiles' | null = null;
    let decodedWidth: number | null = null;
    let decodedHeight: number | null = null;

    if (dims) {
      const jpegReenc = await reencodeJpeg(buffer, this.timeoutMs);

      if (useFullRes) {
        const orig = await decodeNativeFullRes(buffer, dims, this.timeoutMs);
        if (orig) {
          samplingMode = 'full-resolution';
          decodedWidth = orig.width;
          decodedHeight = orig.height;
          noiseStats = computeNoiseResidualStats(orig);
          dctStats = computeDctPeriodicityAndBlockiness(orig);
          extStats = computeExtendedImageForensics(orig);
          if (jpegReenc) {
            const reencDecoded = await decodeNativeFullRes(jpegReenc, dims, this.timeoutMs);
            if (reencDecoded) {
              elaStats = computeElaStats(orig, reencDecoded);
            }
          }
        }
      } else {
        // Large images: deterministic full-resolution tile sampling (zero downscaling)
        const tiles = buildTileOrigins(dims);
        const elaResults: ElaStats[] = [];
        const noiseResults: NoiseStats[] = [];
        const dctResults: DctPeriodicityStats[] = [];

        for (const tile of tiles) {
          const origTile = await decodeNativeTile(buffer, tile.x, tile.y, tile.w, tile.h, this.timeoutMs);
          if (!origTile) continue;
          noiseResults.push(computeNoiseResidualStats(origTile));
          dctResults.push(computeDctPeriodicityAndBlockiness(origTile));
          if (!extStats) extStats = computeExtendedImageForensics(origTile);
          if (jpegReenc) {
            const reencTile = await decodeNativeTile(jpegReenc, tile.x, tile.y, tile.w, tile.h, this.timeoutMs);
            if (reencTile) {
              const e = computeElaStats(origTile, reencTile);
              if (e) elaResults.push(e);
            }
          }
        }

        if (noiseResults.length > 0) {
          samplingMode = 'sampled-tiles';
          decodedWidth = dims.width;
          decodedHeight = dims.height;
          noiseStats = {
            noiseResidualStd: round2(noiseResults.reduce((a, b) => a + b.noiseResidualStd, 0) / noiseResults.length),
            noiseBlockVariance: round2(Math.max(...noiseResults.map((r) => r.noiseBlockVariance))),
            noiseLocalizationRatio: round2(Math.max(...noiseResults.map((r) => r.noiseLocalizationRatio))),
            twoAxisNoiseSteps: Math.max(...noiseResults.map((r) => r.twoAxisNoiseSteps)),
            twoAxisStepDensity: round3(Math.max(...noiseResults.map((r) => r.twoAxisStepDensity))),
            flatBlockRatio: round3(noiseResults.reduce((a, b) => a + b.flatBlockRatio, 0) / noiseResults.length),
            blockCount: noiseResults.reduce((a, b) => a + b.blockCount, 0),
          };
          dctStats = {
            dctPeriodicityScore: round3(Math.max(...dctResults.map((r) => r.dctPeriodicityScore))),
            blockinessRatio: round3(Math.max(...dctResults.map((r) => r.blockinessRatio))),
          };
          if (elaResults.length > 0) {
            elaStats = {
              elaMean: round2(elaResults.reduce((a, b) => a + b.elaMean, 0) / elaResults.length),
              elaMax: round2(Math.max(...elaResults.map((r) => r.elaMax))),
              elaBlockVariance: round2(Math.max(...elaResults.map((r) => r.elaBlockVariance))),
              elaLocalizationRatio: round2(Math.max(...elaResults.map((r) => r.elaLocalizationRatio))),
            };
          }
        }
      }
    }

    const dctDoubleJpegFlag =
      mime === 'image/jpeg' &&
      dctStats !== null &&
      (noiseStats?.flatBlockRatio ?? 1) < 0.45 &&
      (dctStats.dctPeriodicityScore >= 0.82 || dctStats.blockinessRatio >= 1.28);

    const doubleJpegSuspected =
      mime !== 'image/jpeg' || (quant.doubleJpegSuspected === null && dctStats === null)
        ? null
        : Boolean(quant.doubleJpegSuspected) || dctDoubleJpegFlag;

    const indicators: PixelAnalysisIndicators = {
      elaMean: elaStats?.elaMean ?? null,
      elaMax: elaStats?.elaMax ?? null,
      elaBlockVariance: elaStats?.elaBlockVariance ?? null,
      doubleJpegSuspected,
      quantTableCount: quant.quantTableCount,
      noiseResidualStd: noiseStats?.noiseResidualStd ?? null,
      noiseBlockVariance: noiseStats?.noiseBlockVariance ?? null,
      dctPeriodicityScore: dctStats?.dctPeriodicityScore ?? null,
      blockinessRatio: dctStats?.blockinessRatio ?? null,
      elaLocalizationRatio: elaStats?.elaLocalizationRatio ?? null,
      noiseLocalizationRatio: noiseStats?.noiseLocalizationRatio ?? null,
      frequencyHighLowRatio: extStats?.frequencyHighLowRatio ?? null,
      radialSpectralSlope: extStats?.radialSpectralSlope ?? null,
      resamplingPeriodicityScore: extStats?.resamplingPeriodicityScore ?? null,
      chromaNoiseConsistency: extStats?.chromaNoiseConsistency ?? null,
      textureEntropyVariance: extStats?.textureEntropyVariance ?? null,
      samplingMode,
      decodedWidth,
      decodedHeight,
    };

    const { score, label } = scoreEditingIndicators(indicators, {
      mime,
      quantTableSuspicious: Boolean(quant.doubleJpegSuspected),
      flatBlockRatio: noiseStats?.flatBlockRatio ?? 1,
      blockCount: noiseStats?.blockCount ?? 0,
      decodedWidth,
      decodedHeight,
      twoAxisNoiseSteps: noiseStats?.twoAxisNoiseSteps ?? 0,
      twoAxisStepDensity: noiseStats?.twoAxisStepDensity ?? 0,
    });

    return {
      score,
      label,
      limits: BASELINE_LIMITS,
      modelName: this.modelName,
      version: this.version,
      provider: 'baseline',
      status: samplingMode || quant.quantTableCount ? 'ok' : 'skipped',
      indicators,
      note: samplingMode
        ? `Computed locally at native pixel resolution (${samplingMode === 'full-resolution' ? 'full frame' : 'sampled 512×512 tiles'}). Editing/compression indicators only — false-positive rates are unknown.`
        : 'Pixel decoding was unavailable; only header-level checks were performed.',
    };
  }
}

function isBlockedSsrfHost(hostname: string): boolean {
  const h = hostname.trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (h === 'localhost' || h === '::1' || h === '0.0.0.0' || h.endsWith('.local') || h === 'metadata.google.internal') {
    return true;
  }
  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(h);
  if (v4) {
    const a = Number(v4[1]);
    const b = Number(v4[2]);
    if (a === 127 || a === 10 || a === 0) return true;
    if (a === 169 && b === 254) return true;
    if (a === 192 && b === 168) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
  }
  return false;
}

export function validateExternalDetectorUrl(rawUrl: string): URL | null {
  if (!rawUrl) return null;
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    if (parsed.username || parsed.password) return null;
    if (process.env.ALLOW_PRIVATE_PIXEL_DETECTOR_URL !== 'true' && isBlockedSsrfHost(parsed.hostname)) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export class HttpPixelDetector implements PixelDetector {
  private readonly url: string;
  private readonly timeoutMs: number;
  private readonly maxBytes: number;
  private readonly baseline: BaselinePixelDetector;

  constructor(options?: { url?: string; timeoutMs?: number; maxBytes?: number }) {
    this.url = options?.url ?? config.pixelDetectorUrl;
    this.timeoutMs = options?.timeoutMs ?? config.pixelDetectorTimeoutMs;
    this.maxBytes = options?.maxBytes ?? config.pixelDetectorMaxBytes;
    this.baseline = new BaselinePixelDetector(Math.min(8000, this.timeoutMs));
  }

  async analyze(buffer: Buffer, mime: string): Promise<PixelAnalysisReport> {
    const baseReport = await this.baseline.analyze(buffer, mime);
    if (!SUPPORTED_PIXEL_MIMES.has(mime)) return baseReport;

    const validatedUrl = validateExternalDetectorUrl(this.url);
    if (!validatedUrl) {
      return {
        ...baseReport,
        status: 'fallback',
        note: 'PIXEL_DETECTOR=http is set, but PIXEL_DETECTOR_URL is missing or invalid (must be http/https). Fell back to local editing/compression indicators.',
      };
    }

    if (buffer.length > this.maxBytes) {
      return {
        ...baseReport,
        status: 'fallback',
        note: `Image exceeds PIXEL_DETECTOR_MAX_MB (${Math.round(this.maxBytes / (1024 * 1024))} MB). Fell back to local editing/compression indicators.`,
      };
    }

    try {
      const response = await fetch(validatedUrl.toString(), {
        method: 'POST',
        headers: {
          'Content-Type': mime,
          Accept: 'application/json',
        },
        body: new Uint8Array(buffer),
        signal: AbortSignal.timeout(this.timeoutMs),
      });

      if (!response.ok) {
        return {
          ...baseReport,
          status: 'fallback',
          note: `Configured HTTP pixel detector returned HTTP ${response.status}. Fell back to local editing/compression indicators.`,
        };
      }

      const payload = (await response.json()) as {
        score?: unknown;
        label?: unknown;
        limits?: unknown;
        modelName?: unknown;
        version?: unknown;
      };

      const score =
        typeof payload.score === 'number' && Number.isFinite(payload.score)
          ? Math.max(0, Math.min(100, Math.round(payload.score)))
          : null;
      const label =
        typeof payload.label === 'string' && payload.label.trim().length > 0
          ? payload.label.trim().slice(0, 160)
          : 'External pixel detector response';
      const limits = Array.isArray(payload.limits)
        ? payload.limits.filter((x): x is string => typeof x === 'string').slice(0, 8)
        : ['External pixel model scores are probabilistic; false-positive rates are unknown.'];

      return {
        score,
        label,
        limits: [...limits, ...BASELINE_LIMITS.slice(0, 2)],
        modelName:
          typeof payload.modelName === 'string' && payload.modelName.trim().length > 0
            ? payload.modelName.trim().slice(0, 80)
            : 'External HTTP Pixel Detector',
        version:
          typeof payload.version === 'string' && payload.version.trim().length > 0
            ? payload.version.trim().slice(0, 40)
            : 'unknown',
        provider: 'http',
        status: 'ok',
        indicators: baseReport.indicators,
        note: 'Analyzed via operator-configured external pixel detector alongside local editing/compression indicators.',
      };
    } catch {
      return {
        ...baseReport,
        status: 'fallback',
        note: 'Configured HTTP pixel detector was unreachable or timed out. Fell back to local editing/compression indicators.',
      };
    }
  }
}

export class OnnxPixelDetector implements PixelDetector {
  private readonly modelPath: string;
  private readonly explicitOverride: boolean;
  private readonly baseline: BaselinePixelDetector;

  constructor(options?: { modelPath?: string; timeoutMs?: number }) {
    this.explicitOverride = options?.modelPath !== undefined;
    this.modelPath = options?.modelPath ?? config.pixelDetectorModelPath;
    this.baseline = new BaselinePixelDetector(Math.min(8000, options?.timeoutMs ?? config.pixelDetectorTimeoutMs));
  }

  async analyze(buffer: Buffer, mime: string): Promise<PixelAnalysisReport> {
    const baseReport = await this.baseline.analyze(buffer, mime);
    if (!SUPPORTED_PIXEL_MIMES.has(mime)) return baseReport;

    if (this.explicitOverride && this.modelPath.trim() === '') {
      return {
        ...baseReport,
        provider: 'onnx',
        status: 'fallback',
        note: 'PIXEL_DETECTOR_MODEL_PATH is empty; fell back to local editing/compression indicators.',
      };
    }

    const { runOnnxImageClassifier } = await import('./onnxClassifier');
    const out = await runOnnxImageClassifier(buffer, {
      modelPath: this.modelPath || undefined,
      timeoutMs: config.pixelDetectorTimeoutMs,
      checkWatermark: false,
    });

    if (out.status !== 'ok' || out.calibratedProbability === null) {
      return {
        ...baseReport,
        provider: 'onnx',
        status: 'fallback',
        modelName: out.modelName,
        version: out.modelVersion,
        limits: [...out.limits, ...BASELINE_LIMITS.slice(0, 2)],
        note: out.status === 'unavailable' && this.modelPath ? `Model file not found at ${this.modelPath}. ${out.note}` : out.note,
      };
    }

    const pct = Math.round(out.calibratedProbability * 100);
    const bandLabel =
      out.band === 'likely_ai'
        ? out.advisoryOnly
          ? 'Elevated AI-pattern score (advisory only — editing/recompression indicators shown separately)'
          : 'Likely AI-generated patterns (probabilistic)'
        : out.band === 'inconclusive'
          ? 'Inconclusive (uncertain band 0.35–0.65)'
          : 'No strong AI-pattern evidence (NOT proof of authenticity)';

    return {
      ...baseReport,
      score: pct,
      label: bandLabel,
      provider: 'onnx',
      status: 'ok',
      modelName: out.modelName,
      version: out.modelVersion,
      limits: out.limits,
      note: out.note,
    };
  }
}

export function getConfiguredPixelDetector(): PixelDetector {
  if (config.pixelDetector === 'http') return new HttpPixelDetector();
  if (config.pixelDetector === 'onnx') return new OnnxPixelDetector();
  return new BaselinePixelDetector();
}

export async function runPixelAnalysisFromPath(
  filePath: string,
  mime: string,
  fileSizeBytes: number
): Promise<PixelAnalysisReport | null> {
  if (!SUPPORTED_PIXEL_MIMES.has(mime)) return null;

  if (fileSizeBytes > config.pixelDetectorMaxBytes) {
    return {
      score: null,
      label: 'Skipped (file exceeds pixel analysis size limit)',
      limits: BASELINE_LIMITS,
      modelName: 'MetaScope Baseline Pixel Indicators',
      version: '2.0.0',
      provider: 'baseline',
      status: 'skipped',
      indicators: {
        elaMean: null,
        elaMax: null,
        elaBlockVariance: null,
        doubleJpegSuspected: null,
        quantTableCount: null,
        noiseResidualStd: null,
        noiseBlockVariance: null,
        dctPeriodicityScore: null,
        blockinessRatio: null,
        elaLocalizationRatio: null,
        noiseLocalizationRatio: null,
        samplingMode: null,
      },
      note: `Skipped because file size exceeds PIXEL_DETECTOR_MAX_MB (${Math.round(config.pixelDetectorMaxBytes / (1024 * 1024))} MB).`,
    };
  }

  try {
    const buffer = await readFileRange(filePath, 0, fileSizeBytes);
    const detector = getConfiguredPixelDetector();
    return await detector.analyze(buffer, mime);
  } catch {
    return {
      score: null,
      label: 'Pixel analysis unavailable',
      limits: BASELINE_LIMITS,
      modelName: 'MetaScope Baseline Pixel Indicators',
      version: '2.0.0',
      provider: 'baseline',
      status: 'error',
      indicators: {
        elaMean: null,
        elaMax: null,
        elaBlockVariance: null,
        doubleJpegSuspected: null,
        quantTableCount: null,
        noiseResidualStd: null,
        noiseBlockVariance: null,
        dctPeriodicityScore: null,
        blockinessRatio: null,
        elaLocalizationRatio: null,
        noiseLocalizationRatio: null,
        samplingMode: null,
      },
      note: 'Unexpected error reading image for pixel analysis.',
    };
  }
}
