import zlib from 'node:zlib';
import type {
  BitPlaneInfo,
  ColorChannelStats,
  LsbChannelSummary,
  PngChunkDetail,
  PngForensicsData,
  SignatureHit,
} from '../../../src/types/metadata';
import {
  chiSquareLsbPairs,
  computeByteEntropy,
  computeEntropyFromHistogram,
  computeNeighborCorrelation,
  crc32,
  extractStringsSummary,
  formatHex32,
  nistBlockFrequencyTest,
  nistFrequencyTest,
  nistRunsTest,
  scanBufferForSignatures,
} from './stats';

const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const MAX_DECOMPRESS_BYTES = 128 * 1024 * 1024;
const MAX_DECODE_PIXELS = 4_000_000;

const COLOR_TYPE_NAMES: Record<number, { name: string; channels: number; alpha: boolean }> = {
  0: { name: 'Grayscale', channels: 1, alpha: false },
  2: { name: 'Truecolor (RGB)', channels: 3, alpha: false },
  3: { name: 'Indexed-color (Palette)', channels: 1, alpha: false },
  4: { name: 'Grayscale + Alpha', channels: 2, alpha: true },
  6: { name: 'Truecolor + Alpha (RGBA)', channels: 4, alpha: true },
};

const INTERLACE_NAMES: Record<number, string> = {
  0: 'None (standard scanline)',
  1: 'Adam7 (interlaced)',
};

function gcd(a: number, b: number): number {
  let x = Math.abs(a);
  let y = Math.abs(b);
  while (y !== 0) {
    const t = x % y;
    x = y;
    y = t;
  }
  return x || 1;
}

function paethPredictor(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

function makePngChunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const body = Buffer.concat([typeBuf, data]);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([len, body, crcBuf]);
}

/**
 * Encodes a 1-bit-per-pixel plane into a tiny grayscale PNG data URL (scaled down to <= 96px max dim).
 */
function encodeBitPlanePng(
  rgba: Uint8Array,
  width: number,
  height: number,
  channelIdx: 0 | 1 | 2,
  bit: number
): string | null {
  try {
    const maxDim = 96;
    const scale = Math.max(1, Math.ceil(Math.max(width, height) / maxDim));
    const pw = Math.max(1, Math.ceil(width / scale));
    const ph = Math.max(1, Math.ceil(height / scale));
    const raw = Buffer.alloc(ph * (1 + pw));

    for (let py = 0; py < ph; py += 1) {
      const sy = Math.min(height - 1, py * scale);
      const rowOff = py * (1 + pw);
      raw[rowOff] = 0; // Filter None
      for (let px = 0; px < pw; px += 1) {
        const sx = Math.min(width - 1, px * scale);
        const val = rgba[(sy * width + sx) * 4 + channelIdx];
        raw[rowOff + 1 + px] = ((val >> bit) & 1) === 1 ? 255 : 0;
      }
    }

    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(pw, 0);
    ihdr.writeUInt32BE(ph, 4);
    ihdr[8] = 8; // bit depth
    ihdr[9] = 0; // grayscale
    ihdr[10] = 0;
    ihdr[11] = 0;
    ihdr[12] = 0;

    const idat = zlib.deflateSync(raw, { level: 6 });
    const png = Buffer.concat([
      PNG_SIG,
      makePngChunk('IHDR', ihdr),
      makePngChunk('IDAT', idat),
      makePngChunk('IEND', Buffer.alloc(0)),
    ]);
    return `data:image/png;base64,${png.toString('base64')}`;
  } catch {
    return null;
  }
}

