import fs from 'node:fs/promises';
import type { FileStructureInfo, FileStructureSegment } from '../../src/types/metadata';

const JPEG_MARKERS: Record<number, string> = {
  0xd8: 'SOI (Start of Image)',
  0xd9: 'EOI (End of Image)',
  0xda: 'SOS (Start of Scan)',
  0xdb: 'DQT (Quantization Table)',
  0xc0: 'SOF0 (Baseline DCT)',
  0xc1: 'SOF1 (Extended Sequential)',
  0xc2: 'SOF2 (Progressive DCT)',
  0xc4: 'DHT (Huffman Table)',
  0xdd: 'DRI (Restart Interval)',
  0xe0: 'APP0 (JFIF/JFXX)',
  0xe1: 'APP1 (EXIF/XMP)',
  0xe2: 'APP2 (ICC Profile / MPF)',
  0xe3: 'APP3 (Meta)',
  0xed: 'APP13 (IPTC / Photoshop)',
  0xee: 'APP14 (Adobe)',
  0xfe: 'COM (Comment)',
};

function formatOffset(offset: number): string {
  return `0x${offset.toString(16).toUpperCase().padStart(6, '0')}`;
}

export function computeShannonEntropy(buf: Buffer): number {
  if (buf.length === 0) return 0;
  const freq = new Uint32Array(256);
  for (let i = 0; i < buf.length; i += 1) {
    freq[buf[i]] += 1;
  }
  let entropy = 0;
  const total = buf.length;
  for (let i = 0; i < 256; i += 1) {
    if (freq[i] === 0) continue;
    const p = freq[i] / total;
    entropy -= p * Math.log2(p);
  }
  return Math.round(entropy * 1000) / 1000;
}

function classifyEntropy(entropy: number): string {
  if (entropy >= 7.7) return 'Very high (likely compressed or encrypted)';
  if (entropy >= 6.5) return 'High (compressed media / binary)';
  if (entropy >= 4.5) return 'Moderate (mixed text & binary)';
  return 'Low (structured text or sparse data)';
}

export function extractPrintableStrings(buf: Buffer, maxItems = 24): string[] {
  const out: string[] = [];
  let current = '';
  for (let i = 0; i < buf.length; i += 1) {
    const b = buf[i];
    if (b >= 32 && b <= 126) {
      current += String.fromCharCode(b);
    } else {
      if (current.length >= 5) {
        out.push(current.slice(0, 80));
        if (out.length >= maxItems) return out;
      }
      current = '';
    }
  }
  if (current.length >= 5 && out.length < maxItems) {
    out.push(current.slice(0, 80));
  }
  return out;
}

export function buildHexDump(buf: Buffer): { hexPreview: string; asciiPreview: string } {
  const hexLines: string[] = [];
  const asciiLines: string[] = [];
  for (let offset = 0; offset < buf.length; offset += 16) {
    const slice = buf.subarray(offset, Math.min(offset + 16, buf.length));
    const addr = offset.toString(16).toUpperCase().padStart(4, '0');
    const hexBytes: string[] = [];
    let ascii = '';
    for (let i = 0; i < 16; i += 1) {
      if (i < slice.length) {
        const b = slice[i];
        hexBytes.push(b.toString(16).toUpperCase().padStart(2, '0'));
        ascii += b >= 32 && b <= 126 ? String.fromCharCode(b) : '.';
      } else {
        hexBytes.push('  ');
        ascii += ' ';
      }
    }
    hexLines.push(`${addr}  ${hexBytes.slice(0, 8).join(' ')}  ${hexBytes.slice(8).join(' ')}`);
    asciiLines.push(ascii);
  }
  return {
    hexPreview: hexLines.join('\n'),
    asciiPreview: asciiLines.join('\n'),
  };
}

function parseJpegSegments(buf: Buffer): FileStructureSegment[] {
  const segments: FileStructureSegment[] = [];
  if (buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8) return segments;

  segments.push({ offset: formatOffset(0), name: 'SOI (Start of Image)', size: 2 });
  let offset = 2;

  while (offset + 4 < buf.length && segments.length < 40) {
    if (buf[offset] !== 0xff) break;
    while (offset < buf.length && buf[offset] === 0xff) offset += 1;
    if (offset >= buf.length) break;
    const marker = buf[offset];
    const markerOffset = offset - 1;
    offset += 1;

    if (marker === 0xd9) {
      segments.push({ offset: formatOffset(markerOffset), name: 'EOI (End of Image)', size: 2 });
      break;
    }
    if (marker === 0xda) {
      segments.push({
        offset: formatOffset(markerOffset),
        name: 'SOS (Start of Scan)',
        detail: 'Compressed image entropy data follows',
      });
      break;
    }
    if (offset + 2 > buf.length) break;
    const length = buf.readUInt16BE(offset);
    let detail: string | undefined;
    if (marker === 0xe1 && offset + 8 < buf.length) {
      const sig = buf.subarray(offset + 2, offset + 8).toString('ascii');
      if (sig.startsWith('Exif')) detail = 'EXIF metadata block';
      else if (sig.startsWith('http:')) detail = 'XMP metadata packet';
    } else if (marker === 0xe2 && offset + 14 < buf.length) {
      const sig = buf.subarray(offset + 2, offset + 14).toString('ascii');
      if (sig.startsWith('ICC_PROFILE')) detail = 'Embedded ICC color profile';
    }
    segments.push({
      offset: formatOffset(markerOffset),
      name: JPEG_MARKERS[marker] ?? `Marker 0xFF${marker.toString(16).toUpperCase()}`,
      size: length + 2,
      detail,
    });
    offset += length;
  }

  return segments;
}

