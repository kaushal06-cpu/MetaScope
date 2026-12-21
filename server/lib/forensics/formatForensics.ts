import AdmZip from 'adm-zip';
import type {
  AudioMetadata,
  DocumentMetadata,
  GenericImageForensicsData,
  JpegForensicsData,
  MediaForensicsData,
  OfficeForensicsData,
  PdfForensicsData,
  VideoMetadata,
} from '../../../src/types/metadata';
import { verifyZipSafety } from '../documentMetadata';

const JPEG_NAMES: Record<number, string> = {
  0xd8: 'SOI',
  0xd9: 'EOI',
  0xda: 'SOS',
  0xdb: 'DQT',
  0xc0: 'SOF0 (Baseline)',
  0xc1: 'SOF1 (Extended)',
  0xc2: 'SOF2 (Progressive)',
  0xc4: 'DHT',
  0xdd: 'DRI',
  0xe0: 'APP0 (JFIF)',
  0xe1: 'APP1 (EXIF/XMP)',
  0xe2: 'APP2 (ICC/MPF)',
  0xed: 'APP13 (IPTC)',
  0xee: 'APP14 (Adobe)',
  0xfe: 'COM',
};

function subsamplingFromFactors(factors: Array<{ h: number; v: number }>): string | null {
  if (factors.length < 3) return null;
  const y = factors[0];
  const cb = factors[1];
  const cr = factors[2];
  if (y.h === 2 && y.v === 2 && cb.h === 1 && cb.v === 1 && cr.h === 1 && cr.v === 1) return '4:2:0';
  if (y.h === 2 && y.v === 1 && cb.h === 1 && cb.v === 1 && cr.h === 1 && cr.v === 1) return '4:2:2';
  if (y.h === 1 && y.v === 1 && cb.h === 1 && cb.v === 1 && cr.h === 1 && cr.v === 1) return '4:4:4';
  if (y.h === 1 && y.v === 2 && cb.h === 1 && cb.v === 1 && cr.h === 1 && cr.v === 1) return '4:4:0';
  return `${y.h}x${y.v}:${cb.h}x${cb.v}:${cr.h}x${cr.v}`;
}

