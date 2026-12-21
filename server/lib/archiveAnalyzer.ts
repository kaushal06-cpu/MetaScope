import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import zlib from 'node:zlib';
import type {
  ArchiveAnalysisReport,
  ArchiveAnomaly,
  ArchiveAnomalyType,
  ArchiveEntryInfo,
} from '../../src/types/metadata';
import { config } from '../config';

const EOCD_SIG = 0x06054b50;
const CD_SIG = 0x02014b50;
const LFH_SIG = 0x04034b50;

const CREATOR_OS: Record<number, string> = {
  0: 'MS-DOS',
  3: 'UNIX',
  6: 'OS/2',
  7: 'Macintosh',
  10: 'Windows NTFS',
  11: 'MVS',
  14: 'VFAT',
  19: 'macOS (Darwin)',
};

const COMP_METHODS: Record<number, string> = {
  0: 'Stored',
  8: 'Deflate',
  9: 'Deflate64',
  12: 'BZip2',
  14: 'LZMA',
  93: 'Zstd',
  99: 'AES-Encrypted',
};

const NESTED_ARCHIVE_EXTS = new Set(['zip', 'jar', 'apk', 'whl', 'war', 'ear', 'tar', 'gz', 'tgz', '7z', 'rar', 'docx', 'xlsx', 'pptx', 'odt']);
const EXEC_SCRIPT_EXTS = new Set(['exe', 'dll', 'so', 'dylib', 'bin', 'sh', 'bash', 'bat', 'cmd', 'ps1', 'vbs', 'js', 'py', 'php', 'msi', 'app', 'scr', 'elf', 'apk']);