function parsePngChunks(buf: Buffer): FileStructureSegment[] {
  const segments: FileStructureSegment[] = [];
  if (buf.length < 16) return segments;
  let offset = 8;
  while (offset + 8 <= buf.length && segments.length < 40) {
    const length = buf.readUInt32BE(offset);
    const type = buf.subarray(offset + 4, offset + 8).toString('ascii');
    if (!/^[A-Za-z]{4}$/.test(type)) break;
    segments.push({
      offset: formatOffset(offset),
      name: `Chunk: ${type}`,
      size: length + 12,
      detail:
        type === 'IHDR'
          ? 'Image header'
          : type === 'eXIf'
            ? 'Embedded EXIF block'
            : type === 'iCCP'
              ? 'Embedded ICC profile'
              : type === 'iTXt' || type === 'tEXt' || type === 'zTXt'
                ? 'Text / XMP chunk'
                : undefined,
    });
    if (type === 'IDAT' || type === 'IEND') break;
    offset += length + 12;
  }
  return segments;
}

function parseIsoBmffBoxes(buf: Buffer): FileStructureSegment[] {
  const segments: FileStructureSegment[] = [];
  let offset = 0;
  while (offset + 8 <= buf.length && segments.length < 40) {
    let size = buf.readUInt32BE(offset);
    const type = buf.subarray(offset + 4, offset + 8).toString('ascii');
    if (!/^[\x20-\x7E]{4}$/.test(type)) break;
    let detail: string | undefined;
    if (size === 1 && offset + 16 <= buf.length) {
      size = Number(buf.readBigUInt64BE(offset + 8));
      detail = '64-bit extended size box';
    }
    if (type === 'ftyp' && offset + 12 <= buf.length) {
      detail = `Major brand: ${buf.subarray(offset + 8, offset + 12).toString('ascii').trim()}`;
    } else if (type === 'moov') {
      detail = 'Movie metadata & track atoms';
    } else if (type === 'meta') {
      detail = 'Container metadata (EXIF/XMP/HEIF)';
    } else if (type === 'mdat') {
      detail = 'Media payload data';
    }
    segments.push({
      offset: formatOffset(offset),
      name: `Box: ${type}`,
      size: size > 0 ? size : undefined,
      detail,
    });
    if (size < 8) break;
    offset += size;
  }
  return segments;
}

function parsePdfStructure(buf: Buffer): FileStructureSegment[] {
  const segments: FileStructureSegment[] = [];
  const text = buf.toString('latin1');
  const firstLine = text.slice(0, 16).split(/\r?\n/)[0] || '%PDF';
  segments.push({ offset: formatOffset(0), name: `Header: ${firstLine}` });

  const objMatches = text.match(/\b\d+\s+\d+\s+obj\b/g);
  const streamMatches = text.match(/\bstream\r?\n/g);
  const xrefCount = (text.match(/\bxref\b/g) ?? []).length;
  const xmpFound = text.includes('<?xpacket') || text.includes('<x:xmpmeta');

  if (objMatches) {
    segments.push({ offset: 'scan', name: 'Indirect objects', detail: `${objMatches.length} found in sample` });
  }
  if (streamMatches) {
    segments.push({ offset: 'scan', name: 'Streams', detail: `${streamMatches.length} stream markers` });
  }
  if (xrefCount > 0) {
    segments.push({ offset: 'scan', name: 'Cross-reference tables', detail: `${xrefCount} xref sections` });
  }
  if (xmpFound) {
    segments.push({ offset: 'scan', name: 'XMP packet', detail: 'Embedded XML metadata packet present' });
  }
  return segments;
}

export async function analyzeFileStructure(
  filePath: string,
  mimeType: string
): Promise<FileStructureInfo> {
  const handle = await fs.open(filePath, 'r');
  try {
    const sampleSize = 512;
    const entropySize = 65536;
    const buf = Buffer.alloc(entropySize);
    const { bytesRead } = await handle.read(buf, 0, entropySize, 0);
    const used = buf.subarray(0, bytesRead);
    const first512 = used.subarray(0, Math.min(sampleSize, bytesRead));

    const { hexPreview, asciiPreview } = buildHexDump(first512);
    const entropy = computeShannonEntropy(used);

    let segments: FileStructureSegment[] = [];
    if (mimeType === 'image/jpeg') segments = parseJpegSegments(used);
    else if (mimeType === 'image/png') segments = parsePngChunks(used);
    else if (
      mimeType === 'video/mp4' ||
      mimeType === 'video/quicktime' ||
      mimeType === 'video/3gpp' ||
      mimeType === 'image/heic' ||
      mimeType === 'image/heif' ||
      mimeType === 'image/avif' ||
      mimeType === 'audio/mp4'
    ) {
      segments = parseIsoBmffBoxes(used);
    } else if (mimeType === 'application/pdf') {
      segments = parsePdfStructure(used);
    }

    return {
      hexPreview,
      asciiPreview,
      bytesInspected: first512.length,
      entropy,
      entropyLabel: classifyEntropy(entropy),
      printableStrings: extractPrintableStrings(used, 24),
      segments,
    };
  } finally {
    await handle.close();
  }
}