function unfilterScanlines(
  decompressed: Buffer,
  width: number,
  height: number,
  bpp: number,
  stride: number
): Buffer {
  const out = Buffer.alloc(height * stride);
  let srcOff = 0;
  for (let y = 0; y < height; y += 1) {
    const filter = decompressed[srcOff];
    srcOff += 1;
    const dstRow = y * stride;
    const prevRow = (y - 1) * stride;

    for (let x = 0; x < stride; x += 1) {
      const raw = decompressed[srcOff + x] ?? 0;
      const a = x >= bpp ? out[dstRow + x - bpp] : 0;
      const b = y > 0 ? out[prevRow + x] : 0;
      const c = y > 0 && x >= bpp ? out[prevRow + x - bpp] : 0;
      let val = raw;
      if (filter === 1) val = (raw + a) & 0xff;
      else if (filter === 2) val = (raw + b) & 0xff;
      else if (filter === 3) val = (raw + Math.floor((a + b) / 2)) & 0xff;
      else if (filter === 4) val = (raw + paethPredictor(a, b, c)) & 0xff;
      out[dstRow + x] = val;
    }
    srcOff += stride;
  }
  return out;
}

function decodeToRgba(
  unfiltered: Buffer,
  width: number,
  height: number,
  bitDepth: number,
  colorType: number,
  palette: Buffer | null,
  trns: Buffer | null
): Uint8Array {
  const rgba = new Uint8Array(width * height * 4);
  const scale16 = (hi: number) => hi; // Top 8 bits represent [0..255] faithfully for 16-bit samples

  const readSample = (rowOff: number, bitOffset: number): number => {
    const byteIdx = rowOff + (bitOffset >> 3);
    const shift = 8 - bitDepth - (bitOffset & 7);
    const mask = (1 << bitDepth) - 1;
    return (unfiltered[byteIdx] >> shift) & mask;
  };

  for (let y = 0; y < height; y += 1) {
    const bytesPerPixel =
      colorType === 0
        ? (bitDepth / 8)
        : colorType === 2
          ? (3 * bitDepth) / 8
          : colorType === 3
            ? bitDepth / 8
            : colorType === 4
              ? (2 * bitDepth) / 8
              : (4 * bitDepth) / 8;
    const stride = Math.ceil(width * bytesPerPixel);
    const rowOff = y * stride;

    for (let x = 0; x < width; x += 1) {
      const di = (y * width + x) * 4;
      if (colorType === 6 && bitDepth === 8) {
        const si = rowOff + x * 4;
        rgba[di] = unfiltered[si];
        rgba[di + 1] = unfiltered[si + 1];
        rgba[di + 2] = unfiltered[si + 2];
        rgba[di + 3] = unfiltered[si + 3];
      } else if (colorType === 6 && bitDepth === 16) {
        const si = rowOff + x * 8;
        rgba[di] = scale16(unfiltered[si]);
        rgba[di + 1] = scale16(unfiltered[si + 2]);
        rgba[di + 2] = scale16(unfiltered[si + 4]);
        rgba[di + 3] = scale16(unfiltered[si + 6]);
      } else if (colorType === 2 && bitDepth === 8) {
        const si = rowOff + x * 3;
        rgba[di] = unfiltered[si];
        rgba[di + 1] = unfiltered[si + 1];
        rgba[di + 2] = unfiltered[si + 2];
        rgba[di + 3] = 255;
      } else if (colorType === 2 && bitDepth === 16) {
        const si = rowOff + x * 6;
        rgba[di] = scale16(unfiltered[si]);
        rgba[di + 1] = scale16(unfiltered[si + 2]);
        rgba[di + 2] = scale16(unfiltered[si + 4]);
        rgba[di + 3] = 255;
      } else if (colorType === 4 && bitDepth === 8) {
        const si = rowOff + x * 2;
        const g = unfiltered[si];
        rgba[di] = g;
        rgba[di + 1] = g;
        rgba[di + 2] = g;
        rgba[di + 3] = unfiltered[si + 1];
      } else if (colorType === 4 && bitDepth === 16) {
        const si = rowOff + x * 4;
        const g = scale16(unfiltered[si]);
        rgba[di] = g;
        rgba[di + 1] = g;
        rgba[di + 2] = g;
        rgba[di + 3] = scale16(unfiltered[si + 2]);
      } else if (colorType === 0) {
        const maxV = (1 << bitDepth) - 1;
        const raw = bitDepth === 16 ? unfiltered[rowOff + x * 2] : readSample(rowOff, x * bitDepth);
        const g = bitDepth === 16 ? raw : Math.round((raw / maxV) * 255);
        rgba[di] = g;
        rgba[di + 1] = g;
        rgba[di + 2] = g;
        rgba[di + 3] = 255;
      } else if (colorType === 3) {
        const idx = readSample(rowOff, x * bitDepth);
        if (palette && idx * 3 + 2 < palette.length) {
          rgba[di] = palette[idx * 3];
          rgba[di + 1] = palette[idx * 3 + 1];
          rgba[di + 2] = palette[idx * 3 + 2];
          rgba[di + 3] = trns && idx < trns.length ? trns[idx] : 255;
        } else {
          rgba[di + 3] = 255;
        }
      }
    }
  }

  return rgba;
}

