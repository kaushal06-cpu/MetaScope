import { ExifTool } from 'exiftool-vendored';
import fs from 'node:fs/promises';
import path from 'node:path';
import { config } from '../config';
import { assertInsideUploadDir, safeDeleteFile } from './cleanup';

let exiftoolInstance: ExifTool | null = null;
let cachedVersion: string | null = null;

export function getExifTool(): ExifTool {
  if (!exiftoolInstance) {
    exiftoolInstance = new ExifTool({
      taskTimeoutMillis: config.exiftoolTimeoutMs,
      maxProcs: 2,
      minDelayBetweenSpawnMillis: 50,
      streamFlushMillis: 30,
      cleanupChildProcs: true,
    });
  }
  return exiftoolInstance;
}

export async function getExifToolVersion(): Promise<string | null> {
  if (cachedVersion) return cachedVersion;
  try {
    const version = await getExifTool().version();
    cachedVersion = version ? String(version).trim() : null;
    return cachedVersion;
  } catch {
    return null;
  }
}

export async function shutdownExifTool(): Promise<void> {
  if (exiftoolInstance) {
    const inst = exiftoolInstance;
    exiftoolInstance = null;
    try {
      await inst.end(true);
    } catch {
      // Ignore shutdown errors
    }
  }
}

export interface ExifToolDualResult {
  raw: Record<string, string | number | boolean | null>;
  interpreted: Record<string, string | number | boolean | null>;
  tagIds: Record<string, string>;
  xmpPacketXml: string | null;
  makerNotePresent: boolean;
  makerNoteSizeBytes: number | null;
  embeddedThumbDataUrl: string | null;
  embeddedThumbDimensions: string | null;
  previewDataUrl: string | null;
  version: string | null;
}

function simplifyValue(val: unknown): string | number | boolean | null {
  if (val === null || val === undefined) return null;
  if (typeof val === 'string') {
    const cleaned = val.replace(/\0/g, '').trim();
    return cleaned.length > 0 ? cleaned.slice(0, 1200) : null;
  }
  if (typeof val === 'number') {
    return Number.isFinite(val) ? val : null;
  }
  if (typeof val === 'boolean') return val;
  if (Array.isArray(val)) {
    const joined = val
      .map((item) => simplifyValue(item))
      .filter((item) => item !== null)
      .slice(0, 24)
      .join(', ');
    return joined || null;
  }
  if (typeof val === 'object') {
    const obj = val as { rawValue?: unknown; toString?: () => string };
    if ('rawValue' in obj && obj.rawValue !== undefined && obj.rawValue !== null) {
      return String(obj.rawValue).slice(0, 1200);
    }
    try {
      const json = JSON.stringify(val);
      return json.length > 800 ? `${json.slice(0, 797)}...` : json;
    } catch {
      return null;
    }
  }
  return null;
}

function shouldSkipInternalTag(key: string): boolean {
  return (
    key.startsWith('System:') ||
    key.startsWith('ExifTool:') ||
    key === 'SourceFile' ||
    key.endsWith(':Directory') ||
    key.endsWith(':FileName') ||
    key.endsWith(':FilePermissions') ||
    key.endsWith(':FileAccessDate') ||
    key.endsWith(':FileInodeChangeDate') ||
    key.endsWith(':FileModifyDate')
  );
}

/**
 * Runs ExifTool in two passes:
 *   1. Raw numeric pass:       -G1 -a -u -s -n -H
 *   2. Interpreted pass:       -G1 -a -u -s
 * Also extracts XMP packet XML (when present), MakerNote indicator, and embedded thumbnail.
 */