export function analyzeJpegForensics(buf: Buffer): JpegForensicsData {
  const segments: JpegForensicsData['segments'] = [];
  const quantizationTables: JpegForensicsData['quantizationTables'] = [];
  let encoding: JpegForensicsData['encoding'] = 'other';
  let subsampling: string | null = null;
  let width: number | null = null;
  let height: number | null = null;
  let components: number | null = null;
  let embeddedThumbCount = 0;

  let offset = 0;
  if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xd8) {
    segments.push({ offset: 0, marker: '0xFFD8', name: 'SOI', length: 2 });
    offset = 2;
  }

  let eoiOffset: number | null = null;
  while (offset + 4 <= buf.length && segments.length < 500) {
    if (buf[offset] !== 0xff) break;
    let marker = buf[offset + 1];
    while (marker === 0xff && offset + 2 < buf.length) {
      offset += 1;
      marker = buf[offset + 1];
    }
    const markerHex = `0xFF${marker.toString(16).toUpperCase().padStart(2, '0')}`;
    if (marker === 0xd9) {
      eoiOffset = offset + 2;
      segments.push({ offset, marker: markerHex, name: 'EOI', length: 2 });
      break;
    }
    const segLen = buf.readUInt16BE(offset + 2);
    const dataStart = offset + 4;
    const dataEnd = Math.min(buf.length, offset + 2 + segLen);
    let detail: string | undefined;

    if (marker === 0xdb) {
      let qOff = dataStart;
      while (qOff < dataEnd) {
        const pqTq = buf[qOff];
        const precisionBits = ((pqTq >> 4) & 0xf) === 1 ? 16 : 8;
        const tableId = pqTq & 0xf;
        quantizationTables.push({ tableId, precisionBits, offset: qOff });
        qOff += 1 + 64 * (precisionBits / 8);
      }
      detail = `${quantizationTables.length} table(s) seen`;
    } else if (marker === 0xc0 || marker === 0xc1 || marker === 0xc2) {
      encoding = marker === 0xc2 ? 'progressive' : 'baseline';
      if (dataStart + 6 <= buf.length) {
        height = buf.readUInt16BE(dataStart + 1);
        width = buf.readUInt16BE(dataStart + 3);
        components = buf[dataStart + 5];
        const factors: Array<{ h: number; v: number }> = [];
        for (let c = 0; c < components; c += 1) {
          const base = dataStart + 6 + c * 3;
          if (base + 1 < buf.length) {
            const hv = buf[base + 1];
            factors.push({ h: (hv >> 4) & 0xf, v: hv & 0xf });
          }
        }
        subsampling = subsamplingFromFactors(factors);
        detail = `${width}×${height}, ${components} comp${subsampling ? `, ${subsampling}` : ''}`;
      }
    } else if (marker === 0xe1) {
      const head = buf.subarray(dataStart, Math.min(dataEnd, dataStart + 64)).toString('latin1');
      if (head.startsWith('Exif')) {
        detail = 'EXIF metadata';
        const exifBody = buf.subarray(dataStart, dataEnd);
        if (exifBody.indexOf(Buffer.from([0xff, 0xd8, 0xff]), 12) !== -1) {
          embeddedThumbCount += 1;
        }
      } else if (head.includes('http://ns.adobe.com/xap')) {
        detail = buf.subarray(dataStart, dataEnd).toString('latin1').includes('hdrgm:')
          ? 'XMP packet (Ultra HDR gain map)'
          : 'XMP packet';
      }
    } else if (marker === 0xe2) {
      const head = buf.subarray(dataStart, Math.min(dataEnd, dataStart + 16)).toString('latin1');
      if (head.startsWith('MPF\0')) {
        detail = 'MPF (Multi-Picture Format)';
      } else if (head.startsWith('ICC_PROFILE')) {
        detail = 'ICC color profile';
      }
    }

    segments.push({
      offset,
      marker: markerHex,
      name: JPEG_NAMES[marker] ?? `Marker ${markerHex}`,
      length: segLen + 2,
      detail,
    });

    if (marker === 0xda) {
      // Proper JPEG entropy-coded scan walk: respect byte stuffing (FF 00) and restart markers (FF D0..D7)
      // NEVER use lastIndexOf(FF D9), which falsely spans across appended phone trailers or MPF images.
      let scanPos = offset + 2 + segLen;
      while (scanPos + 1 < buf.length) {
        if (buf[scanPos] === 0xff) {
          const next = buf[scanPos + 1];
          if (next === 0x00 || (next >= 0xd0 && next <= 0xd7) || next === 0xff) {
            scanPos += next === 0xff ? 1 : 2;
            continue;
          }
          if (next === 0xd9) {
            eoiOffset = scanPos + 2;
            segments.push({ offset: scanPos, marker: '0xFFD9', name: 'EOI', length: 2 });
            break;
          }
          if (next === 0xda) {
            // Progressive JPEG: additional SOS scan
            if (scanPos + 4 <= buf.length) {
              const sLen = buf.readUInt16BE(scanPos + 2);
              segments.push({ offset: scanPos, marker: '0xFFDA', name: 'SOS (Progressive Scan)', length: sLen + 2 });
              scanPos += 2 + sLen;
              continue;
            }
          }
          // Skip other standalone/length-prefixed markers inside progressive streams
          if (scanPos + 4 <= buf.length && next !== 0x01) {
            const mLen = buf.readUInt16BE(scanPos + 2);
            scanPos += 2 + mLen;
            continue;
          }
          scanPos += 2;
        } else {
          scanPos += 1;
        }
      }
      break;
    }
    offset += 2 + segLen;
  }

  const bytesAfterEoi = eoiOffset !== null && buf.length > eoiOffset ? buf.length - eoiOffset : 0;
  const trailingBytesPreviewHex =
    bytesAfterEoi > 0 && eoiOffset !== null
      ? buf.subarray(eoiOffset, Math.min(buf.length, eoiOffset + 32)).toString('hex').toUpperCase().replace(/(..)/g, '$1 ').trim()
      : null;

  return {
    segments,
    quantizationTables,
    encoding,
    subsampling,
    width,
    height,
    components,
    bytesAfterEoi,
    trailingBytesPreviewHex,
    embeddedThumbCount,
  };
}