function packBitsToBytes(bits: Uint8Array): Buffer {
  const byteCount = Math.floor(bits.length / 8);
  const out = Buffer.alloc(byteCount);
  for (let i = 0; i < byteCount; i += 1) {
    let val = 0;
    const base = i * 8;
    for (let b = 0; b < 8; b += 1) {
      val = (val << 1) | (bits[base + b] & 1);
    }
    out[i] = val;
  }
  return out;
}

function buildChannelStats(
  channel: 'R' | 'G' | 'B' | 'A',
  values: Uint8Array
): ColorChannelStats {
  const n = values.length;
  const hist = new Uint32Array(256);
  let min = 255;
  let max = 0;
  let sum = 0n;
  let sumSq = 0n;

  for (let i = 0; i < n; i += 1) {
    const v = values[i];
    hist[v] += 1;
    if (v < min) min = v;
    if (v > max) max = v;
    const vb = BigInt(v);
    sum += vb;
    sumSq += vb * vb;
  }

  const mean = n > 0 ? Number(sum) / n : 0;
  const variance = n > 0 ? Math.max(0, Number(sumSq) / n - mean * mean) : 0;

  return {
    channel,
    min: n > 0 ? min : 0,
    max: n > 0 ? max : 0,
    mean: Number(mean.toFixed(6)),
    stdDev: Number(Math.sqrt(variance).toFixed(6)),
    entropy: computeEntropyFromHistogram(hist, n),
    histogram: Array.from(hist),
  };
}

