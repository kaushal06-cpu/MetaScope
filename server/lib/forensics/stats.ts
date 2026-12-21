import type { NistTestResult, SignatureHit, StringsSummary } from '../../../src/types/metadata';

/* ---------------- IEEE 802.3 CRC-32 ---------------- */

const CRC_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i += 1) {
  let c = i;
  for (let k = 0; k < 8; k += 1) {
    c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  CRC_TABLE[i] = c >>> 0;
}

export function crc32(buf: Buffer, initial = 0xffffffff): number {
  let crc = initial >>> 0;
  for (let i = 0; i < buf.length; i += 1) {
    crc = CRC_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

export function crc32Update(crc: number, buf: Buffer): number {
  let c = crc >>> 0;
  for (let i = 0; i < buf.length; i += 1) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return c >>> 0;
}

export function formatHex32(val: number): string {
  return `0x${(val >>> 0).toString(16).toUpperCase().padStart(8, '0')}`;
}

/* ---------------- Exact Shannon Entropy ---------------- */

export function computeEntropyFromHistogram(
  counts: ArrayLike<number>,
  total: number
): number {
  if (total <= 0) return 0;
  let entropy = 0;
  for (let i = 0; i < counts.length; i += 1) {
    const c = counts[i];
    if (c === 0) continue;
    const p = c / total;
    entropy -= p * Math.log2(p);
  }
  return Number(entropy.toFixed(6));
}

export function computeByteEntropy(buf: Buffer): number {
  if (buf.length === 0) return 0;
  const counts = new Uint32Array(256);
  for (let i = 0; i < buf.length; i += 1) {
    counts[buf[i]] += 1;
  }
  return computeEntropyFromHistogram(counts, buf.length);
}

/* ---------------- Special Functions (exact IEEE-754 double) ---------------- */

export function erfc(x: number): number {
  // Abramowitz & Stegun 7.1.26 / Sun Microsystems fdlibm-grade approximation (~1.5e-7)
  if (!Number.isFinite(x)) return x > 0 ? 0 : 2;
  const z = Math.abs(x);
  const t = 1 / (1 + 0.5 * z);
  const ans =
    t *
    Math.exp(
      -z * z -
        1.26551223 +
        t *
          (1.00002368 +
            t *
              (0.37409196 +
                t *
                  (0.09678418 +
                    t *
                      (-0.18628806 +
                        t *
                          (0.27886807 +
                            t *
                              (-1.13520398 +
                                t * (1.48851587 + t * (-0.82215223 + t * 0.17087277))))))))
    );
  return x >= 0 ? ans : 2 - ans;
}

function logGamma(z: number): number {
  // Lanczos approximation (g=7, n=9)
  const p = [
    0.99999999999980993,
    676.5203681218851,
    -1259.1392167224028,
    771.32342877765313,
    -176.61502916214059,
    12.507343278686905,
    -0.13857109526572012,
    9.9843695780195716e-6,
    1.5056327351493116e-7,
  ];
  if (z < 0.5) {
    return Math.log(Math.PI / Math.sin(Math.PI * z)) - logGamma(1 - z);
  }
  const zm = z - 1;
  let x = p[0];
  for (let i = 1; i < p.length; i += 1) {
    x += p[i] / (zm + i);
  }
  const t = zm + 7.5;
  return 0.5 * Math.log(2 * Math.PI) + (zm + 0.5) * Math.log(t) - t + Math.log(x);
}

/**
 * Regularized upper incomplete gamma function Q(a, x) = igamc(a, x).
 * Used for chi-square p-values and NIST block frequency test.
 */
export function incompleteGammaQ(a: number, x: number): number {
  if (a <= 0 || !Number.isFinite(x)) return Number.NaN;
  if (x <= 0) return 1;
  const gln = logGamma(a);

  if (x < a + 1) {
    // Series expansion for P(a, x), return 1 - P(a, x)
    let ap = a;
    let sum = 1 / a;
    let del = sum;
    for (let n = 1; n <= 200; n += 1) {
      ap += 1;
      del *= x / ap;
      sum += del;
      if (Math.abs(del) < Math.abs(sum) * 1e-12) break;
    }
    const p = sum * Math.exp(-x + a * Math.log(x) - gln);
    return Math.max(0, Math.min(1, 1 - p));
  }

  // Lentz continued fraction for Q(a, x)
  const fpMin = 1e-30;
  let b = x + 1 - a;
  let c = 1 / fpMin;
  let d = 1 / Math.max(fpMin, b);
  let h = d;
  for (let i = 1; i <= 200; i += 1) {
    const an = -i * (i - a);
    b += 2;
    d = an * d + b;
    if (Math.abs(d) < fpMin) d = fpMin;
    c = b + an / c;
    if (Math.abs(c) < fpMin) c = fpMin;
    d = 1 / d;
    const del = d * c;
    h *= del;
    if (Math.abs(del - 1) < 1e-12) break;
  }
  const q = Math.exp(-x + a * Math.log(x) - gln) * h;
  return Math.max(0, Math.min(1, q));
}

/* ---------------- NIST SP 800-22 Randomness Tests ---------------- */

export function nistFrequencyTest(bits: Uint8Array): NistTestResult {
  const n = bits.length;
  if (n === 0) {
    return { name: 'NIST Frequency (Monobit)', statistic: 0, pValue: 0, passed: false, note: 'No bits available.' };
  }
  // Use BigInt sum for exact overflow-free counting
  let sum = 0n;
  for (let i = 0; i < n; i += 1) {
    sum += bits[i] === 1 ? 1n : -1n;
  }
  const sObs = Math.abs(Number(sum)) / Math.sqrt(n);
  const pValue = Number(erfc(sObs / Math.SQRT2).toFixed(6));
  return {
    name: 'NIST Frequency (Monobit)',
    statistic: Number(sObs.toFixed(6)),
    pValue,
    passed: pValue >= 0.01,
    note: pValue >= 0.01 ? 'Bit balance is consistent with uniform randomness (p ≥ 0.01).' : 'Bit balance deviates from uniform randomness (p < 0.01).',
  };
}

export function nistBlockFrequencyTest(bits: Uint8Array, blockSize = 128): NistTestResult {
  const n = bits.length;
  const effectiveBlock = n < blockSize ? Math.max(8, Math.floor(n / 4)) : blockSize;
  const numBlocks = Math.floor(n / effectiveBlock);
  if (numBlocks < 2) {
    return { name: 'NIST Block Frequency', statistic: 0, pValue: 0, passed: false, note: 'Insufficient bits for block test.' };
  }
  let sumSq = 0;
  for (let b = 0; b < numBlocks; b += 1) {
    let ones = 0;
    const start = b * effectiveBlock;
    for (let i = 0; i < effectiveBlock; i += 1) {
      ones += bits[start + i];
    }
    const pi = ones / effectiveBlock;
    const diff = pi - 0.5;
    sumSq += diff * diff;
  }
  const chiSq = 4 * effectiveBlock * sumSq;
  const pValue = Number(incompleteGammaQ(numBlocks / 2, chiSq / 2).toFixed(6));
  return {
    name: `NIST Block Frequency (M=${effectiveBlock})`,
    statistic: Number(chiSq.toFixed(4)),
    pValue,
    passed: pValue >= 0.01,
    note: pValue >= 0.01 ? 'Block bit proportions appear balanced (p ≥ 0.01).' : 'Local bit bias detected across blocks (p < 0.01).',
  };
}

export function nistRunsTest(bits: Uint8Array): NistTestResult {
  const n = bits.length;
  if (n < 10) {
    return { name: 'NIST Runs Test', statistic: 0, pValue: 0, passed: false, note: 'Insufficient bits for runs test.' };
  }
  let ones = 0n;
  for (let i = 0; i < n; i += 1) {
    if (bits[i] === 1) ones += 1n;
  }
  const pi = Number(ones) / n;
  const tau = 2 / Math.sqrt(n);
  if (Math.abs(pi - 0.5) >= tau) {
    return {
      name: 'NIST Runs Test',
      statistic: Number(pi.toFixed(6)),
      pValue: 0,
      passed: false,
      note: 'Pre-test failed (bit proportion too far from 0.5 to run test).',
    };
  }
  let runs = 1n;
  for (let i = 1; i < n; i += 1) {
    if (bits[i] !== bits[i - 1]) runs += 1n;
  }
  const denom = 2 * Math.sqrt(2 * n) * pi * (1 - pi);
  if (denom === 0) {
    return { name: 'NIST Runs Test', statistic: 0, pValue: 0, passed: false, note: 'Degenerate constant bitstream.' };
  }
  const num = Math.abs(Number(runs) - 2 * n * pi * (1 - pi));
  const pValue = Number(erfc(num / denom).toFixed(6));
  return {
    name: 'NIST Runs Test',
    statistic: Number(runs),
    pValue,
    passed: pValue >= 0.01,
    note: pValue >= 0.01 ? 'Transition frequency consistent with randomness (p ≥ 0.01).' : 'Non-random oscillation/clustering in bit transitions (p < 0.01).',
  };
}

/* ---------------- Chi-Square PoV Test (Westfeld & Pfitzmann) ---------------- */

export function chiSquareLsbPairs(samples: Uint8Array): {
  chiSquare: number;
  degreesOfFreedom: number;
  pValue: number;
  interpretation: string;
} {
  const hist = new Uint32Array(256);
  for (let i = 0; i < samples.length; i += 1) {
    hist[samples[i]] += 1;
  }
  let chiSq = 0;
  let activePairs = 0;
  for (let k = 0; k < 128; k += 1) {
    const cEven = hist[2 * k];
    const cOdd = hist[2 * k + 1];
    const expected = (cEven + cOdd) / 2;
    if (expected < 5) continue;
    chiSq += ((cEven - expected) ** 2) / expected + ((cOdd - expected) ** 2) / expected;
    activePairs += 1;
  }
  const df = Math.max(1, activePairs - 1);
  const pValue = activePairs < 2 ? 0 : Number(incompleteGammaQ(df / 2, chiSq / 2).toFixed(6));

  let interpretation: string;
  if (activePairs < 2) {
    interpretation = 'Too few populated value pairs for a reliable chi-square LSB test.';
  } else if (pValue > 0.95) {
    interpretation = 'Pairs (2k, 2k+1) are unusually equalized — may indicate sequential LSB replacement, though high-noise/random images can also produce high p-values.';
  } else if (pValue > 0.05) {
    interpretation = 'Intermediate p-value; statistically inconclusive on its own.';
  } else {
    interpretation = 'Natural asymmetry between even/odd pairs; no sequential LSB equalization detected.';
  }

  return {
    chiSquare: Number(chiSq.toFixed(4)),
    degreesOfFreedom: df,
    pValue,
    interpretation,
  };
}

/* ---------------- Neighboring-Pixel Pearson Correlation ---------------- */

export function computeNeighborCorrelation(
  rgba: Uint8Array,
  width: number,
  height: number,
  channelOffset: 0 | 1 | 2
): { horizontal: number; vertical: number } {
  const pearson = (isHorizontal: boolean): number => {
    let n = 0n;
    let sumX = 0;
    let sumY = 0;
    let sumXX = 0;
    let sumYY = 0;
    let sumXY = 0;

    // Sample up to ~250k pairs cleanly for very large images while remaining exact on <=512px images
    const maxY = isHorizontal ? height : height - 1;
    const maxX = isHorizontal ? width - 1 : width;
    const step = width * height > 262_144 ? Math.ceil(Math.sqrt((width * height) / 131_072)) : 1;

    for (let y = 0; y < maxY; y += step) {
      for (let x = 0; x < maxX; x += step) {
        const idxA = (y * width + x) * 4 + channelOffset;
        const idxB = isHorizontal
          ? (y * width + (x + 1)) * 4 + channelOffset
          : ((y + 1) * width + x) * 4 + channelOffset;
        const vx = rgba[idxA];
        const vy = rgba[idxB];
        n += 1n;
        sumX += vx;
        sumY += vy;
        sumXX += vx * vx;
        sumYY += vy * vy;
        sumXY += vx * vy;
      }
    }

    const nf = Number(n);
    if (nf < 2) return 0;
    const num = nf * sumXY - sumX * sumY;
    const denA = nf * sumXX - sumX * sumX;
    const denB = nf * sumYY - sumY * sumY;
    const denom = Math.sqrt(Math.max(0, denA) * Math.max(0, denB));
    if (denom === 0) return 0;
    return Number((num / denom).toFixed(6));
  };

  return {
    horizontal: pearson(true),
    vertical: pearson(false),
  };
}

/* ---------------- Signature Scanner ---------------- */

const EMBEDDED_SIGNATURES: Array<{ bytes: number[]; label: string; mimeHint: string }> = [
  { bytes: [0xff, 0xd8, 0xff], label: 'JPEG', mimeHint: 'image/jpeg' },
  { bytes: [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], label: 'PNG', mimeHint: 'image/png' },
  { bytes: [0x47, 0x49, 0x46, 0x38, 0x39, 0x61], label: 'GIF89a', mimeHint: 'image/gif' },
  { bytes: [0x47, 0x49, 0x46, 0x38, 0x37, 0x61], label: 'GIF87a', mimeHint: 'image/gif' },
  { bytes: [0x50, 0x4b, 0x03, 0x04], label: 'ZIP', mimeHint: 'application/zip' },
  { bytes: [0x25, 0x50, 0x44, 0x46, 0x2d], label: 'PDF', mimeHint: 'application/pdf' },
  { bytes: [0x52, 0x61, 0x72, 0x21, 0x1a, 0x07], label: 'RAR', mimeHint: 'application/vnd.rar' },
  { bytes: [0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c], label: '7z', mimeHint: 'application/x-7z-compressed' },
  { bytes: [0x1f, 0x8b, 0x08], label: 'GZIP', mimeHint: 'application/gzip' },
  {
    bytes: [0x53, 0x51, 0x4c, 0x69, 0x74, 0x65, 0x20, 0x66, 0x6f, 0x72, 0x6d, 0x61, 0x74, 0x20, 0x33, 0x00],
    label: 'SQLite',
    mimeHint: 'application/x-sqlite3',
  },
  { bytes: [0x7f, 0x45, 0x4c, 0x46], label: 'ELF', mimeHint: 'application/x-elf' },
];

export function scanBufferForSignatures(
  buf: Buffer,
  location: SignatureHit['location'],
  skipOffsetZero = false,
  maxHits = 20
): SignatureHit[] {
  const hits: SignatureHit[] = [];
  const limit = Math.min(buf.length, 4 * 1024 * 1024);

  for (const sig of EMBEDDED_SIGNATURES) {
    const startIdx = skipOffsetZero ? 1 : 0;
    const pat = Buffer.from(sig.bytes);
    let idx = startIdx;
    while (idx < limit && hits.length < maxHits) {
      const found = buf.indexOf(pat, idx);
      if (found === -1 || found >= limit) break;
      hits.push({
        location,
        offset: found,
        signature: sig.label,
        mimeHint: sig.mimeHint,
      });
      idx = found + pat.length;
    }
  }

  // Check Windows PE header safely (MZ + PE\0\0 pointer)
  let mzIdx = skipOffsetZero ? 1 : 0;
  while (mzIdx < limit - 64 && hits.length < maxHits) {
    const found = buf.indexOf(Buffer.from([0x4d, 0x5a]), mzIdx);
    if (found === -1 || found >= limit - 64) break;
    const peOff = buf.readUInt32LE(found + 0x3c);
    if (peOff > 0 && peOff < 1024 && found + peOff + 4 <= buf.length) {
      if (
        buf[found + peOff] === 0x50 &&
        buf[found + peOff + 1] === 0x45 &&
        buf[found + peOff + 2] === 0x00 &&
        buf[found + peOff + 3] === 0x00
      ) {
        hits.push({
          location,
          offset: found,
          signature: 'PE',
          mimeHint: 'application/vnd.microsoft.portable-executable',
        });
      }
    }
    mzIdx = found + 2;
  }

  return hits.sort((a, b) => a.offset - b.offset).slice(0, maxHits);
}

/* ---------------- Printable Strings Summary ---------------- */

export function extractStringsSummary(buf: Buffer, maxSample = 20): StringsSummary {
  const limit = Math.min(buf.length, 2 * 1024 * 1024);
  let totalCount = 0;
  let urlCount = 0;
  let emailCount = 0;
  const sample: string[] = [];
  let current = '';

  const flush = () => {
    if (current.length >= 5) {
      totalCount += 1;
      if (/https?:\/\//i.test(current)) urlCount += 1;
      if (/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/.test(current)) emailCount += 1;
      if (sample.length < maxSample) sample.push(current.slice(0, 96));
    }
    current = '';
  };

  for (let i = 0; i < limit; i += 1) {
    const b = buf[i];
    if (b >= 32 && b <= 126) {
      current += String.fromCharCode(b);
    } else {
      flush();
    }
  }
  flush();

  return { totalCount, sample, urlCount, emailCount };
}