export function analyzeGenericImageForensics(buf: Buffer, mimeType: string): GenericImageForensicsData {
  const chunks: GenericImageForensicsData['chunks'] = [];
  const notes: string[] = [];
  let framesCount: number | null = null;
  let trailingBytes = 0;

  if (mimeType === 'image/webp' && buf.length >= 12) {
    let offset = 12;
    while (offset + 8 <= buf.length && chunks.length < 200) {
      const name = buf.subarray(offset, offset + 4).toString('ascii');
      const size = buf.readUInt32LE(offset + 4);
      chunks.push({ offset, name, size });
      if (name === 'ANMF') framesCount = (framesCount ?? 0) + 1;
      offset += 8 + size + (size % 2);
    }
    trailingBytes = offset < buf.length ? buf.length - offset : 0;
    if (framesCount === null) framesCount = 1;
  } else if (mimeType === 'image/gif' && buf.length >= 13) {
    const gctFlag = (buf[10] & 0x80) !== 0;
    const gctSize = gctFlag ? 3 * (1 << ((buf[10] & 0x07) + 1)) : 0;
    chunks.push({ offset: 0, name: 'GIF Header + LSD', size: 13 + gctSize });
    let count = 0;
    for (let i = 13 + gctSize; i < buf.length; i += 1) {
      if (buf[i] === 0x2c) count += 1;
    }
    framesCount = Math.max(1, count);
    const trailer = buf.lastIndexOf(0x3b);
    if (trailer >= 0 && trailer + 1 < buf.length) {
      trailingBytes = buf.length - (trailer + 1);
    }
  } else if (mimeType === 'image/bmp' && buf.length >= 54) {
    const declaredSize = buf.readUInt32LE(2);
    const pixelOffset = buf.readUInt32LE(10);
    const dibSize = buf.readUInt32LE(14);
    chunks.push({ offset: 0, name: 'BMP File Header', size: 14, detail: `Declared size ${declaredSize} B` });
    chunks.push({ offset: 14, name: 'DIB Header', size: dibSize, detail: `Pixel offset ${pixelOffset}` });
    trailingBytes = declaredSize > 0 && buf.length > declaredSize ? buf.length - declaredSize : 0;
    framesCount = 1;
  } else if (mimeType.startsWith('image/')) {
    notes.push(`Container inspection performed for ${mimeType}.`);
  }

  return { format: mimeType, framesCount, chunks, trailingBytes, notes };
}

