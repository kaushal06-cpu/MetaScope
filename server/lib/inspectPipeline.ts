import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import type {
  AnalysisMode,
  ArchiveAnalysisReport,
  AudioForensicsReport,
  AudioMetadata,
  BinaryAnalysisReport,
  CodeAnalysisReport,
  CodeProvenanceReport,
  DocumentForensicsExtended,
  DocumentMetadata,
  ExtendedFormatReport,
  FileInfoMetadata,
  GpsMetadata,
  ImageMetadata,
  InspectionJobStage,
  InspectionResult,
  ToolProvenance,
  ValidityReport,
  VideoForensicsReport,
  VideoMetadata,
} from '../../src/types/metadata';
import { ALLOWED_EXTENSIONS, ALLOWED_MIME_TYPES, config } from '../config';
import { detectAiGeneratedContent } from './aiDetector';
import { analyzeArchiveFile } from './archiveAnalyzer';
import { analyzeAudioForensics } from './audioForensics';
import { extractAudioMetadata } from './audioMetadata';
import { analyzeBinaryHeader } from './binaryAnalyzer';
import { buildMetadataSections } from './buildSections';
import { safeDeleteFile } from './cleanup';
import { analyzeSourceCode } from './codeAnalyzer';
import { analyzeCodeProvenance } from './codeProvenance';
import { detectMetadataConflicts } from './conflicts';
import { analyzeDocumentForensics } from './documentForensics';
import { extractDocumentMetadata, type PdfValidationInfo } from './documentMetadata';
import { runExifToolDualPass } from './exiftoolService';
import { inspectExtendedFormat } from './extendedFormats';
import {
  detectFileTypeFromPath,
  detectRecognizedCategoryHint,
  detectRestrictedSignature,
  extensionsEquivalent,
  normalizeExtension,
} from './fileType';
import { runForensicsEngine } from './forensics';
import { getC2paHealthInfo, verifyC2paFromPath } from './c2paVerifier';
import { computeFileHashes, computeHashesFromBuffer } from './hash';
import { buildGpsMetadata, extractImageMetadata } from './imageMetadata';
import { buildCaptureTimeline, generateSmartInsights } from './insights';
import { buildIntegrityReport } from './integrityEngine';
import {
  getOnnxModelHealthInfo,
  isTrustmarkAvailable,
  runOnnxImageClassifier,
  runVideoFrameClassifier,
  type ImageClassifierOutput,
  type VideoClassifierOutput,
} from './onnxClassifier';
import { computePerceptualHashes } from './perceptualHash';
import { BaselinePixelDetector, runPixelAnalysisFromPath } from './pixelDetector';
import { analyzeVideoForensics } from './videoForensics';
import { analyzePrivacyRisks } from './privacy';
import { readFileRange } from './streamingReader';
import { analyzeFileStructure } from './structureAndEntropy';
import { generateThumbnailDataUrl } from './thumbnail';
import {
  canOpenZipContainer,
  checkIsoBmffHasMoov,
  validateJpegStructure,
  validateOfficeContainer,
  validatePdfStructure,
  validatePngStructure,
} from './validity';
import { extractVideoMetadata } from './videoMetadata';

