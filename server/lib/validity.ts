import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import { promisify } from 'node:util';
import AdmZip from 'adm-zip';
import type { ForensicsReport, ValidityReport } from '../../src/types/metadata';
import { config } from '../config';
import { assertInsideUploadDir } from './cleanup';
import type { PdfValidationInfo } from './documentMetadata';

const execFileAsync = promisify(execFile);

/**
 * Checks whether an ISO BMFF (MP4 / MOV / 3GP) file contains a top-level `moov` box.
 * Walks box sizes safely without loading the whole file into memory.
 */
export async function checkIsoBmffHasMoov(filePath: string): Promise<{ hasMoov: boolean; truncated: boolean }> {
  const handle = await fs.open(filePath, 'r');
  try {
    const stat = await handle.stat();
    const fileSize = stat.size;
    if (fileSize < 8) return { hasMoov: false, truncated: true };

    let offset = 0;
    let boxes = 0;
    let hasMoov = false;
    let truncated = false;
    const hdr = Buffer.alloc(16);

    while (offset + 8 <= fileSize && boxes < 2000) {
      boxes += 1;
      const { bytesRead } = await handle.read(hdr, 0, Math.min(16, fileSize - offset), offset);
      if (bytesRead < 8) {
        truncated = true;
        break;
      }
      const size32 = hdr.readUInt32BE(0);
      const type = hdr.subarray(4, 8).toString('ascii');
      let boxSize = size32;
      let headerSize = 8;

      if (size32 === 1) {
        if (bytesRead < 16) {
          truncated = true;
          break;
        }
        const big = hdr.readBigUInt64BE(8);
        if (big > BigInt(Number.MAX_SAFE_INTEGER)) {
          truncated = true;
          break;
        }
        boxSize = Number(big);
        headerSize = 16;
      } else if (size32 === 0) {
        boxSize = fileSize - offset;
      }

      if (boxSize < headerSize) {
        truncated = true;
        break;
      }
      if (offset + boxSize > fileSize) {
        truncated = true;
        break;
      }
      if (type === 'moov') {
        hasMoov = true;
      }
      offset += boxSize;
    }

    return { hasMoov, truncated };
  } finally {
    await handle.close();
  }
}

/**
 * Checks JPEG structural integrity:
 * - SOI (FF D8) at offset 0
 * - Segments parse with valid lengths within bounds
 * - SOS marker encountered
 * - EOI (FF D9) found respecting byte stuffing (FF 00) and restart markers
 * - Optional ffmpeg single-frame decode verification
 */