export function analyzePdfForensics(buf: Buffer, doc: DocumentMetadata | null): PdfForensicsData {
  const latin = buf.toString('latin1');
  const eofMatches = latin.match(/%%EOF/g);
  const revisionCount = eofMatches ? eofMatches.length : 1;
  const lastEofIdx = latin.lastIndexOf('%%EOF');
  let trailingBytesAfterEof = 0;
  let trailingBytesPreviewHex: string | null = null;
  if (lastEofIdx !== -1) {
    let endPos = lastEofIdx + 5;
    while (endPos < buf.length && (buf[endPos] === 0x0a || buf[endPos] === 0x0d || buf[endPos] === 0x20)) {
      endPos += 1;
    }
    trailingBytesAfterEof = Math.max(0, buf.length - endPos);
    if (trailingBytesAfterEof > 0) {
      trailingBytesPreviewHex = buf
        .subarray(endPos, Math.min(buf.length, endPos + 32))
        .toString('hex')
        .toUpperCase()
        .replace(/(..)/g, '$1 ')
        .trim();
    }
  }

  const hasForms = /\/AcroForm\b/.test(latin);
  const xmpHistoryPresent = /<xmpMM:History|<stEvt:action/i.test(latin);
  const encryptMatch = latin.match(/\/Filter\s*\/([A-Za-z0-9]+)\b[\s\S]{0,120}\/V\s*(\d+)/);
  const encryptDetails = doc?.encrypted
    ? encryptMatch
      ? `Filter /${encryptMatch[1]}, Version ${encryptMatch[2]}`
      : 'Encrypted PDF dictionary present'
    : null;

  return {
    version: doc?.pdfVersion ?? null,
    revisionCount,
    incrementalUpdates: revisionCount > 1,
    objectCount: doc?.objectCount ?? null,
    pageCount: doc?.pageCount ?? null,
    encrypted: Boolean(doc?.encrypted),
    encryptDetails,
    hasJavaScript: Boolean(doc?.hasJavaScript),
    hasEmbeddedFiles: Boolean(doc?.hasAttachments),
    embeddedFileNames: doc?.attachmentNames ?? [],
    hasForms,
    fonts: doc?.embeddedFonts ?? [],
    xmpHistoryPresent,
    producer: doc?.producer ?? null,
    creator: doc?.creator ?? null,
    creationDate: doc?.creationDateRaw ?? doc?.creationDate ?? null,
    modificationDate: doc?.modificationDateRaw ?? doc?.modificationDate ?? null,
    trailingBytesAfterEof,
    trailingBytesPreviewHex,
  };
}

export async function analyzeOfficeForensics(
  filePath: string,
  doc: DocumentMetadata
): Promise<OfficeForensicsData> {
  let vbaProjectPresent = false;
  let embeddedObjectsCount = 0;
  const externalLinks: string[] = [];
  const hiddenSheetsOrSlides: string[] = [];

  try {
    const zip = new AdmZip(filePath);
    const entries = zip.getEntries();
    if (verifyZipSafety(entries).safe) {
      for (const e of entries) {
        const name = e.entryName;
        if (/vbaProject\.bin$/i.test(name)) vbaProjectPresent = true;
        if (/embeddings\//i.test(name) && !e.isDirectory) embeddedObjectsCount += 1;
        if (/externalLinks\/.*\.xml$/i.test(name) && !e.isDirectory) externalLinks.push(name);
      }

      // Detect hidden Excel sheets
      const workbook = zip.getEntry('xl/workbook.xml');
      if (workbook) {
        const xml = workbook.getData().toString('utf8');
        const regex = /<sheet[^>]*name="([^"]+)"[^>]*state="(hidden|veryHidden)"[^>]*\/?>/gi;
        let m: RegExpExecArray | null;
        while ((m = regex.exec(xml)) !== null) {
          hiddenSheetsOrSlides.push(`Sheet "${m[1]}" (${m[2]})`);
        }
      }

      // Detect hidden PowerPoint slides
      for (const e of entries) {
        if (/^ppt\/slides\/slide\d+\.xml$/i.test(e.entryName)) {
          const xml = e.getData().toString('utf8').slice(0, 600);
          if (/show="0"/i.test(xml)) {
            hiddenSheetsOrSlides.push(e.entryName);
          }
        }
      }
    }
  } catch {
    // Keep defaults if archive couldn't be re-opened
  }

  return {
    docType: doc.docType as OfficeForensicsData['docType'],
    author: doc.author,
    lastModifiedBy: doc.lastModifiedBy,
    company: doc.company,
    template: doc.template,
    revision: doc.revision,
    totalEditTimeMinutes: doc.totalEditTimeMinutes,
    commentCount: doc.commentCount ?? 0,
    hasTrackedChanges: Boolean(doc.hasTrackedChanges),
    hasMacros: Boolean(doc.hasMacros || vbaProjectPresent),
    vbaProjectPresent,
    embeddedObjectsCount,
    externalLinks: externalLinks.slice(0, 20),
    hiddenSheetsOrSlides: hiddenSheetsOrSlides.slice(0, 20),
  };
}

