import fs from 'node:fs/promises';
import { config } from '../config';
import { computeByteEntropy } from './forensics/stats';

export interface SampleBlock {
  offsetBytes: number;
  lengthBytes: number;
  entropy: number;
  label: string;
  buffer: Buffer;
}

export interface SampledFileView {
  fileSizeBytes: number;
  mode: 'full' | 'sampled';
  combinedBuffer: Buffer;
  blocks: SampleBlock[];
  entropyMap: Array<{ offsetBytes: number; lengthBytes: number; entropy: number; label: string }>;
  overallEntropy: number;
}

/**
 * Reads a bounded slice from a file handle at an arbitrary byte offset (supports >4 GB / 100 GB files).
 * Never loads the entire file into memory.
 */
export async function readFileRange(filePath: string, offset: number, length: number): Promise<Buffer> {
  if (length <= 0) return Buffer.alloc(0);
  const fh = await fs.open(filePath, 'r');
  try {
    const stat = await fh.stat();
    if (offset >= stat.size) return Buffer.alloc(0);
    const safeLen = Math.min(length, stat.size - offset);
    const buf = Buffer.allocUnsafe(safeLen);
    let totalRead = 0;
    while (totalRead < safeLen) {
      const { bytesRead } = await fh.read(buf, totalRead, safeLen - totalRead, offset + totalRead);
      if (bytesRead === 0) break;
      totalRead += bytesRead;
    }
    return totalRead === buf.length ? buf : buf.subarray(0, totalRead);
  } finally {
    await fh.close();
  }
}

/**
 * Reads head, tail, and N evenly spaced blocks for large files (> threshold), keeping RSS strictly bounded.
 * For files <= threshold (default 32 MB), reads the full file once.
 */
export async function readBoundedForensicSample(
  filePath: string,
  fileSizeBytes: number,
  options?: {
    fullThresholdBytes?: number;
    blockBytes?: number;
    blockCount?: number;
  }
): Promise<SampledFileView> {
  const fullThreshold = options?.fullThresholdBytes ?? config.largeFileSampleThresholdBytes;
  const blockSize = options?.blockBytes ?? config.sampleBlockBytes;
  const blockCount = options?.blockCount ?? config.sampleBlockCount;

  if (fileSizeBytes <= fullThreshold) {
    const buf = await readFileRange(filePath, 0, fileSizeBytes);
    const mapSegments = Math.min(8, Math.max(1, Math.ceil(buf.length / Math.max(1, Math.floor(buf.length / 8)))));
    const segLen = Math.max(1, Math.floor(buf.length / mapSegments));
    const blocks: SampleBlock[] = [];
    for (let i = 0; i < mapSegments && i * segLen < buf.length; i += 1) {
      const start = i * segLen;
      const end = i === mapSegments - 1 ? buf.length : Math.min(buf.length, start + segLen);
      const slice = buf.subarray(start, end);
      blocks.push({
        offsetBytes: start,
        lengthBytes: slice.length,
        entropy: computeByteEntropy(slice),
        label: i === 0 ? 'Header' : i === mapSegments - 1 ? 'Tail' : `Segment ${i + 1}`,
        buffer: slice,
      });
    }
    return {
      fileSizeBytes,
      mode: 'full',
      combinedBuffer: buf,
      blocks,
      entropyMap: blocks.map(({ offsetBytes, lengthBytes, entropy, label }) => ({
        offsetBytes,
        lengthBytes,
        entropy,
        label,
      })),
      overallEntropy: computeByteEntropy(buf),
    };
  }

  // Large file sampled mode: head + evenly spaced interior blocks + tail
  const offsets: Array<{ offset: number; label: string }> = [];
  offsets.push({ offset: 0, label: 'Header' });
  const innerCount = Math.max(2, blockCount - 2);
  const usableSpan = Math.max(0, fileSizeBytes - blockSize);
  for (let i = 1; i <= innerCount; i += 1) {
    const frac = i / (innerCount + 1);
    const off = Math.floor(usableSpan * frac);
    offsets.push({ offset: off, label: `Sample ${Math.round(frac * 100)}%` });
  }
  const tailOffset = Math.max(0, fileSizeBytes - blockSize);
  offsets.push({ offset: tailOffset, label: 'Tail' });

  const fh = await fs.open(filePath, 'r');
  const blocks: SampleBlock[] = [];
  const sampleChunks: Buffer[] = [];
  try {
    for (const entry of offsets) {
      const safeLen = Math.min(blockSize, Math.max(0, fileSizeBytes - entry.offset));
      if (safeLen <= 0) continue;
      const buf = Buffer.allocUnsafe(safeLen);
      let read = 0;
      while (read < safeLen) {
        const { bytesRead } = await fh.read(buf, read, safeLen - read, entry.offset + read);
        if (bytesRead === 0) break;
        read += bytesRead;
      }
      const slice = read === buf.length ? buf : buf.subarray(0, read);
      const entropy = computeByteEntropy(slice);
      blocks.push({
        offsetBytes: entry.offset,
        lengthBytes: slice.length,
        entropy,
        label: entry.label,
        buffer: slice,
      });
      sampleChunks.push(slice);
    }
  } finally {
    await fh.close();
  }

  const combinedBuffer = Buffer.concat(sampleChunks);
  const overallEntropy = computeByteEntropy(combinedBuffer);

  return {
    fileSizeBytes,
    mode: 'sampled',
    combinedBuffer,
    blocks,
    entropyMap: blocks.map(({ offsetBytes, lengthBytes, entropy, label }) => ({
      offsetBytes,
      lengthBytes,
      entropy,
      label,
    })),
    overallEntropy,
  };
}

/**
 * Streams a file completely in bounded chunks to compute true full-file entropy
 * without loading the file into RAM. Respects AbortSignal for cancellation.
 */
export async function computeStreamingEntropy(
  filePath: string,
  options?: {
    totalBytes?: number;
    signal?: AbortSignal;
    onProgress?: (percent: number, bytesRead: number) => void;
    chunkSize?: number;
  }
): Promise<{ entropy: number; bytesScanned: number; cancelled: boolean }> {
  const chunkSize = options?.chunkSize ?? 1024 * 1024;
  const counts = new Float64Array(256);
  let bytesScanned = 0;
  let lastPct = -1;
  const fh = await fs.open(filePath, 'r');
  try {
    const buf = Buffer.allocUnsafe(chunkSize);
    while (true) {
      if (options?.signal?.aborted) {
        return { entropy: 0, bytesScanned, cancelled: true };
      }
      const { bytesRead } = await fh.read(buf, 0, chunkSize, bytesScanned);
      if (bytesRead === 0) break;
      for (let i = 0; i < bytesRead; i += 1) {
        counts[buf[i]] += 1;
      }
      bytesScanned += bytesRead;
      if (options?.totalBytes && options.totalBytes > 0 && options.onProgress) {
        const pct = Math.min(100, Math.round((bytesScanned / options.totalBytes) * 100));
        if (pct !== lastPct) {
          lastPct = pct;
          options.onProgress(pct, bytesScanned);
        }
      }
    }
  } finally {
    await fh.close();
  }

  if (bytesScanned === 0) return { entropy: 0, bytesScanned: 0, cancelled: false };
  let entropy = 0;
  for (let i = 0; i < 256; i += 1) {
    if (counts[i] > 0) {
      const p = counts[i] / bytesScanned;
      entropy -= p * Math.log2(p);
    }
  }
  return { entropy: Number(entropy.toFixed(4)), bytesScanned, cancelled: false };
}