export async function runExifToolDualPass(
  filePath: string,
  tempId: string,
  extractAssets: boolean
): Promise<ExifToolDualResult> {
  const safePath = assertInsideUploadDir(filePath);
  const et = getExifTool();

  const [rawTagsObj, interpretedObj, version] = await Promise.all([
    et.readRaw(safePath, {
      readArgs: ['-G1', '-a', '-u', '-s', '-n', '-H'],
    }).catch(() => ({} as Record<string, unknown>)),
    et.readRaw(safePath, {
      readArgs: ['-G1', '-a', '-u', '-s'],
    }).catch(() => ({} as Record<string, unknown>)),
    getExifToolVersion(),
  ]);

  const raw: Record<string, string | number | boolean | null> = {};
  const interpreted: Record<string, string | number | boolean | null> = {};
  const tagIds: Record<string, string> = {};

  for (const [key, val] of Object.entries(rawTagsObj as Record<string, unknown>)) {
    if (shouldSkipInternalTag(key)) continue;
    let actualVal: unknown = val;
    if (
      val &&
      typeof val === 'object' &&
      !Array.isArray(val) &&
      'id' in val &&
      'val' in val
    ) {
      const wrapped = val as { id?: unknown; val?: unknown };
      if (typeof wrapped.id === 'string' || typeof wrapped.id === 'number') {
        tagIds[key] = String(wrapped.id);
      }
      actualVal = wrapped.val;
    }
    const simplified = simplifyValue(actualVal);
    if (simplified !== null) {
      raw[key] = simplified;
    }
  }

  for (const [key, val] of Object.entries(interpretedObj as Record<string, unknown>)) {
    if (shouldSkipInternalTag(key)) continue;
    const simplified = simplifyValue(val);
    if (simplified !== null) {
      interpreted[key] = simplified;
    }
  }

  // Extract MakerNote presence & size
  let makerNotePresent = false;
  let makerNoteSizeBytes: number | null = null;
  for (const [k, v] of Object.entries(raw)) {
    if (/MakerNote/i.test(k)) {
      makerNotePresent = true;
      const match = String(v ?? '').match(/(\d+)\s*bytes/i);
      if (match) makerNoteSizeBytes = Number.parseInt(match[1], 10);
    }
  }

  // Extract raw XMP XML packet & embedded thumbnail safely inside upload temp dir
  let xmpPacketXml: string | null = null;
  let embeddedThumbDataUrl: string | null = null;
  let embeddedThumbDimensions: string | null = null;
  let previewDataUrl: string | null = null;

  if (extractAssets) {
    const thumbOut = assertInsideUploadDir(
      path.join(path.dirname(safePath), `${tempId}-exif-thumb.jpg`)
    );
    const hasEmbeddedThumb = Object.keys(raw).some((k) => /ThumbnailImage$/i.test(k));
    if (hasEmbeddedThumb) {
      try {
        await et.extractThumbnail(safePath, thumbOut);
        const buf = await fs.readFile(thumbOut);
        if (buf.length > 100 && buf.length < 1_500_000) {
          embeddedThumbDataUrl = `data:image/jpeg;base64,${buf.toString('base64')}`;
        }
      } catch {
        // Not all images have extractable thumbnails
      } finally {
        await safeDeleteFile(thumbOut);
      }
    }

    const previewOut = assertInsideUploadDir(
      path.join(path.dirname(safePath), `${tempId}-exif-preview.jpg`)
    );
    const hasPreview = Object.keys(raw).some((k) => /PreviewImage$/i.test(k));
    if (hasPreview) {
      try {
        await et.extractPreview(safePath, previewOut);
        const buf = await fs.readFile(previewOut);
        if (buf.length > 100 && buf.length < 2_000_000) {
          previewDataUrl = `data:image/jpeg;base64,${buf.toString('base64')}`;
        }
      } catch {
        // Ignore missing preview
      } finally {
        await safeDeleteFile(previewOut);
      }
    }

    // Grab raw XMP packet if XMP tags exist
    const hasXmp = Object.keys(raw).some((k) => k.startsWith('XMP'));
    if (hasXmp) {
      try {
        const xml = await extractRawXmpPacket(safePath);
        if (xml) xmpPacketXml = xml.slice(0, 60_000);
      } catch {
        // Ignore if XMP packet is malformed
      }
    }

    const thumbW = raw['IFD1:ThumbnailImageWidth'] ?? raw['IFD1:ImageWidth'];
    const thumbH = raw['IFD1:ThumbnailImageHeight'] ?? raw['IFD1:ImageHeight'];
    if (thumbW && thumbH) {
      embeddedThumbDimensions = `${thumbW} × ${thumbH}`;
    }
  }

  return {
    raw,
    interpreted,
    tagIds,
    xmpPacketXml,
    makerNotePresent,
    makerNoteSizeBytes,
    embeddedThumbDataUrl,
    embeddedThumbDimensions,
    previewDataUrl,
    version,
  };
}

async function extractRawXmpPacket(filePath: string): Promise<string | null> {
  const handle = await fs.open(filePath, 'r');
  try {
    const stat = await handle.stat();
    const readLen = Math.min(stat.size, 2 * 1024 * 1024);
    const buf = Buffer.alloc(readLen);
    await handle.read(buf, 0, readLen, 0);
    const latin = buf.toString('utf8');
    const start = latin.indexOf('<x:xmpmeta');
    if (start === -1) return null;
    const end = latin.indexOf('</x:xmpmeta>', start);
    if (end === -1) return null;
    return latin.slice(start, end + '</x:xmpmeta>'.length);
  } finally {
    await handle.close();
  }
}

export interface StripResultSummary {
  outputBuffer: Buffer;
  originalTags: string[];
  remainingTags: string[];
  removedTags: string[];
}

/**
 * Strips all metadata (`-all=`) or GPS metadata only (`-gps:all=`) into a new file copy.
 */
export async function stripMetadataWithExifTool(
  inputPath: string,
  outputPath: string,
  mode: 'all' | 'gps'
): Promise<StripResultSummary> {
  const safeInput = assertInsideUploadDir(inputPath);
  const safeOutput = assertInsideUploadDir(outputPath);
  const et = getExifTool();

  const beforeRaw = (await et
    .readRaw(safeInput, { readArgs: ['-G1', '-s', '-a'] })
    .catch(() => ({}))) as Record<string, unknown>;
  const beforeKeys = Object.keys(beforeRaw).filter((k) => !shouldSkipInternalTag(k));

  // Copy source first so ExifTool never modifies original file
  await fs.copyFile(safeInput, safeOutput);

  const writeArgs =
    mode === 'gps'
      ? ['-gps:all=', '-XMP-exif:GPS*=', '-QuickTime:GPSCoordinates=', '-Keys:GPSCoordinates=', '-overwrite_original']
      : ['-all=', '-overwrite_original'];

  await et.write(safeOutput, {}, { writeArgs });

  const afterRaw = (await et
    .readRaw(safeOutput, { readArgs: ['-G1', '-s', '-a'] })
    .catch(() => ({}))) as Record<string, unknown>;
  const afterKeys = Object.keys(afterRaw).filter((k) => !shouldSkipInternalTag(k));
  const afterSet = new Set(afterKeys);
  const removedTags = beforeKeys.filter((k) => !afterSet.has(k));

  const outputBuffer = await fs.readFile(safeOutput);
  return {
    outputBuffer,
    originalTags: beforeKeys,
    remainingTags: afterKeys,
    removedTags,
  };
}