export function analyzeMediaForensics(params: {
  video: VideoMetadata | null;
  audio: AudioMetadata | null;
  structureSegments: Array<{ offset: string; name: string; size?: number; detail?: string }>;
  rawExifTool: Record<string, string | number | boolean | null> | null;
  coverArtPresent: boolean;
}): MediaForensicsData {
  const streams: MediaForensicsData['streams'] = [];
  const encoderTraces: string[] = [];
  const timecodes: string[] = [];
  const chapters: MediaForensicsData['chapters'] = [];

  if (params.video) {
    streams.push({
      index: 0,
      type: 'video',
      codec: params.video.videoCodec ?? 'unknown',
      profile: params.video.videoProfile ?? null,
      width: params.video.width,
      height: params.video.height,
      sampleRate: null,
      channels: null,
      bitrate: params.video.videoBitrateFormatted ?? params.video.bitrateFormatted,
      duration: params.video.durationFormatted,
    });
    if (params.video.audioCodec) {
      streams.push({
        index: 1,
        type: 'audio',
        codec: params.video.audioCodec,
        profile: null,
        width: null,
        height: null,
        sampleRate: params.video.audioSampleRateFormatted,
        channels: params.video.audioChannels,
        bitrate: params.video.audioBitrateFormatted,
        duration: params.video.durationFormatted,
      });
    }
    if (params.video.encoder) encoderTraces.push(params.video.encoder);
  } else if (params.audio) {
    streams.push({
      index: 0,
      type: 'audio',
      codec: params.audio.codec ?? 'unknown',
      profile: params.audio.codecProfile ?? null,
      width: null,
      height: null,
      sampleRate: params.audio.sampleRateFormatted,
      channels: params.audio.channels,
      bitrate: params.audio.bitrateFormatted,
      duration: params.audio.durationFormatted,
    });
    if (params.audio.encoder) encoderTraces.push(params.audio.encoder);
  }

  const rawRotation = params.video?.rotation ?? null;
  let displayResolution = params.video?.resolution ?? null;
  if (params.video?.width && params.video?.height && rawRotation !== null) {
    const norm = ((Math.round(rawRotation) % 360) + 360) % 360;
    if (norm === 90 || norm === 270) {
      displayResolution = `${params.video.height} × ${params.video.width} (rotated ${rawRotation}°)`;
    } else {
      displayResolution = `${params.video.width} × ${params.video.height}`;
    }
  }

  if (params.rawExifTool) {
    for (const [k, v] of Object.entries(params.rawExifTool)) {
      if (v === null) continue;
      if (/encoder|software|writingapp|handler/i.test(k) && typeof v === 'string') {
        if (!encoderTraces.includes(v)) encoderTraces.push(`${k}: ${v}`);
      }
      if (/timecode/i.test(k)) {
        timecodes.push(`${k}: ${String(v)}`);
      }
    }
  }

  const tagCount =
    Object.keys(params.video?.tags ?? {}).length + Object.keys(params.audio?.tags ?? {}).length;

  return {
    streams,
    containerBoxes: params.structureSegments.slice(0, 60).map((s) => ({
      offset: s.offset,
      type: s.name,
      size: s.size ?? 0,
      detail: s.detail,
    })),
    chapters,
    encoderTraces: encoderTraces.slice(0, 12),
    timecodes: timecodes.slice(0, 12),
    rawRotation,
    displayResolution,
    coverArtPresent: params.coverArtPresent,
    tagCount,
  };
}