export function analyzePngForensics(buf: Buffer): PngForensicsData {
  const signatureValid = buf.length >= 8 && buf.subarray(0, 8).equals(PNG_SIG);
  const chunks: PngChunkDetail[] = [];
  const idatBuffers: Buffer[] = [];
  const idatSizes: number[] = [];
  const ancillaryChunks: PngForensicsData['ancillaryChunks'] = [];

  let ihdr: PngForensicsData['ihdr'] = null;
  let palette: Buffer | null = null;
  let trns: Buffer | null = null;
  let iendOffset: number | null = null;
  let crcErrors = 0;
  let dpiX: number | null = null;
  let dpiY: number | null = null;
  let gamma: number | null = null;
  let iccProfileName: string | null = null;
  let isAnimated = false;
  let animationFrames: number | null = null;
  let hasEmbeddedThumbnail = false;

  let offset = signatureValid ? 8 : 0;
  while (offset + 12 <= buf.length && chunks.length < 5000) {
    const length = buf.readUInt32BE(offset);
    if (offset + 12 + length > buf.length) {
      chunks.push({
        offset,
        length,
        type: 'TRUNC',
        crcExpectedHex: '—',
        crcActualHex: '—',
        crcValid: false,
        critical: true,
        detail: `Truncated chunk extends beyond EOF (${buf.length - offset} bytes left).`,
      });
      crcErrors += 1;
      break;
    }

    const type = buf.subarray(offset + 4, offset + 8).toString('latin1');
    const data = buf.subarray(offset + 8, offset + 8 + length);
    const storedCrc = buf.readUInt32BE(offset + 8 + length);
    const computedCrc = crc32(buf.subarray(offset + 4, offset + 8 + length));
    const crcValid = storedCrc === computedCrc;
    if (!crcValid) crcErrors += 1;

    const firstChar = type.charCodeAt(0);
    const critical = firstChar >= 65 && firstChar <= 90;
    let detail: string | undefined;

    if (type === 'IHDR' && data.length === 13) {
      const width = data.readUInt32BE(0);
      const height = data.readUInt32BE(4);
      const bitDepth = data[8];
      const colorType = data[9];
      const compression = data[10];
      const filter = data[11];
      const interlace = data[12];
      const ctInfo = COLOR_TYPE_NAMES[colorType] ?? { name: `Unknown (${colorType})`, channels: 1, alpha: false };
      ihdr = {
        width,
        height,
        bitDepth,
        colorType,
        colorTypeName: ctInfo.name,
        compression,
        filter,
        interlace,
        interlaceName: INTERLACE_NAMES[interlace] ?? `Unknown (${interlace})`,
      };
      detail = `${width}×${height}, ${bitDepth}-bit ${ctInfo.name}`;
    } else if (type === 'IDAT') {
      idatBuffers.push(data);
      idatSizes.push(length);
      detail = `Compressed image data chunk #${idatSizes.length}`;
    } else if (type === 'PLTE') {
      palette = data;
      detail = `${Math.floor(data.length / 3)} palette entries`;
    } else if (type === 'tRNS') {
      trns = data;
      detail = `Transparency definitions (${length} B)`;
    } else if (type === 'pHYs' && data.length === 9) {
      const ppuX = data.readUInt32BE(0);
      const ppuY = data.readUInt32BE(4);
      const unit = data[8];
      if (unit === 1) {
        dpiX = Number((ppuX * 0.0254).toFixed(2));
        dpiY = Number((ppuY * 0.0254).toFixed(2));
        detail = `${dpiX} × ${dpiY} DPI (${ppuX}×${ppuY} px/m)`;
      } else {
        detail = `Aspect ratio ${ppuX}:${ppuY} (unknown unit)`;
      }
      ancillaryChunks.push({ type, offset, length, summary: detail });
    } else if (type === 'gAMA' && data.length === 4) {
      gamma = Number((data.readUInt32BE(0) / 100000).toFixed(5));
      detail = `Gamma ${gamma}`;
      ancillaryChunks.push({ type, offset, length, summary: detail });
    } else if (type === 'sRGB' && data.length >= 1) {
      const intents = ['Perceptual', 'Relative colorimetric', 'Saturation', 'Absolute colorimetric'];
      detail = `Rendering intent: ${intents[data[0]] ?? data[0]}`;
      ancillaryChunks.push({ type, offset, length, summary: detail });
    } else if (type === 'cHRM' && data.length === 32) {
      detail = 'Primary chromaticities and white point';
      ancillaryChunks.push({ type, offset, length, summary: detail });
    } else if (type === 'iCCP') {
      const nul = data.indexOf(0);
      iccProfileName = nul > 0 ? data.subarray(0, nul).toString('latin1') : 'Embedded ICC Profile';
      detail = `ICC profile: ${iccProfileName}`;
      ancillaryChunks.push({ type, offset, length, summary: detail });
    } else if (type === 'tEXt' || type === 'zTXt' || type === 'iTXt') {
      const nul = data.indexOf(0);
      const key = nul > 0 ? data.subarray(0, nul).toString('latin1') : 'text';
      const isAuthAiKey = /^(?:parameters|prompt|workflow|comfyui|invokeai_metadata|sd-metadata)$/i.test(key);
      const maxPreview = isAuthAiKey ? 1024 : 80;
      const valPreview =
        type === 'tEXt' && nul > 0
          ? data.subarray(nul + 1, Math.min(data.length, nul + maxPreview)).toString('latin1')
          : `${length} bytes`;
      detail = `${type} "${key}": ${valPreview}`;
      ancillaryChunks.push({ type, offset, length, summary: detail });
    } else if (type === 'eXIf') {
      detail = `Embedded EXIF block (${length} B)`;
      if (length > 512) hasEmbeddedThumbnail = true;
      ancillaryChunks.push({ type, offset, length, summary: detail });
    } else if (type === 'tIME' && data.length === 7) {
      const yr = data.readUInt16BE(0);
      const mo = String(data[2]).padStart(2, '0');
      const dy = String(data[3]).padStart(2, '0');
      const hr = String(data[4]).padStart(2, '0');
      const mi = String(data[5]).padStart(2, '0');
      const sc = String(data[6]).padStart(2, '0');
      detail = `${yr}-${mo}-${dy} ${hr}:${mi}:${sc} UTC`;
      ancillaryChunks.push({ type, offset, length, summary: detail });
    } else if (type === 'acTL' && data.length === 8) {
      isAnimated = true;
      animationFrames = data.readUInt32BE(0);
      detail = `APNG animation (${animationFrames} frames)`;
      ancillaryChunks.push({ type, offset, length, summary: detail });
    } else if (!critical && type !== 'IEND') {
      detail = `Ancillary/unknown chunk (${length} B)`;
      ancillaryChunks.push({ type, offset, length, summary: detail });
    }

    chunks.push({
      offset,
      length,
      type,
      crcExpectedHex: formatHex32(storedCrc),
      crcActualHex: formatHex32(computedCrc),
      crcValid,
      critical,
      detail,
    });

    offset += 12 + length;
    if (type === 'IEND') {
      iendOffset = offset;
      break;
    }
  }

  const trailingBytesCount = iendOffset !== null && buf.length > iendOffset ? buf.length - iendOffset : 0;
  const trailingBytesPreviewHex =
    trailingBytesCount > 0 && iendOffset !== null
      ? buf
          .subarray(iendOffset, Math.min(buf.length, iendOffset + 32))
          .toString('hex')
          .toUpperCase()
          .replace(/(..)/g, '$1 ')
          .trim()
      : null;

  const compressedIdatBytes = idatSizes.reduce((a, b) => a + b, 0);
  const wholeFileEntropy = computeByteEntropy(buf);

  const width = ihdr?.width ?? 0;
  const height = ihdr?.height ?? 0;
  const totalPixels = width * height;
  const g = width > 0 && height > 0 ? gcd(width, height) : 1;
  const aspectRatio = width > 0 && height > 0 ? `${width / g}:${height / g}` : null;
  const ctMeta = ihdr ? COLOR_TYPE_NAMES[ihdr.colorType] : null;
  const hasTransparencyFlag = Boolean(ctMeta?.alpha || trns);

  const signatureHits: SignatureHit[] = [
    ...scanBufferForSignatures(buf, 'file', true, 12),
  ];

  // Decode pixel buffer when feasible (standard non-interlaced PNG within safety limit)
  let decoded = false;
  let decodeNote: string | undefined;
  let decompressedBytes: number | null = null;
  let compressionRatio: number | null = null;
  let uniqueRgbaCount: number | null = null;
  let alphaMin: number | null = null;
  let alphaMax: number | null = null;
  let fullyOpaquePixels: number | null = null;
  let fullyTransparentPixels: number | null = null;
  let channelsStats: ColorChannelStats[] = [];
  let combinedRgbEntropy: number | null = null;
  let perChannelEntropy: PngForensicsData['entropy']['perChannel'] = { R: null, G: null, B: null, A: null };
  const lsbExtraction: LsbChannelSummary[] = [];
  const bitPlanes: BitPlaneInfo[] = [];
  let chiSquare: PngForensicsData['chiSquare'] = null;
  let nistTests: PngForensicsData['nistTests'] = [];
  let neighborCorrelation: PngForensicsData['neighborCorrelation'] = null;

  if (ihdr && idatBuffers.length > 0 && totalPixels > 0 && totalPixels <= MAX_DECODE_PIXELS && ihdr.interlace === 0) {
    try {
      const joinedIdat = Buffer.concat(idatBuffers);
      const decompressed = zlib.inflateSync(joinedIdat, { maxOutputLength: MAX_DECOMPRESS_BYTES });
      decompressedBytes = decompressed.length;
      compressionRatio =
        compressedIdatBytes > 0 ? Number((decompressedBytes / compressedIdatBytes).toFixed(4)) : null;

      signatureHits.push(...scanBufferForSignatures(decompressed, 'decompressed', false, 8));

      const rawChannels = ctMeta?.channels ?? 3;
      const bpp = Math.max(1, Math.ceil((rawChannels * ihdr.bitDepth) / 8));
      const stride = Math.ceil((width * rawChannels * ihdr.bitDepth) / 8);

      if (decompressed.length >= height * (1 + stride)) {
        const unfiltered = unfilterScanlines(decompressed, width, height, bpp, stride);
        const rgba = decodeToRgba(unfiltered, width, height, ihdr.bitDepth, ihdr.colorType, palette, trns);
        decoded = true;

        const rVals = new Uint8Array(totalPixels);
        const gVals = new Uint8Array(totalPixels);
        const bVals = new Uint8Array(totalPixels);
        const aVals = new Uint8Array(totalPixels);
        const uniqueSet = totalPixels <= 250_000 ? new Set<number>() : null;
        let aMin = 255;
        let aMax = 0;
        let opaqueCount = 0;
        let transpCount = 0;

        for (let i = 0; i < totalPixels; i += 1) {
          const idx = i * 4;
          const r = rgba[idx];
          const gr = rgba[idx + 1];
          const b = rgba[idx + 2];
          const a = rgba[idx + 3];
          rVals[i] = r;
          gVals[i] = gr;
          bVals[i] = b;
          aVals[i] = a;
          if (a < aMin) aMin = a;
          if (a > aMax) aMax = a;
          if (a === 255) opaqueCount += 1;
          if (a === 0) transpCount += 1;
          if (uniqueSet) {
            uniqueSet.add((((r << 24) >>> 0) + (gr << 16) + (b << 8) + a) >>> 0);
          }
        }

        uniqueRgbaCount = uniqueSet ? uniqueSet.size : null;
        alphaMin = aMin;
        alphaMax = aMax;
        fullyOpaquePixels = opaqueCount;
        fullyTransparentPixels = transpCount;

        const rStats = buildChannelStats('R', rVals);
        const gStats = buildChannelStats('G', gVals);
        const bStats = buildChannelStats('B', bVals);
        const aStats = buildChannelStats('A', aVals);
        channelsStats = [rStats, gStats, bStats, aStats];

        // Combined RGB entropy
        const combinedHist = new Uint32Array(256);
        for (let i = 0; i < 256; i += 1) {
          combinedHist[i] = rStats.histogram[i] + gStats.histogram[i] + bStats.histogram[i];
        }
        combinedRgbEntropy = computeEntropyFromHistogram(combinedHist, totalPixels * 3);
        perChannelEntropy = {
          R: rStats.entropy,
          G: gStats.entropy,
          B: bStats.entropy,
          A: aStats.entropy,
        };

        // LSB extraction per channel (exact bit counting with BigInt)
        const channelArrays: Array<['R' | 'G' | 'B', Uint8Array, 0 | 1 | 2]> = [
          ['R', rVals, 0],
          ['G', gVals, 1],
          ['B', bVals, 2],
        ];
        const rgbLsbBits = new Uint8Array(Math.min(totalPixels * 3, 65_536));
        let rgbCursor = 0;

        for (const [chName, vals, chIdx] of channelArrays) {
          const bits = new Uint8Array(totalPixels);
          let ones = 0n;
          for (let i = 0; i < totalPixels; i += 1) {
            const bit = vals[i] & 1;
            bits[i] = bit;
            if (bit === 1) ones += 1n;
            if (rgbCursor < rgbLsbBits.length) {
              rgbLsbBits[rgbCursor] = bit;
              rgbCursor += 1;
            }
          }
          const packed = packBitsToBytes(bits);
          const onesPct = Number(((Number(ones) / totalPixels) * 100).toFixed(4));
          lsbExtraction.push({
            channel: chName,
            bytesExtracted: packed.length,
            zerosPercent: Number((100 - onesPct).toFixed(4)),
            onesPercent: onesPct,
            entropy: computeByteEntropy(packed),
          });
          signatureHits.push(
            ...scanBufferForSignatures(packed, `lsb-${chName}` as SignatureHit['location'], false, 4)
          );

          // Generate all 8 bit planes for this channel (24 total across R, G, B)
          for (let bit = 0; bit < 8; bit += 1) {
            let planeOnes = 0n;
            for (let i = 0; i < totalPixels; i += 1) {
              if (((vals[i] >> bit) & 1) === 1) planeOnes += 1n;
            }
            bitPlanes.push({
              channel: chName,
              bit,
              onesPercent: Number(((Number(planeOnes) / totalPixels) * 100).toFixed(3)),
              previewDataUrl: encodeBitPlanePng(rgba, width, height, chIdx, bit),
            });
          }
        }

        // Combined RGB LSB stream signature check + NIST test suite
        const rgbPacked = packBitsToBytes(rgbLsbBits.subarray(0, rgbCursor));
        signatureHits.push(...scanBufferForSignatures(rgbPacked, 'lsb-RGB', false, 4));

        // Sample up to 64,000 bits from R LSB for NIST tests
        const sampleLen = Math.min(totalPixels, 64_000);
        const rLsbSample = new Uint8Array(sampleLen);
        for (let i = 0; i < sampleLen; i += 1) rLsbSample[i] = rVals[i] & 1;

        chiSquare = chiSquareLsbPairs(rVals);
        nistTests = [
          nistFrequencyTest(rLsbSample),
          nistBlockFrequencyTest(rLsbSample, 128),
          nistRunsTest(rLsbSample),
        ];

        const corrR = computeNeighborCorrelation(rgba, width, height, 0);
        const corrG = computeNeighborCorrelation(rgba, width, height, 1);
        const corrB = computeNeighborCorrelation(rgba, width, height, 2);
        neighborCorrelation = {
          horizontalR: corrR.horizontal,
          verticalR: corrR.vertical,
          horizontalG: corrG.horizontal,
          verticalG: corrG.vertical,
          horizontalB: corrB.horizontal,
          verticalB: corrB.vertical,
        };
      } else {
        decodeNote = 'Decompressed IDAT stream is shorter than expected for IHDR dimensions.';
      }
    } catch (err) {
      decodeNote = err instanceof Error ? err.message : 'Unable to inflate PNG IDAT stream.';
    }
  } else if (ihdr?.interlace === 1) {
    decodeNote = 'Adam7 interlaced PNG: structure and chunk CRCs verified; scanline pixel stats skipped.';
  } else if (totalPixels > MAX_DECODE_PIXELS) {
    decodeNote = `Image exceeds ${MAX_DECODE_PIXELS.toLocaleString()} pixel decode safety limit; structure and chunk CRCs verified.`;
  }

  return {
    signatureValid,
    ihdr,
    chunks,
    idatCount: idatSizes.length,
    idatSizes,
    iendOffset,
    trailingBytesCount,
    trailingBytesPreviewHex,
    ancillaryChunks,
    crcErrors,
    imageFacts: {
      aspectRatio,
      totalPixels,
      colorMode: ctMeta?.name ?? 'Unknown',
      channels: ctMeta?.channels ?? 0,
      hasTransparency: hasTransparencyFlag,
      isAnimated,
      animationFrames,
      fileSizeBytes: buf.length,
      fileSizeKb: Number((buf.length / 1024).toFixed(2)),
      dpiX,
      dpiY,
      gamma,
      hasEmbeddedThumbnail,
      iccProfileName,
    },
    colorAnalysis: {
      decoded,
      decodeNote,
      uniqueRgbaCount,
      alphaMin,
      alphaMax,
      fullyOpaquePixels,
      fullyTransparentPixels,
      channels: channelsStats,
    },
    entropy: {
      wholeFile: wholeFileEntropy,
      combinedRgb: combinedRgbEntropy,
      perChannel: perChannelEntropy,
      compressedIdatBytes,
      decompressedBytes,
      compressionRatio,
    },
    lsbExtraction,
    bitPlanes,
    chiSquare,
    nistTests,
    neighborCorrelation,
    signatureHits,
    stringsSummary: extractStringsSummary(buf),
  };
}