function formatBytes(bytes: number): string {
  if (bytes === 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  const idx = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
  const value = bytes / 1024 ** idx;
  return `${value >= 10 || idx === 0 ? value.toFixed(0) : value.toFixed(2)} ${units[idx]}`;
}

export function sanitizeDisplayFilename(rawName: string): string {
  const base = rawName.split(/[/\\]/).pop() ?? 'uploaded-file';
  const cleaned = base.replace(/[\x00-\x1F\x7F<>:"|?*]/g, '').trim();
  return cleaned.length > 0 ? cleaned.slice(0, 180) : 'uploaded-file';
}

function extractExifToolGpsFallback(raw: Record<string, string | number | boolean | null>): GpsMetadata | null {
  const lat = raw['Composite:GPSLatitude'] ?? raw['GPS:GPSLatitude'];
  const lon = raw['Composite:GPSLongitude'] ?? raw['GPS:GPSLongitude'];
  if (typeof lat === 'number' && typeof lon === 'number' && Number.isFinite(lat) && Number.isFinite(lon)) {
    const alt = raw['Composite:GPSAltitude'] ?? raw['GPS:GPSAltitude'];
    const dir = raw['GPS:GPSImgDirection'];
    return buildGpsMetadata(
      lat,
      lon,
      typeof alt === 'number' ? alt : null,
      typeof raw['GPS:GPSDateStamp'] === 'string' ? raw['GPS:GPSDateStamp'] : null,
      null,
      typeof dir === 'number' ? `${dir.toFixed(1)}°` : null
    );
  }
  return null;
}

export function pickExifToolString(
  raw: Record<string, string | number | boolean | null> | null | undefined,
  keys: string[]
): string | null {
  if (!raw) return null;
  for (const key of keys) {
    const val = raw[key];
    if (typeof val === 'string' && val.trim().length > 0) return val.trim();
    if (typeof val === 'number' && Number.isFinite(val)) return String(val);
  }
  return null;
}

export function pickExifToolDeviceField(
  raw: Record<string, string | number | boolean | null> | null | undefined,
  field: 'Make' | 'Model',
  preferredKeys: string[]
): string | null {
  const preferred = pickExifToolString(raw, preferredKeys);
  if (preferred) return preferred;
  if (!raw) return null;
  const suffix = `:${field}`;
  for (const [key, val] of Object.entries(raw)) {
    if (key === field || key.endsWith(suffix)) {
      if (typeof val === 'string' && val.trim().length > 0) return val.trim();
      if (typeof val === 'number' && Number.isFinite(val)) return String(val);
    }
  }
  return null;
}

export function parseExifToolDurationSeconds(
  raw: Record<string, string | number | boolean | null> | null | undefined
): number | null {
  if (!raw) return null;
  const candidates = [
    raw['QuickTime:Duration'],
    raw['QuickTime:MediaDuration'],
    raw['Matroska:Duration'],
    raw['Matroska:TrackDuration'],
    raw['Composite:Duration'],
    raw['MediaDuration'],
    raw['Duration'],
  ];
  for (const value of candidates) {
    if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
      return Number(value.toFixed(3));
    }
    if (typeof value === 'string') {
      const trimmed = value.trim();
      if (!trimmed || /^n\/a$/i.test(trimmed)) continue;
      // HH:MM:SS(.sss) or MM:SS(.sss)
      const hmsMatch = /^(?:(\d+):)?(\d{1,2}):(\d{1,2}(?:\.\d+)?)$/.exec(trimmed);
      if (hmsMatch) {
        const hrs = hmsMatch[1] ? Number.parseInt(hmsMatch[1], 10) : 0;
        const mins = Number.parseInt(hmsMatch[2], 10);
        const secs = Number.parseFloat(hmsMatch[3]);
        const total = hrs * 3600 + mins * 60 + secs;
        if (Number.isFinite(total) && total > 0) return Number(total.toFixed(3));
      }
      // "115.23 s" or "115.23s" or plain numeric string
      const secMatch = /^(\d+(?:\.\d+)?)\s*(?:s|sec|secs|seconds)?$/i.exec(trimmed);
      if (secMatch) {
        const total = Number.parseFloat(secMatch[1]);
        if (Number.isFinite(total) && total > 0) return Number(total.toFixed(3));
      }
    }
  }
  return null;
}

function formatDurationSeconds(seconds: number | null): string | null {
  if (seconds === null || !Number.isFinite(seconds) || seconds < 0) return null;
  const hrs = Math.floor(seconds / 3600);
  const mins = Math.floor((seconds % 3600) / 60);
  const secs = seconds % 60;
  if (hrs > 0) return `${hrs}h ${String(mins).padStart(2, '0')}m ${secs.toFixed(1).padStart(4, '0')}s`;
  if (mins > 0) return `${mins}m ${secs.toFixed(1).padStart(4, '0')}s`;
  return `${secs.toFixed(2)}s`;
}

function formatCategoryDisabledMessage(category: string, label: string): string {
  const friendly: Record<string, string> = {
    archive: 'ZIP/archive',
    code: 'Source code',
    binary: 'Executable/binary',
    image: 'Image',
    video: 'Video',
    audio: 'Audio',
    document: 'Document',
  };
  const prefix = friendly[category] ?? label;
  return `${prefix} uploads are disabled; set ALLOWED_CATEGORIES to include ${category}.`;
}

export class InspectionPipelineError extends Error {
  statusCode: number;
  code: string;
  constructor(message: string, statusCode = 500, code = 'INSPECTION_ERROR') {
    super(message);
    this.statusCode = statusCode;
    this.code = code;
  }
}

export interface RunPipelineOptions {
  tempPath: string;
  originalName: string;
  declaredMimeType: string;
  lastModifiedMs?: number | null;
  allowGeneric?: boolean;
  c2paOnlineVerify?: boolean;
  onStage?: (stage: InspectionJobStage) => void;
  signal?: AbortSignal;
}

export async function runInspectionPipeline(opts: RunPipelineOptions): Promise<InspectionResult> {
  const startTime = Date.now();
  const tempPath = opts.tempPath;
  const tempId = path.basename(tempPath, '.tmp');
  let serverDeletedFile = false;

  try {
    opts.onStage?.('verifying');
    const displayName = sanitizeDisplayFilename(opts.originalName);
    const declaredExtension = normalizeExtension(displayName);
    const strictPolicy = config.uploadPolicy === 'strict';
    const stat = await fs.stat(tempPath);

    if (stat.size === 0) {
      throw new InspectionPipelineError(
        'The uploaded file is empty (0 bytes) and cannot be inspected.',
        400,
        'EMPTY_FILE'
      );
    }

    // Early check for corrupt ZIP-based Office/ODF files so strict mode returns 422 CORRUPT_FILE
    // rather than misclassifying truncated PK\x03\x04 as an unknown/unsupported type.
    const officeOrZipExts = new Set(['docx', 'xlsx', 'pptx', 'odt', 'ods', 'odp', 'zip']);
    let earlyZipCorrupt: string | null = null;
    if (officeOrZipExts.has(declaredExtension)) {
      const magic4 = await readFileRange(tempPath, 0, Math.min(4, stat.size));
      if (magic4.length >= 4 && magic4[0] === 0x50 && magic4[1] === 0x4b && magic4[2] === 0x03 && magic4[3] === 0x04) {
        const zipCheck = canOpenZipContainer(tempPath);
        if (!zipCheck.ok) {
          earlyZipCorrupt = zipCheck.error ?? 'Corrupt or truncated ZIP/Office container.';
          if (config.strictValidation) {
            throw new InspectionPipelineError(
              `Corrupt or unreadable ${declaredExtension.toUpperCase()} container: ${earlyZipCorrupt}`,
              422,
              'CORRUPT_FILE'
            );
          }
        }
      }
    }

    const allowedCategories = new Set<string>(config.allowedCategories);

    // Strict policy: explicitly block executable binaries and scripts by magic bytes/shebang
    // unless the operator explicitly opted into `binary` or `code` via ALLOWED_CATEGORIES.
    if (strictPolicy) {
      const restricted = await detectRestrictedSignature(tempPath);
      if (restricted) {
        const isScript = /script/i.test(restricted);
        const categoryOptedIn = isScript
          ? allowedCategories.has('code')
          : allowedCategories.has('binary');
        if (!categoryOptedIn) {
          throw new InspectionPipelineError(
            `Upload blocked by strict policy: detected ${restricted}. Executables and scripts are not allowed.`,
            415,
            'UNSUPPORTED_TYPE'
          );
        }
      }
    }

    const detected = await detectFileTypeFromPath(tempPath, {
      allowGeneric: strictPolicy ? false : opts.allowGeneric !== false,
      allowCategories: strictPolicy ? allowedCategories : undefined,
      originalName: displayName,
    });
    if (!detected) {
      if (earlyZipCorrupt) {
        throw new InspectionPipelineError(
          `Corrupt or unreadable ${declaredExtension.toUpperCase() || 'ZIP'} container: ${earlyZipCorrupt}`,
          422,
          'CORRUPT_FILE'
        );
      }
      if (strictPolicy) {
        const hint = await detectRecognizedCategoryHint(tempPath, displayName);
        if (hint && !allowedCategories.has(hint.category)) {
          throw new InspectionPipelineError(
            formatCategoryDisabledMessage(hint.category, hint.signatureLabel),
            415,
            'UNSUPPORTED_TYPE'
          );
        }
      }
      throw new InspectionPipelineError(
        'Unsupported or unrecognized file content. MetaScope checks binary signatures directly, not extensions.',
        415,
        'UNSUPPORTED_TYPE'
      );
    }

    if (strictPolicy) {
      const isSvgAllowed =
        detected.extension === 'svg' &&
        (allowedCategories.has('code') || allowedCategories.has('image'));
      const isOptInCategory =
        isSvgAllowed ||
        ((detected.category === 'archive' || detected.category === 'code' || detected.category === 'binary') &&
          allowedCategories.has(detected.category));
      if (!allowedCategories.has(detected.category) && !isSvgAllowed) {
        throw new InspectionPipelineError(
          formatCategoryDisabledMessage(detected.category, detected.signatureLabel),
          415,
          'UNSUPPORTED_TYPE'
        );
      }
      if (!isOptInCategory) {
        const isAllowedExt = (ALLOWED_EXTENSIONS as readonly string[]).includes(detected.extension);
        const isAllowedMime = (ALLOWED_MIME_TYPES as readonly string[]).includes(detected.mimeType);
        if (!isAllowedExt || !isAllowedMime) {
          throw new InspectionPipelineError(
            `Upload blocked by strict policy: ${detected.signatureLabel} (${detected.mimeType}) is not in the allowed media/document list.`,
            415,
            'UNSUPPORTED_TYPE'
          );
        }
      }
    }

    const maxForCategory = config.perCategoryMaxBytes[detected.category];
    if (stat.size > maxForCategory) {
      throw new InspectionPipelineError(
        `This ${detected.category} file (${formatBytes(stat.size)}) exceeds the ${Math.round(maxForCategory / (1024 * 1024))} MB limit for ${detected.category} files.`,
        413,
        'FILE_TOO_LARGE'
      );
    }

    const extensionMismatch =
      declaredExtension.length > 0 &&
      !extensionsEquivalent(declaredExtension, detected.extension) &&
      (detected.category !== 'generic' ||
        (ALLOWED_EXTENSIONS as readonly string[]).includes(declaredExtension));

    if (strictPolicy && extensionMismatch) {
      throw new InspectionPipelineError(
        `File extension mismatch: declared ".${declaredExtension}" but content signature indicates ".${detected.extension}" (${detected.signatureLabel}).`,
        422,
        'EXTENSION_MISMATCH'
      );
    }

    const clientModifiedIso =
      typeof opts.lastModifiedMs === 'number' && Number.isFinite(opts.lastModifiedMs) && opts.lastModifiedMs > 0
        ? new Date(opts.lastModifiedMs).toISOString()
        : null;

    const analysisMode: AnalysisMode =
      stat.size > config.largeFileSampleThresholdBytes ? 'sampled' : 'full';

    opts.onStage?.('extracting');
    const skipExifTool =
      detected.category === 'generic' ||
      detected.category === 'code' ||
      detected.category === 'archive' ||
      detected.category === 'binary';

    const [hashes, structure, exifToolRes] = await Promise.all([
      computeFileHashes(tempPath, { signal: opts.signal }),
      analyzeFileStructure(tempPath, detected.mimeType),
      skipExifTool
        ? Promise.resolve(null)
        : runExifToolDualPass(tempPath, tempId, detected.category === 'image'),
    ]);

    const perceptualHashes =
      detected.category === 'image'
        ? await computePerceptualHashes(tempPath)
        : { dHash: null, aHash: null, pHash: null };

    const fileInfo: FileInfoMetadata = {
      name: displayName,
      sizeBytes: stat.size,
      sizeFormatted: formatBytes(stat.size),
      mimeType: detected.mimeType,
      declaredMimeType: opts.declaredMimeType || 'application/octet-stream',
      declaredExtension,
      detectedExtension: detected.extension,
      signatureLabel: detected.signatureLabel,
      extensionMismatch,
      category: detected.category,
      createdAt: stat.birthtimeMs > 0 ? new Date(stat.birthtimeMs).toISOString() : clientModifiedIso,
      modifiedAt: clientModifiedIso ?? new Date(stat.mtimeMs).toISOString(),
      accessedAt: stat.atimeMs > 0 ? new Date(stat.atimeMs).toISOString() : null,
      crc32: hashes.crc32,
      md5: hashes.md5,
      sha1: hashes.sha1,
      sha256: hashes.sha256,
      sha384: hashes.sha384,
      sha512: hashes.sha512,
      sha3_256: hashes.sha3_256,
      sha3_512: hashes.sha3_512,
      blake2b512: hashes.blake2b512,
      blake3: hashes.blake3,
      fuzzyHash: hashes.fuzzyHash,
      fuzzyHashAlgo: hashes.fuzzyHashAlgo,
      perceptualHash: perceptualHashes.dHash,
      aHash: perceptualHashes.aHash,
      pHash: perceptualHashes.pHash,
      analysisMode,
    };

    let imageMeta: ImageMetadata | null = null;
    let videoMeta: VideoMetadata | null = null;
    let audioMeta: AudioMetadata | null = null;
    let documentMeta: DocumentMetadata | null = null;
    let codeReport: CodeAnalysisReport | null = null;
    let binaryReport: BinaryAnalysisReport | null = null;
    let archiveReport: ArchiveAnalysisReport | null = null;
    let extendedFormat: ExtendedFormatReport | null = null;
    let gpsMeta: GpsMetadata | null = null;
    let thumbnailDataUrl: string | null = null;
    let coverArtDataUrl: string | null = null;
    let xmpPacketXml: string | null = exifToolRes?.xmpPacketXml ?? null;
    let exifWarning: string | null = null;
    let pdfValidation: PdfValidationInfo | undefined;
    let videoParseError: string | null = null;
    let ffprobeUnavailable = false;
    let audioParseError: string | null = null;
    let officeParseError: string | null = earlyZipCorrupt;

    const tools: ToolProvenance[] = [
      { name: 'Node Crypto', version: process.version, role: 'CRC-32 / MD5 / SHA-1 / SHA-2 / SHA-3 / BLAKE2b / BLAKE3' },
      { name: 'Binary Parser', version: null, role: 'Magic-byte signature, hex dump & Shannon entropy' },
      { name: 'Forensics Engine', version: '2.0', role: 'CRC-32, PNG decoder, NIST/chi-square & structure scan' },
    ];

    if (exifToolRes?.version) {
      tools.unshift({
        name: 'ExifTool',
        version: exifToolRes.version,
        role: 'Primary raw (-n) & interpreted metadata extractor',
      });
    }

    if (detected.category === 'image') {
      const [extracted, thumb] = await Promise.all([
        extractImageMetadata(tempPath, detected.mimeType),
        generateThumbnailDataUrl(tempPath, 'image', tempId),
      ]);
      imageMeta = extracted.image;
      exifWarning = extracted.exifWarning;
      gpsMeta = extracted.gps ?? (exifToolRes ? extractExifToolGpsFallback(exifToolRes.raw) : null);
      thumbnailDataUrl = thumb ?? exifToolRes?.previewDataUrl ?? exifToolRes?.embeddedThumbDataUrl ?? null;

      if (exifToolRes) {
        const raw = exifToolRes.raw;
        imageMeta.exif = {
          ...(imageMeta.exif ?? {}),
          make:
            imageMeta.exif?.make ??
            pickExifToolString(raw, ['IFD0:Make', 'EXIF:Make', 'Make']),
          model:
            imageMeta.exif?.model ??
            pickExifToolString(raw, ['IFD0:Model', 'EXIF:Model', 'Model']),
          lensMake:
            imageMeta.exif?.lensMake ??
            pickExifToolString(raw, ['ExifIFD:LensMake', 'EXIF:LensMake', 'LensMake']),
          lensModel:
            imageMeta.exif?.lensModel ??
            pickExifToolString(raw, ['ExifIFD:LensModel', 'EXIF:LensModel', 'Composite:LensID', 'LensModel']),
          makerNotePresent: exifToolRes.makerNotePresent,
          makerNoteSizeBytes: exifToolRes.makerNoteSizeBytes,
          dateTimeOriginalRaw:
            typeof raw['ExifIFD:DateTimeOriginal'] === 'string'
              ? raw['ExifIFD:DateTimeOriginal']
              : imageMeta.exif?.dateTimeOriginal ?? null,
          offsetTimeOriginal:
            typeof raw['ExifIFD:OffsetTimeOriginal'] === 'string'
              ? raw['ExifIFD:OffsetTimeOriginal']
              : null,
        };
      }
      tools.push({ name: 'exifr', version: '7.x', role: 'Cross-check parser for EXIF / IPTC / XMP' });
    } else if (detected.category === 'video') {
      const [extractedRes, thumb] = await Promise.all([
        extractVideoMetadata(tempPath).catch((err: unknown) => {
          if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') {
            ffprobeUnavailable = true;
          } else {
            videoParseError = err instanceof Error ? err.message : 'ffprobe failed to parse video container.';
          }
          return null;
        }),
        generateThumbnailDataUrl(tempPath, 'video', tempId).catch(() => null),
      ]);
      if (extractedRes) {
        videoMeta = extractedRes.video;
        if (exifToolRes) {
          if (videoMeta.durationSeconds === null || videoMeta.durationSeconds <= 0) {
            const fallbackDuration = parseExifToolDurationSeconds(exifToolRes.raw);
            if (fallbackDuration !== null) {
              videoMeta.durationSeconds = fallbackDuration;
              videoMeta.durationFormatted = formatDurationSeconds(fallbackDuration);
            }
          }
          videoMeta.deviceMake =
            videoMeta.deviceMake ??
            pickExifToolDeviceField(exifToolRes.raw, 'Make', [
              'QuickTime:Make',
              'Keys:Make',
              'UserData:Make',
              'ItemList:Make',
              'IFD0:Make',
              'EXIF:Make',
              'Pentax:Make',
              'Make',
            ]);
          videoMeta.deviceModel =
            videoMeta.deviceModel ??
            pickExifToolDeviceField(exifToolRes.raw, 'Model', [
              'QuickTime:Model',
              'Keys:Model',
              'UserData:Model',
              'ItemList:Model',
              'IFD0:Model',
              'EXIF:Model',
              'Pentax:Model',
              'Model',
            ]);
        }
        gpsMeta = extractedRes.gps ?? (exifToolRes ? extractExifToolGpsFallback(exifToolRes.raw) : null);
      } else if (ffprobeUnavailable && exifToolRes) {
        gpsMeta = extractExifToolGpsFallback(exifToolRes.raw);
      }
      thumbnailDataUrl = thumb;
      tools.push({
        name: 'ffprobe',
        version: ffprobeUnavailable ? 'unavailable' : null,
        role: ffprobeUnavailable
          ? 'Unavailable on this host — video stream metadata and thumbnails skipped'
          : 'Video/audio stream & container cross-check',
      });
    } else if (detected.category === 'audio') {
      try {
        const extracted = await extractAudioMetadata(tempPath);
        audioMeta = extracted.audio;
        coverArtDataUrl = extracted.coverArtDataUrl;
        thumbnailDataUrl = coverArtDataUrl;
      } catch (err: unknown) {
        audioParseError = err instanceof Error ? err.message : 'Audio parser failed to read stream.';
      }
      tools.push({ name: 'music-metadata', version: null, role: 'ID3 / Vorbis / MP4 audio parser' });
    } else if (detected.category === 'document' && detected.docSubtype) {
      try {
        const extracted = await extractDocumentMetadata(tempPath, detected.docSubtype);
        documentMeta = extracted.document;
        pdfValidation = extracted.pdfValidation;
        if (extracted.xmpPacketXml) xmpPacketXml = extracted.xmpPacketXml;
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : 'Failed to parse document container.';
        if (/zip bomb|compression ratio|too many entries/i.test(msg)) {
          throw new InspectionPipelineError(msg, 422, 'UNSAFE_ARCHIVE');
        }
        officeParseError = msg;
      }
      tools.push({
        name:
          detected.docSubtype === 'pdf'
            ? 'pdf-lib'
            : detected.docSubtype.startsWith('od')
              ? 'OpenDocument'
              : 'OOXML Parser',
        version: null,
        role: 'Document structure, fonts, revisions & security flags',
      });
    } else if (detected.category === 'code') {
      const codeBuf = await readFileRange(tempPath, 0, Math.min(stat.size, 8 * 1024 * 1024));
      codeReport = analyzeSourceCode(codeBuf, displayName);
      tools.push({ name: 'Code Analyzer', version: '2.0', role: 'Static language, secret (masked) & SBOM scanner' });
    } else if (detected.category === 'binary') {
      const binBuf = await readFileRange(tempPath, 0, Math.min(stat.size, 4 * 1024 * 1024));
      binaryReport = analyzeBinaryHeader(binBuf, displayName);
      tools.push({ name: 'Binary Parser', version: '2.0', role: 'PE / ELF / Mach-O / JVM / .pyc header inspector' });
    } else if (detected.category === 'archive') {
      if (!earlyZipCorrupt) {
        archiveReport = await analyzeArchiveFile(tempPath, displayName, detected.mimeType);
      }
      tools.push({ name: 'Archive Streamer', version: '2.0', role: 'Zero-extraction streaming central-directory inspector' });
    } else if (detected.category === 'generic') {
      const extBuf = await readFileRange(tempPath, 0, Math.min(stat.size, 128 * 1024));
      extendedFormat = inspectExtendedFormat(extBuf, displayName);
    }

    opts.onStage?.('analyzing');
    const forensics = await runForensicsEngine({
      filePath: tempPath,
      file: fileInfo,
      image: imageMeta,
      video: videoMeta,
      audio: audioMeta,
      document: documentMeta,
      gps: gpsMeta,
      structure,
      rawExifTool: exifToolRes?.raw ?? null,
      coverArtPresent: Boolean(coverArtDataUrl),
    });

    // === Structural Validity Gate ===
    let validity: ValidityReport = { status: 'valid', reasons: [] };
    if (earlyZipCorrupt) {
      validity = {
        status: 'unreadable',
        reasons: [`Corrupt or truncated ${declaredExtension.toUpperCase() || 'ZIP'} container: ${earlyZipCorrupt}`],
      };
    } else if (detected.mimeType === 'image/jpeg') {
      validity = await validateJpegStructure(tempPath, stat.size);
    } else if (detected.mimeType === 'image/png') {
      validity = validatePngStructure(forensics);
    } else if (detected.category === 'video') {
      const isIsoBmff =
        detected.mimeType === 'video/mp4' ||
        detected.mimeType === 'video/quicktime' ||
        detected.mimeType === 'video/3gpp';
      const reasons: string[] = [];
      if (videoParseError) {
        reasons.push(`Video container could not be parsed by ffprobe: ${videoParseError}`);
      }
      if (isIsoBmff) {
        const isoCheck = await checkIsoBmffHasMoov(tempPath);
        if (!isoCheck.hasMoov) {
          reasons.push('MP4/MOV container is missing a complete moov metadata atom (truncated or corrupt file).');
        } else if (isoCheck.truncated) {
          reasons.push('MP4/MOV container has a truncated box extending past EOF.');
        }
      }
      if (reasons.length > 0) {
        validity = { status: 'unreadable', reasons };
      }
    } else if (detected.category === 'audio') {
      if (audioParseError) {
        validity = { status: 'unreadable', reasons: [`Audio file could not be parsed: ${audioParseError}`] };
      }
    } else if (detected.category === 'document' && detected.docSubtype === 'pdf') {
      validity = validatePdfStructure(pdfValidation);
    } else if (
      detected.category === 'document' &&
      detected.docSubtype &&
      detected.docSubtype !== 'pdf'
    ) {
      if (officeParseError) {
        validity = { status: 'unreadable', reasons: [`Document container could not be read: ${officeParseError}`] };
      } else {
        validity = validateOfficeContainer(tempPath, detected.docSubtype);
      }
    }

    if (validity.status === 'unreadable' && config.strictValidation) {
      throw new InspectionPipelineError(
        `File is corrupt or unreadable: ${validity.reasons.join(' ')}`,
        422,
        'CORRUPT_FILE'
      );
    }

    const sampleForIntegrity = await readFileRange(tempPath, 0, Math.min(stat.size, 4 * 1024 * 1024));
    const tailLen = forensics.trailingDataBytes > 0 ? Math.min(forensics.trailingDataBytes, 64 * 1024) : 0;
    const tailOffset = tailLen > 0 ? Math.max(0, stat.size - forensics.trailingDataBytes) : null;
    const tailBuf = tailLen > 0 && tailOffset !== null ? await readFileRange(tempPath, tailOffset, tailLen) : null;

    const integrityReport = buildIntegrityReport({
      file: fileInfo,
      image: imageMeta,
      document: documentMeta,
      forensics,
      conflicts: [],
      sampleBuf: sampleForIntegrity,
      fullOrTailBuf: tailBuf,
      trailingOffset: tailOffset,
      mpfDetected: Boolean(forensics.jpeg?.segments.some((s) => s.detail?.includes('MPF'))),
      ultraHdrDetected: Boolean(forensics.jpeg?.segments.some((s) => s.detail?.includes('Ultra HDR'))),
      motionPhotoDetected: Boolean(tailBuf?.toString('latin1').includes('ftyp')),
      validity,
      extensionMismatch,
      rawExifTool: exifToolRes?.raw ?? null,
    });

    const conflicts = detectMetadataConflicts({
      exiftoolRaw: exifToolRes?.raw ?? null,
      image: imageMeta,
      video: videoMeta,
      audio: audioMeta,
    });

    const privacy = analyzePrivacyRisks(gpsMeta, imageMeta, videoMeta, audioMeta, documentMeta);

    opts.onStage?.('building');
    const { insights: baseInsights, integrity: baseIntegrity } = generateSmartInsights({
      file: fileInfo,
      image: imageMeta,
      video: videoMeta,
      audio: audioMeta,
      document: documentMeta,
      gps: gpsMeta,
      conflicts,
      embeddedThumbDimensions: exifToolRes?.embeddedThumbDimensions ?? null,
    });

    const insights = [...baseInsights];
    let integrity = baseIntegrity;

    if (validity.status !== 'valid') {
      integrity = {
        level: 'alert',
        label: validity.status === 'unreadable' ? 'Unreadable / corrupt file' : 'Damaged file structure',
        summary: validity.reasons.join(' '),
      };
      insights.unshift({
        id: 'structural-validity-failure',
        category: 'conflict',
        severity: 'high',
        title: validity.status === 'unreadable' ? 'File is corrupt or unreadable' : 'File container appears damaged',
        explanation: validity.reasons.join(' '),
        evidenceFields: ['validity.status', 'validity.reasons'],
      });
    } else if (exifWarning) {
      insights.unshift({
        id: 'malformed-exif-warning',
        category: 'conflict',
        severity: 'medium',
        title: 'Malformed EXIF metadata detected',
        explanation: `${exifWarning} The image container itself remains readable, but embedded EXIF tags may be incomplete or corrupted.`,
        evidenceFields: ['image.exif'],
      });
    }

    if (!skipExifTool && !exifToolRes?.version) {
      insights.unshift({
        id: 'exiftool-unavailable',
        category: 'software',
        severity: 'medium',
        title: 'ExifTool unavailable on server',
        explanation: 'Deep EXIF/IPTC/XMP extraction and metadata stripping are unavailable because ExifTool could not be run on this host. Results below come from fallback parsers only.',
        evidenceFields: ['tools'],
      });
    }

    if (ffprobeUnavailable) {
      insights.unshift({
        id: 'ffprobe-unavailable',
        category: 'software',
        severity: 'medium',
        title: 'ffprobe/ffmpeg unavailable on server',
        explanation: 'Detailed video stream metadata and preview thumbnails are unavailable because ffmpeg/ffprobe is not installed on this host.',
        evidenceFields: ['tools'],
      });
    }

    if (extensionMismatch) {
      integrity = {
        level: 'alert',
        label: 'Critical extension mismatch',
        summary: `Declared ".${declaredExtension}" does not match detected content ".${detected.extension}" (${detected.signatureLabel}).`,
      };
      if (!insights.some((i) => i.category === 'extension')) {
        insights.unshift({
          id: 'critical-extension-mismatch',
          category: 'extension',
          severity: 'high',
          title: 'Critical file extension mismatch',
          explanation: `File is named ".${declaredExtension}", but magic bytes identify it as ${detected.signatureLabel} (".${detected.extension}").`,
          evidenceFields: ['file.declaredExtension', 'file.detectedExtension'],
        });
      }
    }

    // === Layer B: Real offline cryptographic C2PA verification ===
    const supportsC2pa =
      detected.category === 'image' ||
      detected.category === 'video' ||
      detected.category === 'audio' ||
      (detected.category === 'document' && detected.docSubtype === 'pdf');
    const c2paVerification = supportsC2pa
      ? await verifyC2paFromPath(tempPath, detected.mimeType, {
          onlineVerify: opts.c2paOnlineVerify ?? config.c2paOnlineVerify,
        })
      : null;

    if (c2paVerification && c2paVerification.present) {
      integrityReport.c2pa = {
        ...integrityReport.c2pa,
        present: true,
        claimGenerator: c2paVerification.claimGenerator ?? integrityReport.c2pa.claimGenerator,
        actionsDetected:
          c2paVerification.actionsDetected.length > 0
            ? c2paVerification.actionsDetected
            : integrityReport.c2pa.actionsDetected,
        signaturePresent: true,
        verified: c2paVerification.cryptoStatus === 'verified',
        trustedIssuer: c2paVerification.trustedIssuer,
        hashesMatch: c2paVerification.hashesMatch,
        verificationStatus:
          c2paVerification.cryptoStatus === 'verified' ? 'verified' : 'present_unverified',
        cryptoStatus: c2paVerification.cryptoStatus,
        validationState: c2paVerification.validationState,
        issuer: c2paVerification.issuer,
        signingTime: c2paVerification.signingTime,
        signingAlgorithm: c2paVerification.signingAlgorithm,
        digitalSourceTypes: c2paVerification.digitalSourceTypes,
        softwareAgents: c2paVerification.softwareAgents,
        failureCodes: c2paVerification.failureCodes,
        successCodes: c2paVerification.successCodes,
        trustListDate: c2paVerification.trustListDate,
        note: c2paVerification.note,
      };
    } else if (c2paVerification) {
      integrityReport.c2pa = {
        ...integrityReport.c2pa,
        cryptoStatus: 'absent',
        trustListDate: c2paVerification.trustListDate,
      };
    }

    // === Layer C: Local ONNX content classifier + Multi-Modal Forensics ===
    let imageClassifier: ImageClassifierOutput | null = null;
    let videoClassifier: VideoClassifierOutput | null = null;
    let pixelAnalysis = null as Awaited<ReturnType<typeof runPixelAnalysisFromPath>>;
    let videoForensics: VideoForensicsReport | null = null;
    let audioForensics: AudioForensicsReport | null = null;
    let documentForensics: DocumentForensicsExtended | null = null;
    let codeProvenance: CodeProvenanceReport | null = null;

    if (detected.category === 'image') {
      if (config.pixelDetector === 'onnx' && stat.size <= config.pixelDetectorMaxBytes) {
        const imgBuf = await readFileRange(tempPath, 0, stat.size);
        imageClassifier = await runOnnxImageClassifier(imgBuf, {
          timeoutMs: config.pixelDetectorTimeoutMs,
          checkWatermark: isTrustmarkAvailable(),
        });
        // Run baseline editing/recompression + FFT/resampling/chroma indicators separately
        pixelAnalysis = await new BaselinePixelDetector().analyze(imgBuf, detected.mimeType);
      } else {
        pixelAnalysis = await runPixelAnalysisFromPath(tempPath, detected.mimeType, stat.size);
      }
    } else if (detected.category === 'video') {
      try {
        const vRes = await analyzeVideoForensics(tempPath, videoMeta, {
          maxFrames: 8,
          timeoutMs: config.pixelDetectorTimeoutMs,
          runOnnx: config.pixelDetector === 'onnx',
        });
        videoForensics = vRes.videoForensics;
        videoClassifier = vRes.videoClassifier;
      } catch {
        if (config.pixelDetector === 'onnx') {
          videoClassifier = await runVideoFrameClassifier(tempPath, videoMeta?.durationSeconds ?? null, {
            maxFrames: 5,
            timeoutMs: config.pixelDetectorTimeoutMs,
          });
        }
      }
    } else if (detected.category === 'audio') {
      try {
        audioForensics = await analyzeAudioForensics(tempPath, audioMeta, {
          timeoutMs: config.pixelDetectorTimeoutMs,
        });
      } catch {
        audioForensics = null;
      }
    } else if (detected.category === 'document' && documentMeta) {
      try {
        documentForensics = await analyzeDocumentForensics(tempPath, documentMeta, {
          runOnnx: config.pixelDetector === 'onnx',
          c2paOnlineVerify: opts.c2paOnlineVerify ?? config.c2paOnlineVerify,
        });
      } catch {
        documentForensics = null;
      }
    } else if (detected.category === 'code') {
      codeProvenance = analyzeCodeProvenance(
        sampleForIntegrity.toString('utf8'),
        fileInfo.name,
        codeReport
      );
    }

    const aiDetection = detectAiGeneratedContent({
      file: fileInfo,
      image: imageMeta,
      video: videoMeta,
      audio: audioMeta,
      document: documentMeta,
      gps: gpsMeta,
      rawExifTool: exifToolRes?.raw ?? null,
      xmpPacketXml,
      forensics,
      integrityReport,
      codeReport,
      binaryReport,
      archiveReport,
      extendedFormat,
      sampleBuffer: sampleForIntegrity,
      c2paVerification,
      imageClassifier,
      videoClassifier,
      pixelAnalysis,
      videoForensics,
      audioForensics,
      documentForensics,
    });

    if (aiDetection.layers?.finalVerdict === 'ai_manipulated') {
      insights.unshift({
        id: 'ai-detection-manipulated',
        category: 'software',
        severity: 'high',
        title: 'AI-manipulated (verified composite/edit provenance)',
        explanation: aiDetection.layers.evidence.join(' '),
        evidenceFields: ['aiDetection.layers.cryptoProvenance'],
      });
    } else if (aiDetection.layers?.finalVerdict === 'ai_verified_provenance') {
      insights.unshift({
        id: 'ai-detection-verified-c2pa',
        category: 'software',
        severity: 'high',
        title: 'AI-generated (verified C2PA provenance)',
        explanation: aiDetection.layers.cryptoProvenance.note,
        evidenceFields: ['aiDetection.layers.cryptoProvenance'],
      });
    } else if (aiDetection.layers?.hasConflict) {
      insights.unshift({
        id: 'ai-detection-conflict',
        category: 'conflict',
        severity: 'high',
        title: 'Conflicting signals across provenance/analysis layers',
        explanation: aiDetection.layers.conflictDetails.join(' '),
        evidenceFields: ['aiDetection.layers.conflictDetails'],
      });
    } else if (aiDetection.layers?.finalVerdict === 'likely_ai_classifier') {
      insights.unshift({
        id: 'ai-detection-classifier',
        category: 'software',
        severity: 'high',
        title: 'Likely AI-generated (classifier, probabilistic)',
        explanation: aiDetection.layers.contentAnalysis.label,
        evidenceFields: ['aiDetection.layers.contentAnalysis'],
      });
    } else if (aiDetection.layers?.finalVerdict === 'human_origin_evidence') {
      insights.unshift({
        id: 'ai-detection-camera-verified',
        category: 'software',
        severity: 'info',
        title: 'Human-origin evidence (verified C2PA camera capture)',
        explanation: 'Verified capture provenance found. This does NOT rule out subsequent unrecorded edits.',
        evidenceFields: ['aiDetection.layers.cryptoProvenance'],
      });
    } else if ((aiDetection.metadataVerdict ?? aiDetection.verdict) === 'ai_markers_found') {
      insights.unshift({
        id: 'ai-detection-markers',
        category: 'software',
        severity: 'high',
        title: aiDetection.detectedTool
          ? `AI metadata markers found (${aiDetection.detectedTool})`
          : 'AI provenance/generator markers found',
        explanation: aiDetection.summary,
        evidenceFields: aiDetection.signals
          .filter((s) => s.direction === 'ai')
          .slice(0, 4)
          .map((s) => s.source),
      });
    } else if ((aiDetection.metadataVerdict ?? aiDetection.verdict) === 'conflicting_signals') {
      insights.unshift({
        id: 'ai-detection-conflict',
        category: 'conflict',
        severity: 'high',
        title: 'Conflicting signals: AI markers & camera data both present',
        explanation: aiDetection.summary,
        evidenceFields: aiDetection.signals
          .filter((s) => s.direction === 'ai' || s.direction === 'human')
          .slice(0, 4)
          .map((s) => s.source),
      });
    }

    const c2paInfo = getC2paHealthInfo();
    tools.push({
      name: 'Provenance Screening',
      version: '3.0',
      role: '3-layer model: metadata provenance, offline C2PA verification, and local content analysis (not proof of authenticity)',
    });
    if (supportsC2pa) {
      tools.push({
        name: c2paInfo.library,
        version: c2paInfo.libraryVersion,
        role: c2paVerification?.onlineChecksEnabled
          ? `C2PA signature, hash & online OCSP/remote manifest verification (trust list ${c2paInfo.trustListDate ?? 'bundled'})`
          : `Offline C2PA signature & hash verification (trust list ${c2paInfo.trustListDate ?? 'bundled'})`,
      });
    }
    if (imageClassifier?.status === 'ok' || videoClassifier?.status === 'ok') {
      const modelInfo = getOnnxModelHealthInfo();
      tools.push({
        name: modelInfo.modelName ?? 'ONNX Classifier',
        version: modelInfo.modelVersion ?? 'unknown',
        role: `Local probabilistic visual classifier${modelInfo.advisoryOnly ? ' (advisory only)' : ''} — SHA-256 verified`,
      });
    }

    if (pixelAnalysis) {
      tools.push({
        name: 'Pixel Analysis',
        version: pixelAnalysis.version,
        role:
          pixelAnalysis.provider === 'http'
            ? 'Editing/recompression indicators, not AI detection (plus configured HTTP provider)'
            : 'Editing/recompression indicators, not AI detection (ELA, double-JPEG, noise residual)',
      });
    }

    if (forensics.overallAssessment.integrityStatus === 'invalid') {
      integrity = {
        level: 'alert',
        label: 'Structural integrity issue',
        summary: forensics.overallAssessment.integritySummary,
      };
      insights.unshift({
        id: 'forensics-integrity-invalid',
        category: 'conflict',
        severity: 'high',
        title: 'Container integrity error detected',
        explanation: forensics.overallAssessment.integritySummary,
        evidenceFields: ['forensics.overallAssessment.integrityStatus'],
      });
    } else if (forensics.overallAssessment.integrityStatus === 'warning') {
      if (integrity.level === 'clean') {
        integrity = {
          level: 'caution',
          label: 'Forensic anomalies noted',
          summary: forensics.overallAssessment.integritySummary,
        };
      }
      insights.unshift({
        id: 'forensics-integrity-warning',
        category: 'conflict',
        severity: 'medium',
        title: forensics.trailingDataBytes > 0 ? 'Trailing bytes after file end' : 'Structural warning detected',
        explanation: forensics.overallAssessment.integritySummary,
        evidenceFields: forensics.trailingDataBytes > 0 ? ['forensics.trailingDataBytes'] : ['forensics.overallAssessment.integrityStatus'],
      });
    }

    const timeline = buildCaptureTimeline({
      file: fileInfo,
      image: imageMeta,
      video: videoMeta,
      document: documentMeta,
      gps: gpsMeta,
    });

    const sections = buildMetadataSections({
      file: fileInfo,
      image: imageMeta,
      video: videoMeta,
      audio: audioMeta,
      document: documentMeta,
      gps: gpsMeta,
      rawExifTool: exifToolRes?.raw ?? null,
      interpretedExifTool: exifToolRes?.interpreted ?? null,
      conflicts,
      codeReport,
      binaryReport,
      archiveReport,
      extendedFormat,
    });

    serverDeletedFile = await safeDeleteFile(tempPath);

    return {
      id: `MS-${crypto.randomBytes(4).toString('hex').toUpperCase()}`,
      inspectedAt: new Date().toISOString(),
      processingMs: Date.now() - startTime,
      category: detected.category,
      file: fileInfo,
      image: imageMeta,
      video: videoMeta,
      audio: audioMeta,
      document: documentMeta,
      gps: gpsMeta,
      privacy,
      insights,
      integrity,
      conflicts,
      timeline,
      structure,
      sections,
      rawExifTool: exifToolRes?.raw ?? null,
      rawExifToolInterpreted: exifToolRes?.interpreted ?? null,
      tools,
      assets: {
        thumbnailDataUrl,
        embeddedThumbDataUrl: exifToolRes?.embeddedThumbDataUrl ?? null,
        embeddedThumbDimensions: exifToolRes?.embeddedThumbDimensions ?? null,
        previewDataUrl: exifToolRes?.previewDataUrl ?? null,
        coverArtDataUrl,
        xmpPacketXml,
        makerNotePresent: exifToolRes?.makerNotePresent ?? false,
      },
      thumbnailDataUrl,
      serverDeletedFile,
      analysisMode,
      forensics,
      codeReport,
      binaryReport,
      archiveReport,
      integrityReport: { ...integrityReport, checks: integrityReport.checks.map((c) => c.id === 'consistency' && conflicts.length > 0 ? { ...c, status: 'warn', detail: `${conflicts.length} conflict(s) found — may indicate re-saving or partial metadata stripping.` } : c) },
      extendedFormat,
      aiDetection,
      pixelAnalysis,
      videoForensics,
      audioForensics,
      documentForensics,
      codeProvenance,
      validity,
    };
  } finally {
    if (!serverDeletedFile) {
      await safeDeleteFile(tempPath);
    }
  }
}

/**
 * Analyzes pasted source code as an in-memory virtual file (hashed, statically scanned, NEVER stored on disk, NEVER executed).
 */
export function runPasteCodeInspection(input: {
  code: string;
  fileName?: string;
  languageHint?: string;
}): InspectionResult {
  const startTime = Date.now();
  const buf = Buffer.from(input.code, 'utf8');
  const displayName = sanitizeDisplayFilename(input.fileName?.trim() || 'pasted-snippet.txt');
  const hashes = computeHashesFromBuffer(buf);
  const codeReport = analyzeSourceCode(buf, displayName, {
    languageHint: input.languageHint,
    isVirtualPaste: true,
  });
  const ext = normalizeExtension(displayName) || 'txt';

  const fileInfo: FileInfoMetadata = {
    name: displayName,
    sizeBytes: buf.length,
    sizeFormatted: formatBytes(buf.length),
    mimeType: 'text/plain',
    declaredMimeType: 'text/plain',
    declaredExtension: ext,
    detectedExtension: ext,
    signatureLabel: `Virtual Paste (${codeReport.language})`,
    extensionMismatch: false,
    category: 'code',
    createdAt: new Date().toISOString(),
    modifiedAt: new Date().toISOString(),
    accessedAt: null,
    crc32: hashes.crc32,
    md5: hashes.md5,
    sha1: hashes.sha1,
    sha256: hashes.sha256,
    sha384: hashes.sha384,
    sha512: hashes.sha512,
    sha3_256: hashes.sha3_256,
    sha3_512: hashes.sha3_512,
    blake2b512: hashes.blake2b512,
    blake3: hashes.blake3,
    fuzzyHash: hashes.fuzzyHash,
    fuzzyHashAlgo: hashes.fuzzyHashAlgo,
    perceptualHash: null,
    aHash: null,
    pHash: null,
    analysisMode: 'paste-virtual',
  };

  const insights = [];
  if (codeReport.secretFindings.length > 0) {
    insights.push({
      id: 'code-secrets-found',
      severity: 'high' as const,
      category: 'document' as const,
      title: `${codeReport.secretFindings.length} potential secret(s) detected`,
      explanation: 'All detected values are masked. Rotate any real credentials immediately.',
      evidenceFields: ['codeReport.secretFindings'],
    });
  }
  if (codeReport.suspiciousCalls.length > 0) {
    insights.push({
      id: 'code-suspicious-calls',
      severity: 'medium' as const,
      category: 'document' as const,
      title: `${codeReport.suspiciousCalls.length} sensitive/dynamic API call(s)`,
      explanation: 'Static scan flagged dynamic execution, subprocess, or unsafe memory patterns.',
      evidenceFields: ['codeReport.suspiciousCalls'],
    });
  }

  const codeProvenance = analyzeCodeProvenance(input.code, displayName, codeReport);

  const aiDetection = detectAiGeneratedContent({
    file: fileInfo,
    image: null,
    video: null,
    audio: null,
    document: null,
    gps: null,
    rawExifTool: null,
    xmpPacketXml: null,
    forensics: null,
    integrityReport: null,
    codeReport,
    binaryReport: null,
    archiveReport: null,
    extendedFormat: null,
    sampleBuffer: buf,
  });

  const pasteMetaVerdict = aiDetection.metadataVerdict ?? aiDetection.verdict;
  if (pasteMetaVerdict === 'ai_markers_found' || pasteMetaVerdict === 'conflicting_signals') {
    insights.push({
      id: 'code-ai-origin',
      severity: 'high' as const,
      category: 'software' as const,
      title: aiDetection.verdictLabel,
      explanation: aiDetection.summary,
      evidenceFields: aiDetection.signals
        .filter((s) => s.direction === 'ai')
        .slice(0, 3)
        .map((s) => s.source),
    });
  }

  const sections = buildMetadataSections({
    file: fileInfo,
    image: null,
    video: null,
    audio: null,
    document: null,
    gps: null,
    rawExifTool: null,
    interpretedExifTool: null,
    conflicts: [],
    codeReport,
  });

  const hasCodeSecrets = codeReport.secretFindings.length > 0;
  const asciiHex = hasCodeSecrets
    ? '[Hex preview suppressed — secret patterns detected in source code]'
    : buf.subarray(0, 128).toString('hex').toUpperCase().replace(/(..)/g, '$1 ').trim();
  const asciiStr = hasCodeSecrets
    ? '[ASCII preview suppressed — secret patterns detected in source code]'
    : buf.subarray(0, 128).toString('latin1').replace(/[^\x20-\x7E]/g, '.');

  return {
    id: `MS-${crypto.randomBytes(4).toString('hex').toUpperCase()}`,
    inspectedAt: new Date().toISOString(),
    processingMs: Date.now() - startTime,
    category: 'code',
    file: fileInfo,
    image: null,
    video: null,
    audio: null,
    document: null,
    gps: null,
    privacy: {
      hasSensitiveData: codeReport.secretFindings.length > 0 || codeReport.emailsDetected.length > 0,
      riskLevel: codeReport.secretFindings.length > 0 ? 'high' : codeReport.emailsDetected.length > 0 ? 'low' : 'none',
      findings: codeReport.secretFindings.length > 0
        ? [{
            id: 'code-secrets',
            category: 'document',
            severity: 'high',
            title: 'Potential secrets detected in source code',
            description: 'Masked secret-like tokens were identified statically. Remove or rotate before sharing.',
            fields: codeReport.secretFindings.slice(0, 6).map((s) => `${s.type} (line ${s.line})`),
          }]
        : [],
    },
    insights,
    integrity: {
      level: codeReport.secretFindings.length > 0 ? 'alert' : codeReport.suspiciousCalls.length > 0 ? 'caution' : 'clean',
      label: codeReport.secretFindings.length > 0 ? 'Secrets detected (masked)' : 'Static scan complete',
      summary: `${codeReport.language} snippet analyzed purely in memory. Never executed or stored on disk.`,
    },
    conflicts: [],
    timeline: [],
    structure: {
      hexPreview: asciiHex,
      asciiPreview: asciiStr,
      bytesInspected: Math.min(buf.length, 128),
      entropy: 4.5,
      entropyLabel: 'Text / Source Code',
      printableStrings: [],
      segments: [{ offset: '0x0', name: 'UTF-8 Source Text', size: buf.length }],
    },
    sections,
    rawExifTool: null,
    rawExifToolInterpreted: null,
    tools: [
      { name: 'Node Crypto', version: process.version, role: 'CRC-32 / MD5 / SHA-1 / SHA-2 / SHA-3 / BLAKE2b / BLAKE3' },
      { name: 'Code Analyzer', version: '2.0', role: 'Static language, secret (masked) & SBOM scanner' },
      { name: 'Provenance Screening', version: '2.0', role: 'Explicit comment attribution marker screening (not verification)' },
    ],
    assets: {
      thumbnailDataUrl: null,
      embeddedThumbDataUrl: null,
      embeddedThumbDimensions: null,
      previewDataUrl: null,
      coverArtDataUrl: null,
      xmpPacketXml: null,
      makerNotePresent: false,
    },
    thumbnailDataUrl: null,
    serverDeletedFile: true,
    analysisMode: 'paste-virtual',
    forensics: null,
    codeReport,
    binaryReport: null,
    archiveReport: null,
    integrityReport: null,
    extendedFormat: null,
    aiDetection,
    codeProvenance,
  };
}