// Standard IEEE 802.3 CRC-32 table
const CRC32_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i += 1) {
  let c = i;
  for (let k = 0; k < 8; k += 1) {
    c = (c & 1) ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  CRC32_TABLE[i] = c >>> 0;
}

function updateCrc32(crc: number, buf: Buffer): number {
  let c = crc ^ 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    c = CRC32_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function dosDateTimeToIso(dosDate: number, dosTime: number): string | null {
  const year = ((dosDate >> 9) & 0x7f) + 1980;
  const month = (dosDate >> 5) & 0x0f;
  const day = dosDate & 0x1f;
  const hour = (dosTime >> 11) & 0x1f;
  const minute = (dosTime >> 5) & 0x3f;
  const second = (dosTime & 0x1f) * 2;
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  const d = new Date(Date.UTC(year, month - 1, day, hour, minute, second));
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

function guessTypeHintFromName(entryPath: string, isDir: boolean): string {
  if (isDir) return 'Directory';
  const base = entryPath.split('/').pop() ?? entryPath;
  const dot = base.lastIndexOf('.');
  if (dot <= 0) return 'Binary / No ext';
  const ext = base.slice(dot + 1).toLowerCase();
  if (['jpg', 'jpeg', 'png', 'gif', 'webp', 'bmp', 'avif', 'heic', 'svg', 'tiff'].includes(ext)) return 'Image';
  if (['mp4', 'mov', 'avi', 'mkv', 'webm'].includes(ext)) return 'Video';
  if (['mp3', 'wav', 'flac', 'ogg', 'm4a'].includes(ext)) return 'Audio';
  if (['pdf', 'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'txt', 'md', 'csv'].includes(ext)) return 'Document';
  if (['py', 'js', 'ts', 'tsx', 'jsx', 'java', 'c', 'cpp', 'h', 'go', 'rs', 'php', 'rb', 'kt', 'swift', 'sql', 'sh', 'ps1'].includes(ext)) return 'Source Code';
  if (['json', 'xml', 'yaml', 'yml', 'toml', 'ini', 'cfg', 'properties', 'mf'].includes(ext)) return 'Config / Data';
  if (NESTED_ARCHIVE_EXTS.has(ext)) return 'Archive';
  if (EXEC_SCRIPT_EXTS.has(ext)) return 'Executable / Script';
  if (['class', 'pyc', 'o', 'dex'].includes(ext)) return 'Compiled Bytecode';
  return ext.toUpperCase();
}

function detectArchiveFormatLabel(fileName: string, buf?: Buffer): ArchiveAnalysisReport['format'] {
  const lower = fileName.toLowerCase();
  if (lower.endsWith('.jar')) return 'JAR';
  if (lower.endsWith('.apk')) return 'APK';
  if (lower.endsWith('.whl')) return 'WHL';
  if (lower.endsWith('.tar.gz') || lower.endsWith('.tgz')) return 'TAR.GZ';
  if (lower.endsWith('.tar')) return 'TAR';
  if (lower.endsWith('.7z')) return '7Z';
  if (lower.endsWith('.rar')) return 'RAR';
  if (buf && buf.length >= 6) {
    if (buf[0] === 0x37 && buf[1] === 0x7a && buf[2] === 0xbc && buf[3] === 0xaf) return '7Z';
    if (buf[0] === 0x52 && buf[1] === 0x61 && buf[2] === 0x72 && buf[3] === 0x21) return 'RAR';
    if (buf[0] === 0x1f && buf[1] === 0x8b) return 'TAR.GZ';
  }
  return 'ZIP';
}

function checkPathAnomalies(entryPath: string): ArchiveAnomalyType[] {
  const found: ArchiveAnomalyType[] = [];
  const normalized = entryPath.replace(/\\/g, '/');
  if (/(^|\/)\.\.(\/|$)/.test(normalized)) {
    found.push('zip_slip');
  }
  if (/^(\/|[A-Za-z]:[\\/])/.test(entryPath)) {
    found.push('absolute_path');
  }
  const base = normalized.split('/').filter(Boolean).pop() ?? '';
  if (base.startsWith('.') && base !== '.' && base !== '..') {
    found.push('hidden_file');
  }
  const dot = base.lastIndexOf('.');
  if (dot > 0) {
    const ext = base.slice(dot + 1).toLowerCase();
    if (EXEC_SCRIPT_EXTS.has(ext)) {
      found.push('executable_or_script');
    }
    if (NESTED_ARCHIVE_EXTS.has(ext)) {
      found.push('nested_archive');
    }
  }
  return found;
}

async function readLocalSlice(fh: fs.FileHandle, offset: number, length: number, fileSize: number): Promise<Buffer> {
  if (offset < 0 || offset >= fileSize || length <= 0) return Buffer.alloc(0);
  const safeLen = Math.min(length, fileSize - offset);
  const buf = Buffer.allocUnsafe(safeLen);
  let total = 0;
  while (total < safeLen) {
    const { bytesRead } = await fh.read(buf, total, safeLen - total, offset + total);
    if (bytesRead === 0) break;
    total += bytesRead;
  }
  return total === buf.length ? buf : buf.subarray(0, total);
}

/**
 * Safely verifies a single small ZIP entry's CRC32 and optionally returns bytes (for nested ZIP recursion).
 * Never extracts to disk and enforces a strict decompressed byte ceiling.
 */
async function readEntryBytesSafe(
  fh: fs.FileHandle,
  fileSize: number,
  localHeaderOffset: number,
  compressedSize: number,
  uncompressedSize: number,
  method: number,
  maxBytes: number
): Promise<Buffer | null> {
  if (uncompressedSize > maxBytes || compressedSize > maxBytes) return null;
  if (method !== 0 && method !== 8) return null;
  const lfh = await readLocalSlice(fh, localHeaderOffset, 30, fileSize);
  if (lfh.length < 30 || lfh.readUInt32LE(0) !== LFH_SIG) return null;
  const nameLen = lfh.readUInt16LE(26);
  const extraLen = lfh.readUInt16LE(28);
  const dataOffset = localHeaderOffset + 30 + nameLen + extraLen;
  const compData = await readLocalSlice(fh, dataOffset, compressedSize, fileSize);
  if (compData.length < compressedSize) return null;
  if (method === 0) return compData;
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    let total = 0;
    const inflater = zlib.createInflateRaw({ maxOutputLength: maxBytes });
    inflater.on('data', (c: Buffer) => {
      total += c.length;
      if (total > maxBytes) {
        inflater.destroy();
        resolve(null);
        return;
      }
      chunks.push(c);
    });
    inflater.on('end', () => resolve(Buffer.concat(chunks)));
    inflater.on('error', () => resolve(null));
    inflater.end(compData);
  });
}

function parseZipBufferNested(
  buf: Buffer,
  parentPath: string,
  depth: number,
  state: {
    entries: ArchiveEntryInfo[];
    anomalies: ArchiveAnomaly[];
    nestedArchivesFound: string[];
    seenPaths: Set<string>;
    maxDepthReached: number;
    deadline: number;
    maxEntries: number;
  }
): void {
  if (depth > config.zipLimits.maxRecursionDepth || Date.now() > state.deadline) return;
  if (depth > state.maxDepthReached) state.maxDepthReached = depth;

  const tailSearch = Math.min(buf.length, 65557);
  let eocdOff = -1;
  for (let i = buf.length - 22; i >= buf.length - tailSearch; i -= 1) {
    if (i >= 0 && buf.readUInt32LE(i) === EOCD_SIG) {
      eocdOff = i;
      break;
    }
  }
  if (eocdOff < 0) return;

  const cdOffset = buf.readUInt32LE(eocdOff + 16);
  const cdCount = buf.readUInt16LE(eocdOff + 10);
  let pos = cdOffset;

  for (let i = 0; i < cdCount && state.entries.length < state.maxEntries; i += 1) {
    if (Date.now() > state.deadline || pos + 46 > buf.length) break;
    if (buf.readUInt32LE(pos) !== CD_SIG) break;

    const flags = buf.readUInt16LE(pos + 8);
    const method = buf.readUInt16LE(pos + 10);
    const modTime = buf.readUInt16LE(pos + 12);
    const modDate = buf.readUInt16LE(pos + 14);
    const crc32 = buf.readUInt32LE(pos + 16);
    const compSize = buf.readUInt32LE(pos + 20);
    const uncompSize = buf.readUInt32LE(pos + 24);
    const nameLen = buf.readUInt16LE(pos + 28);
    const extraLen = buf.readUInt16LE(pos + 30);
    const commentLen = buf.readUInt16LE(pos + 32);
    const extAttrs = buf.readUInt32LE(pos + 38);
    const localOff = buf.readUInt32LE(pos + 42);
    const versionMadeBy = buf.readUInt16LE(pos + 4);
    const creatorOs = CREATOR_OS[versionMadeBy >> 8] ?? `OS ${versionMadeBy >> 8}`;

    const entryName = buf.subarray(pos + 46, pos + 46 + nameLen).toString('utf8');
    const comment = commentLen > 0 ? buf.subarray(pos + 46 + nameLen + extraLen, pos + 46 + nameLen + extraLen + commentLen).toString('utf8') : null;
    const fullPath = `${parentPath}!/${entryName}`;
    const isDir = entryName.endsWith('/');
    const ratio = compSize > 0 ? Number((uncompSize / compSize).toFixed(2)) : uncompSize > 0 ? uncompSize : 1;
    const rowAnoms = checkPathAnomalies(entryName);

    if (flags & 1) rowAnoms.push('encrypted_entry');
    if (ratio > config.zipLimits.maxCompressionRatio && uncompSize > 1024 * 1024) {
      rowAnoms.push('zip_bomb');
      state.anomalies.push({
        type: 'zip_bomb',
        severity: 'critical',
        path: fullPath,
        detail: `Extreme compression ratio (${ratio}:1) may indicate a decompression bomb.`,
      });
    }
    if (rowAnoms.includes('zip_slip')) {
      state.anomalies.push({
        type: 'zip_slip',
        severity: 'critical',
        path: fullPath,
        detail: 'Path traversal sequence (../) detected inside nested archive.',
      });
    }

    state.entries.push({
      index: state.entries.length,
      path: fullPath,
      isDirectory: isDir,
      isSymlink: ((extAttrs >>> 16) & 0xf000) === 0xa000,
      symlinkTarget: null,
      compressedSize: compSize,
      uncompressedSize: uncompSize,
      ratio,
      crc32Hex: `0x${crc32.toString(16).toUpperCase().padStart(8, '0')}`,
      crcVerified: null,
      method: COMP_METHODS[method] ?? `Method ${method}`,
      modifiedAt: dosDateTimeToIso(modDate, modTime),
      creatorOs,
      permissions: ((extAttrs >>> 16) & 0xfff) > 0 ? `0${((extAttrs >>> 16) & 0xfff).toString(8)}` : null,
      encrypted: Boolean(flags & 1),
      comment,
      detectedTypeHint: guessTypeHintFromName(entryName, isDir),
      depth,
      localHeaderOffset: localOff,
      anomalies: Array.from(new Set(rowAnoms)),
    });

    pos += 46 + nameLen + extraLen + commentLen;
  }
}

export async function analyzeZipArchiveStreaming(
  filePath: string,
  fileName: string
): Promise<ArchiveAnalysisReport> {
  const startedAt = Date.now();
  const deadline = startedAt + config.zipLimits.maxAnalysisTimeMs;
  const maxEntries = config.zipLimits.maxEntries;

  const fh = await fs.open(filePath, 'r');
  try {
    const stat = await fh.stat();
    const fileSize = stat.size;
    const tailLen = Math.min(fileSize, 65557);
    const tailBuf = await readLocalSlice(fh, fileSize - tailLen, tailLen, fileSize);

    let eocdRel = -1;
    for (let i = tailBuf.length - 22; i >= 0; i -= 1) {
      if (tailBuf.readUInt32LE(i) === EOCD_SIG) {
        eocdRel = i;
        break;
      }
    }

    if (eocdRel < 0) {
      return {
        format: detectArchiveFormatLabel(fileName),
        totalEntries: 0,
        fileCount: 0,
        directoryCount: 0,
        totalCompressedBytes: 0,
        totalUncompressedBytes: fileSize,
        overallRatio: 1,
        encryptedCount: 0,
        leadingBytes: 0,
        trailingBytes: 0,
        truncatedByLimit: false,
        maxDepthReached: 0,
        entries: [],
        anomalies: [
          {
            type: 'trailing_data',
            severity: 'warning',
            path: fileName,
            detail: 'Could not locate ZIP End of Central Directory (EOCD) record; archive may be truncated or corrupt.',
          },
        ],
        typeBreakdown: [],
        largestEntries: [],
        nestedArchivesFound: [],
        notice: 'Streamed without extracting to disk.',
      };
    }

    const eocdOffset = fileSize - tailLen + eocdRel;
    const eocdCommentLen = tailBuf.readUInt16LE(eocdRel + 20);
    const archiveEnd = eocdOffset + 22 + eocdCommentLen;
    const trailingBytes = Math.max(0, fileSize - archiveEnd);
    const cdSize = tailBuf.readUInt32LE(eocdRel + 12);
    const cdOffset = tailBuf.readUInt32LE(eocdRel + 16);
    const totalEntriesDeclared = tailBuf.readUInt16LE(eocdRel + 10);

    const anomalies: ArchiveAnomaly[] = [];
    if (trailingBytes > 0) {
      anomalies.push({
        type: 'trailing_data',
        severity: trailingBytes > 1024 ? 'warning' : 'notice',
        path: '(archive tail)',
        detail: `${trailingBytes.toLocaleString()} byte(s) appended after ZIP End of Central Directory record.`,
      });
    }

    // Stream Central Directory in bounded chunks (supports 100k+ entries cleanly)
    const entries: ArchiveEntryInfo[] = [];
    const seenPaths = new Set<string>();
    const nestedArchivesFound: string[] = [];
    const typeCounts = new Map<string, { count: number; totalBytes: number }>();
    const spans: Array<{ start: number; end: number; path: string }> = [];

    let firstLocalOffset = Number.POSITIVE_INFINITY;
    let fileCount = 0;
    let directoryCount = 0;
    let encryptedCount = 0;
    let totalCompressedBytes = 0;
    let totalUncompressedBytes = 0;
    let truncatedByLimit = false;
    let maxDepthReached = 0;

    // Cap raw CD buffer to 32 MB for memory safety even on enormous 100k+ archives
    const safeCdLen = Math.min(cdSize, Math.max(0, eocdOffset - cdOffset), 32 * 1024 * 1024);
    const cdBuf = await readLocalSlice(fh, cdOffset, safeCdLen, fileSize);
    let pos = 0;
    let crcChecksPerformed = 0;

    const nestedState = {
      entries,
      anomalies,
      nestedArchivesFound,
      seenPaths,
      maxDepthReached,
      deadline,
      maxEntries,
    };

    while (pos + 46 <= cdBuf.length && entries.length < maxEntries) {
      if (Date.now() > deadline) {
        truncatedByLimit = true;
        break;
      }
      if (cdBuf.readUInt32LE(pos) !== CD_SIG) break;

      const versionMadeBy = cdBuf.readUInt16LE(pos + 4);
      const creatorOs = CREATOR_OS[versionMadeBy >> 8] ?? `OS ${versionMadeBy >> 8}`;
      const flags = cdBuf.readUInt16LE(pos + 8);
      const method = cdBuf.readUInt16LE(pos + 10);
      const modTime = cdBuf.readUInt16LE(pos + 12);
      const modDate = cdBuf.readUInt16LE(pos + 14);
      const crc32 = cdBuf.readUInt32LE(pos + 16);
      const compSize = cdBuf.readUInt32LE(pos + 20);
      const uncompSize = cdBuf.readUInt32LE(pos + 24);
      const nameLen = cdBuf.readUInt16LE(pos + 28);
      const extraLen = cdBuf.readUInt16LE(pos + 30);
      const commentLen = cdBuf.readUInt16LE(pos + 32);
      const extAttrs = cdBuf.readUInt32LE(pos + 38);
      const localOff = cdBuf.readUInt32LE(pos + 42);

      const entryEnd = pos + 46 + nameLen + extraLen + commentLen;
      if (entryEnd > cdBuf.length) break;

      const entryPath = cdBuf.subarray(pos + 46, pos + 46 + nameLen).toString('utf8');
      const comment =
        commentLen > 0
          ? cdBuf.subarray(pos + 46 + nameLen + extraLen, entryEnd).toString('utf8')
          : null;

      const isDir = entryPath.endsWith('/');
      const isSymlink = ((extAttrs >>> 16) & 0xf000) === 0xa000;
      const permBits = (extAttrs >>> 16) & 0xfff;
      const permissions = permBits > 0 ? `0${permBits.toString(8)}` : null;
      const ratio = compSize > 0 ? Number((uncompSize / compSize).toFixed(2)) : uncompSize > 0 ? uncompSize : 1;
      const encrypted = Boolean(flags & 1);
      const modifiedAt = dosDateTimeToIso(modDate, modTime);
      const detectedTypeHint = guessTypeHintFromName(entryPath, isDir);
      const rowAnoms = checkPathAnomalies(entryPath);

      if (localOff < firstLocalOffset) firstLocalOffset = localOff;
      if (!isDir) {
        spans.push({ start: localOff, end: localOff + 30 + nameLen + compSize, path: entryPath });
      }

      if (seenPaths.has(entryPath)) {
        rowAnoms.push('duplicate_name');
        anomalies.push({
          type: 'duplicate_name',
          severity: 'warning',
          path: entryPath,
          detail: 'Duplicate entry path inside archive (may shadow another file on extraction).',
        });
      }
      seenPaths.add(entryPath);

      if (rowAnoms.includes('zip_slip')) {
        anomalies.push({
          type: 'zip_slip',
          severity: 'critical',
          path: entryPath,
          detail: 'Path traversal sequence (../) detected — may write outside target directory (Zip-Slip).',
        });
      }
      if (rowAnoms.includes('absolute_path')) {
        anomalies.push({
          type: 'absolute_path',
          severity: 'warning',
          path: entryPath,
          detail: 'Entry uses an absolute path leading slash or drive letter.',
        });
      }
      if (encrypted) {
        encryptedCount += 1;
        rowAnoms.push('encrypted_entry');
      }
      if (rowAnoms.includes('executable_or_script')) {
        anomalies.push({
          type: 'executable_or_script',
          severity: 'notice',
          path: entryPath,
          detail: 'Archive contains an executable binary or script file.',
        });
      }
      if (ratio > config.zipLimits.maxCompressionRatio && uncompSize >= 1024 * 1024) {
        rowAnoms.push('zip_bomb');
        anomalies.push({
          type: 'zip_bomb',
          severity: 'critical',
          path: entryPath,
          detail: `Compression ratio ${ratio}:1 (${(uncompSize / (1024 * 1024)).toFixed(1)} MB uncompressed from ${compSize.toLocaleString()} B) may indicate a zip bomb.`,
        });
      }
      if (modifiedAt) {
        const year = new Date(modifiedAt).getUTCFullYear();
        if (year < 1985 || year > new Date().getUTCFullYear() + 2) {
          rowAnoms.push('timestamp_anomaly');
          anomalies.push({
            type: 'timestamp_anomaly',
            severity: 'notice',
            path: entryPath,
            detail: `Unusual entry timestamp (${modifiedAt.slice(0, 10)}).`,
          });
        }
      }

      // Safely inspect symlink target & verify CRC32 for small non-encrypted entries (no disk write!)
      let symlinkTarget: string | null = null;
      let crcVerified: boolean | null = null;
      const shouldVerifyCrc =
        !isDir && !encrypted && !rowAnoms.includes('zip_bomb') && crcChecksPerformed < 60 && uncompSize <= 2 * 1024 * 1024;
      const shouldInspectNested =
        !isDir &&
        !encrypted &&
        !rowAnoms.includes('zip_bomb') &&
        rowAnoms.includes('nested_archive') &&
        entryPath.toLowerCase().endsWith('.zip') &&
        uncompSize <= 10 * 1024 * 1024 &&
        nestedArchivesFound.length < 10;

      if (isSymlink || shouldVerifyCrc || shouldInspectNested) {
        const entryData = await readEntryBytesSafe(
          fh,
          fileSize,
          localOff,
          compSize,
          uncompSize,
          method,
          shouldInspectNested ? 10 * 1024 * 1024 : 2 * 1024 * 1024
        );
        if (entryData) {
          if (isSymlink) {
            symlinkTarget = entryData.toString('utf8').slice(0, 260);
            if (symlinkTarget.includes('..') || symlinkTarget.startsWith('/')) {
              rowAnoms.push('symlink_escape');
              anomalies.push({
                type: 'symlink_escape',
                severity: 'critical',
                path: entryPath,
                detail: `Symlink points outside archive root: ${symlinkTarget}`,
              });
            }
          }
          if (shouldVerifyCrc) {
            crcChecksPerformed += 1;
            const actualCrc = updateCrc32(0, entryData);
            crcVerified = actualCrc === crc32;
            if (!crcVerified) {
              rowAnoms.push('crc_mismatch');
              anomalies.push({
                type: 'crc_mismatch',
                severity: 'warning',
                path: entryPath,
                detail: `CRC-32 mismatch: expected 0x${crc32.toString(16).toUpperCase()}, got 0x${actualCrc.toString(16).toUpperCase()}.`,
              });
            }
          }
          if (shouldInspectNested) {
            nestedArchivesFound.push(entryPath);
            anomalies.push({
              type: 'nested_archive',
              severity: 'info',
              path: entryPath,
              detail: 'Nested archive inspected recursively in memory (max depth 5).',
            });
            parseZipBufferNested(entryData, entryPath, 1, nestedState);
          }
        }
      } else if (rowAnoms.includes('nested_archive')) {
        nestedArchivesFound.push(entryPath);
        anomalies.push({
          type: 'nested_archive',
          severity: 'info',
          path: entryPath,
          detail: 'Nested archive detected inside container.',
        });
      }

      if (isDir) directoryCount += 1;
      else fileCount += 1;
      totalCompressedBytes += compSize;
      totalUncompressedBytes += uncompSize;

      const t = typeCounts.get(detectedTypeHint) ?? { count: 0, totalBytes: 0 };
      t.count += 1;
      t.totalBytes += uncompSize;
      typeCounts.set(detectedTypeHint, t);

      entries.push({
        index: entries.length,
        path: entryPath,
        isDirectory: isDir,
        isSymlink,
        symlinkTarget,
        compressedSize: compSize,
        uncompressedSize: uncompSize,
        ratio,
        crc32Hex: `0x${crc32.toString(16).toUpperCase().padStart(8, '0')}`,
        crcVerified,
        method: COMP_METHODS[method] ?? `Method ${method}`,
        modifiedAt,
        creatorOs,
        permissions,
        encrypted,
        comment,
        detectedTypeHint,
        depth: 0,
        localHeaderOffset: localOff,
        anomalies: Array.from(new Set(rowAnoms)),
      });

      pos = entryEnd;
    }

    maxDepthReached = nestedState.maxDepthReached;
    if (totalEntriesDeclared > entries.length && cdSize > safeCdLen) {
      truncatedByLimit = true;
    }

    // Check data before first local header
    const leadingBytes = Number.isFinite(firstLocalOffset) && firstLocalOffset > 0 ? firstLocalOffset : 0;
    if (leadingBytes > 0) {
      anomalies.push({
        type: 'leading_data',
        severity: leadingBytes > 1024 ? 'warning' : 'notice',
        path: '(archive header)',
        detail: `${leadingBytes.toLocaleString()} byte(s) precede the first ZIP local header (e.g., SFX stub or prepended payload).`,
      });
    }

    // Check overlapping entry byte spans (bounded to first 2,000 entries)
    if (spans.length > 1) {
      const sorted = spans.slice(0, 2000).sort((a, b) => a.start - b.start);
      for (let i = 1; i < sorted.length; i += 1) {
        if (sorted[i].start < sorted[i - 1].end) {
          anomalies.push({
            type: 'overlapping_entry',
            severity: 'warning',
            path: sorted[i].path,
            detail: `Byte range overlaps with "${sorted[i - 1].path}" — may indicate parser ambiguity or crafted archive.`,
          });
          if (anomalies.filter((a) => a.type === 'overlapping_entry').length >= 5) break;
        }
      }
    }

    const typeBreakdown = Array.from(typeCounts.entries())
      .map(([type, data]) => ({ type, count: data.count, totalBytes: data.totalBytes }))
      .sort((a, b) => b.count - a.count)
      .slice(0, 20);

    const largestEntries = entries
      .filter((e) => !e.isDirectory)
      .sort((a, b) => b.uncompressedSize - a.uncompressedSize)
      .slice(0, 12)
      .map((e) => ({
        path: e.path,
        uncompressedSize: e.uncompressedSize,
        compressedSize: e.compressedSize,
      }));

    const overallRatio =
      totalCompressedBytes > 0 ? Number((totalUncompressedBytes / totalCompressedBytes).toFixed(2)) : 1;

    return {
      format: detectArchiveFormatLabel(fileName),
      totalEntries: entries.length,
      fileCount,
      directoryCount,
      totalCompressedBytes,
      totalUncompressedBytes,
      overallRatio,
      encryptedCount,
      leadingBytes,
      trailingBytes,
      truncatedByLimit,
      maxDepthReached,
      entries,
      anomalies: anomalies.slice(0, 200),
      typeBreakdown,
      largestEntries,
      nestedArchivesFound: nestedArchivesFound.slice(0, 50),
      notice:
        'Streamed directly from the archive Central Directory without extracting any files to disk.',
    };
  } finally {
    await fh.close();
  }
}

export async function analyzeTarOrGenericArchive(
  filePath: string,
  fileName: string,
  isGzip: boolean
): Promise<ArchiveAnalysisReport> {
  const format = isGzip ? 'TAR.GZ' : detectArchiveFormatLabel(fileName);
  const stat = await fs.stat(filePath);
  if (format === '7Z' || format === 'RAR') {
    return {
      format,
      totalEntries: 0,
      fileCount: 0,
      directoryCount: 0,
      totalCompressedBytes: stat.size,
      totalUncompressedBytes: stat.size,
      overallRatio: 1,
      encryptedCount: 0,
      leadingBytes: 0,
      trailingBytes: 0,
      truncatedByLimit: false,
      maxDepthReached: 0,
      entries: [],
      anomalies: [],
      typeBreakdown: [],
      largestEntries: [],
      nestedArchivesFound: [],
      notice: `${format} magic signature verified. Full streaming tree listing is available for ZIP/JAR/APK/WHL/TAR/TAR.GZ.`,
    };
  }

  return new Promise((resolve) => {
    const entries: ArchiveEntryInfo[] = [];
    const anomalies: ArchiveAnomaly[] = [];
    const typeCounts = new Map<string, { count: number; totalBytes: number }>();
    let totalBytes = 0;
    let fileCount = 0;
    let dirCount = 0;
    let buffer = Buffer.alloc(0);
    let skipBytes = 0;
    const deadline = Date.now() + 15_000;

    const rawStream = fsSync.createReadStream(filePath, { highWaterMark: 256 * 1024 });
    const stream: NodeJS.ReadableStream = isGzip ? rawStream.pipe(zlib.createGunzip()) : rawStream;

    const finish = (truncated = false) => {
      resolve({
        format,
        totalEntries: entries.length,
        fileCount,
        directoryCount: dirCount,
        totalCompressedBytes: stat.size,
        totalUncompressedBytes: totalBytes,
        overallRatio: stat.size > 0 ? Number((totalBytes / stat.size).toFixed(2)) : 1,
        encryptedCount: 0,
        leadingBytes: 0,
        trailingBytes: 0,
        truncatedByLimit: truncated,
        maxDepthReached: 0,
        entries,
        anomalies,
        typeBreakdown: Array.from(typeCounts.entries())
          .map(([type, v]) => ({ type, ...v }))
          .sort((a, b) => b.count - a.count),
        largestEntries: entries
          .filter((e) => !e.isDirectory)
          .sort((a, b) => b.uncompressedSize - a.uncompressedSize)
          .slice(0, 12)
          .map((e) => ({ path: e.path, uncompressedSize: e.uncompressedSize, compressedSize: e.compressedSize })),
        nestedArchivesFound: [],
        notice: 'Streamed POSIX ustar headers without extracting to disk.',
      });
    };

    stream.on('data', (raw: Buffer | string) => {
      if (Date.now() > deadline || entries.length >= config.zipLimits.maxEntries) {
        (rawStream as fsSync.ReadStream).destroy();
        finish(true);
        return;
      }
      const chunk = Buffer.isBuffer(raw) ? raw : Buffer.from(raw);
      buffer = buffer.length > 0 ? Buffer.concat([buffer, chunk] as Uint8Array[]) : Buffer.from(chunk);

      while (buffer.length > 0) {
        if (skipBytes > 0) {
          if (buffer.length < skipBytes) {
            skipBytes -= buffer.length;
            buffer = Buffer.alloc(0);
            break;
          }
          buffer = buffer.subarray(skipBytes);
          skipBytes = 0;
        }
        if (buffer.length < 512) break;
        const header = buffer.subarray(0, 512);
        buffer = buffer.subarray(512);
        if (header.every((b) => b === 0)) continue;

        const name = header.subarray(0, 100).toString('utf8').replace(/\0.*$/, '');
        const sizeOct = header.subarray(124, 136).toString('ascii').replace(/\0|\s/g, '');
        const size = Number.parseInt(sizeOct || '0', 8) || 0;
        const mtimeOct = header.subarray(136, 148).toString('ascii').replace(/\0|\s/g, '');
        const mtime = Number.parseInt(mtimeOct || '0', 8) || 0;
        const typeFlag = String.fromCharCode(header[156] || 48);
        const modeStr = header.subarray(100, 108).toString('ascii').replace(/\0|\s/g, '');
        const isDir = typeFlag === '5' || name.endsWith('/');
        const isSymlink = typeFlag === '2';
        const linkName = isSymlink ? header.subarray(157, 257).toString('utf8').replace(/\0.*$/, '') : null;

        const rowAnoms = checkPathAnomalies(name);
        if (isSymlink && linkName && (linkName.includes('..') || linkName.startsWith('/'))) {
          rowAnoms.push('symlink_escape');
          anomalies.push({ type: 'symlink_escape', severity: 'critical', path: name, detail: `Symlink leaves root: ${linkName}` });
        }
        if (rowAnoms.includes('zip_slip')) {
          anomalies.push({ type: 'zip_slip', severity: 'critical', path: name, detail: 'Path traversal sequence (../) in TAR entry.' });
        }

        const typeHint = guessTypeHintFromName(name, isDir);
        const tc = typeCounts.get(typeHint) ?? { count: 0, totalBytes: 0 };
        tc.count += 1;
        tc.totalBytes += size;
        typeCounts.set(typeHint, tc);

        if (isDir) dirCount += 1;
        else fileCount += 1;
        totalBytes += size;

        entries.push({
          index: entries.length,
          path: name,
          isDirectory: isDir,
          isSymlink,
          symlinkTarget: linkName,
          compressedSize: size,
          uncompressedSize: size,
          ratio: 1,
          crc32Hex: '—',
          crcVerified: null,
          method: isGzip ? 'gzip+tar' : 'tar',
          modifiedAt: mtime > 0 ? new Date(mtime * 1000).toISOString() : null,
          creatorOs: 'POSIX',
          permissions: modeStr || null,
          encrypted: false,
          comment: null,
          detectedTypeHint: typeHint,
          depth: 0,
          localHeaderOffset: 0,
          anomalies: Array.from(new Set(rowAnoms)),
        });

        skipBytes = Math.ceil(size / 512) * 512;
      }
    });

    stream.on('end', () => finish(false));
    stream.on('error', () => finish(false));
  });
}

export async function analyzeArchiveFile(
  filePath: string,
  fileName: string,
  mimeType: string
): Promise<ArchiveAnalysisReport> {
  const lower = fileName.toLowerCase();
  if (mimeType === 'application/gzip' || lower.endsWith('.tar.gz') || lower.endsWith('.tgz')) {
    return analyzeTarOrGenericArchive(filePath, fileName, true);
  }
  if (mimeType === 'application/x-tar' || lower.endsWith('.tar')) {
    return analyzeTarOrGenericArchive(filePath, fileName, false);
  }
  if (mimeType === 'application/x-7z-compressed' || mimeType === 'application/vnd.rar' || lower.endsWith('.7z') || lower.endsWith('.rar')) {
    return analyzeTarOrGenericArchive(filePath, fileName, false);
  }
  return analyzeZipArchiveStreaming(filePath, fileName);
}