export async function validateJpegStructure(filePath: string, fileSizeBytes: number): Promise<ValidityReport> {
  const reasons: string[] = [];
  let unreadable = false;
  let damaged = false;

  if (fileSizeBytes < 4) {
    return { status: 'unreadable', reasons: ['JPEG file is too short (fewer than 4 bytes).'] };
  }

  const maxRead = Math.min(fileSizeBytes, 32 * 1024 * 1024);
  const handle = await fs.open(filePath, 'r');
  let buf: Buffer;
  try {
    buf = Buffer.alloc(maxRead);
    const { bytesRead } = await handle.read(buf, 0, maxRead, 0);
    buf = buf.subarray(0, bytesRead);
  } finally {
    await handle.close();
  }

  if (buf[0] !== 0xff || buf[1] !== 0xd8) {
    return { status: 'unreadable', reasons: ['Missing JPEG Start-of-Image (SOI FF D8) marker.'] };
  }

  let offset = 2;
  let sawSof = false;
  let sawSos = false;
  let sawEoi = false;
  let segmentError = false;

  while (offset < buf.length) {
    if (buf[offset] !== 0xff) {
      segmentError = true;
      reasons.push(`Invalid JPEG marker prefix at offset 0x${offset.toString(16)}.`);
      break;
    }
    while (offset < buf.length && buf[offset] === 0xff) {
      offset += 1;
    }
    if (offset >= buf.length) {
      segmentError = true;
      reasons.push('JPEG truncated inside marker header.');
      break;
    }
    const marker = buf[offset];
    offset += 1;

    if (marker === 0xd9) {
      sawEoi = true;
      break;
    }
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      continue;
    }
    if (offset + 2 > buf.length) {
      segmentError = true;
      reasons.push('JPEG segment length truncated before EOF.');
      break;
    }
    const segLen = buf.readUInt16BE(offset);
    if (segLen < 2 || offset + segLen > buf.length) {
      segmentError = true;
      reasons.push(`JPEG segment 0xFF${marker.toString(16).toUpperCase()} has invalid or truncated length (${segLen}).`);
      break;
    }
    if (marker === 0xc0 || marker === 0xc1 || marker === 0xc2) {
      sawSof = true;
    }
    if (marker === 0xda) {
      sawSos = true;
      let scanPos = offset + segLen;
      while (scanPos + 1 < buf.length) {
        if (buf[scanPos] === 0xff) {
          const next = buf[scanPos + 1];
          if (next === 0x00 || (next >= 0xd0 && next <= 0xd7) || next === 0xff) {
            scanPos += next === 0xff ? 1 : 2;
            continue;
          }
          if (next === 0xd9) {
            sawEoi = true;
            break;
          }
          if (next === 0xda) {
            if (scanPos + 4 <= buf.length) {
              const sLen = buf.readUInt16BE(scanPos + 2);
              scanPos += 2 + sLen;
              continue;
            }
            break;
          }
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
    offset += segLen;
  }

  if (!sawSof || !sawSos) {
    unreadable = true;
    if (!sawSof) reasons.push('JPEG is missing a Start-of-Frame (SOF) header.');
    if (!sawSos) reasons.push('JPEG is missing a Start-of-Scan (SOS) image stream.');
  }
  if (segmentError) {
    damaged = true;
    if (!sawSos) unreadable = true;
  }
  if (!sawEoi && fileSizeBytes <= maxRead) {
    damaged = true;
    reasons.push('JPEG is missing an End-of-Image (EOI FF D9) marker (possibly truncated).');
  }

  // Decode verification via ffmpeg for files up to 50 MB
  if (!unreadable && fileSizeBytes <= 50 * 1024 * 1024) {
    try {
      const safePath = assertInsideUploadDir(filePath);
      await execFileAsync(
        'ffmpeg',
        ['-v', 'error', '-xerror', '-i', safePath, '-frames:v', '1', '-f', 'null', '-'],
        { timeout: Math.min(8000, config.ffprobeTimeoutMs), maxBuffer: 512 * 1024 }
      );
    } catch {
      unreadable = true;
      reasons.push('JPEG image data failed decoding (corrupt or truncated entropy stream).');
    }
  }

  if (unreadable) return { status: 'unreadable', reasons };
  if (damaged) return { status: 'damaged', reasons };
  return { status: 'valid', reasons: [] };
}

/**
 * Checks PNG structural integrity using the parsed chunk table (signature, IHDR, CRCs, IEND).
 */
export function validatePngStructure(forensics: ForensicsReport | null): ValidityReport {
  const png = forensics?.png;
  if (!png) {
    return { status: 'valid', reasons: [] };
  }
  const reasons: string[] = [];
  if (!png.signatureValid) {
    return { status: 'unreadable', reasons: ['Invalid PNG file signature.'] };
  }
  if (!png.ihdr) {
    return { status: 'unreadable', reasons: ['PNG is missing a valid IHDR header chunk.'] };
  }
  if (png.idatCount === 0) {
    return { status: 'unreadable', reasons: ['PNG contains no IDAT image data chunks.'] };
  }
  if (png.crcErrors > 0) {
    reasons.push(`${png.crcErrors} PNG chunk CRC-32 checksum error(s) detected.`);
  }
  if (png.iendOffset === null) {
    reasons.push('PNG is missing a terminating IEND chunk (truncated file).');
  }
  if (reasons.length > 0) {
    const criticalBroken = !png.colorAnalysis.decoded || png.iendOffset === null || png.crcErrors >= 2;
    return { status: criticalBroken ? 'unreadable' : 'damaged', reasons };
  }
  return { status: 'valid', reasons: [] };
}

/**
 * Checks PDF structural validity: %%EOF, xref table/stream, and pdf-lib load result.
 */
export function validatePdfStructure(pdfValidation: PdfValidationInfo | undefined): ValidityReport {
  if (!pdfValidation) {
    return { status: 'valid', reasons: [] };
  }
  const reasons: string[] = [];
  if (!pdfValidation.hasEof) {
    reasons.push('PDF is missing a terminating %%EOF marker (possibly truncated).');
  }
  if (!pdfValidation.hasXref) {
    reasons.push('PDF is missing a cross-reference (xref) table or stream.');
  }
  if (!pdfValidation.loaded) {
    reasons.push(
      pdfValidation.error
        ? `PDF parser failed to load document: ${pdfValidation.error}`
        : 'PDF document structure could not be parsed.'
    );
    return { status: 'unreadable', reasons };
  }
  if (reasons.length > 0) {
    return { status: 'damaged', reasons };
  }
  return { status: 'valid', reasons: [] };
}

/**
 * Checks OOXML (DOCX/XLSX/PPTX) and OpenDocument (ODT/ODS/ODP) container validity.
 */
export function validateOfficeContainer(
  filePath: string,
  docType: 'docx' | 'xlsx' | 'pptx' | 'odt' | 'ods' | 'odp'
): ValidityReport {
  try {
    const zip = new AdmZip(filePath);
    const names = new Set(zip.getEntries().map((e) => e.entryName));
    const reasons: string[] = [];

    if (docType === 'docx' || docType === 'xlsx' || docType === 'pptx') {
      if (!names.has('[Content_Types].xml')) {
        reasons.push('Missing required OOXML part: [Content_Types].xml.');
      }
      if (docType === 'docx' && !names.has('word/document.xml')) {
        reasons.push('Missing required DOCX part: word/document.xml.');
      }
      if (docType === 'xlsx' && !names.has('xl/workbook.xml')) {
        reasons.push('Missing required XLSX part: xl/workbook.xml.');
      }
      if (docType === 'pptx' && !names.has('ppt/presentation.xml')) {
        reasons.push('Missing required PPTX part: ppt/presentation.xml.');
      }
    } else {
      if (!names.has('mimetype')) {
        reasons.push('Missing required OpenDocument part: mimetype.');
      }
      if (!names.has('content.xml')) {
        reasons.push('Missing required OpenDocument part: content.xml.');
      }
    }

    if (reasons.length > 0) {
      return { status: 'unreadable', reasons };
    }
    return { status: 'valid', reasons: [] };
  } catch (err: unknown) {
    return {
      status: 'unreadable',
      reasons: [`Archive container cannot be opened: ${err instanceof Error ? err.message : 'corrupt ZIP'}`],
    };
  }
}

/**
 * Checks whether a ZIP/Office container is readable at all (used for corrupt .docx/.zip files).
 */
export function canOpenZipContainer(filePath: string): { ok: boolean; error?: string } {
  try {
    const zip = new AdmZip(filePath);
    zip.getEntries();
    return { ok: true };
  } catch (err: unknown) {
    return { ok: false, error: err instanceof Error ? err.message : 'Corrupt or truncated ZIP archive.' };
  }
}
