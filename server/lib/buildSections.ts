import type {
  ArchiveAnalysisReport,
  AudioMetadata,
  BinaryAnalysisReport,
  CodeAnalysisReport,
  DocumentMetadata,
  ExtendedFormatReport,
  FileInfoMetadata,
  GpsMetadata,
  ImageMetadata,
  MetadataConflict,
  MetadataEntry,
  MetadataOrigin,
  MetadataSectionGroup,
  ToolSource,
  VideoMetadata,
} from '../../src/types/metadata';
import { isSensitiveTagKey } from './privacy';

const TAG_TOOLTIPS: Record<string, string> = {
  'file.crc32': '32-bit cyclic redundancy check commonly used inside ZIP, PNG, and archive headers for quick corruption detection.',
  'file.md5': '128-bit cryptographic digest computed over the entire file. Useful for legacy identity checks (not collision-resistant).',
  'file.sha1': '160-bit cryptographic digest computed over the file bytes (legacy compatibility).',
  'file.sha256': '256-bit SHA-2 cryptographic digest uniquely identifying exact file contents.',
  'file.sha384': '384-bit SHA-2 digest offering high security margin and strong alignment on 64-bit CPUs.',
  'file.sha512': '512-bit SHA-2 cryptographic digest for high-assurance integrity verification.',
  'file.sha3_256': '256-bit Keccak/SHA-3 sponge digest structurally independent of SHA-2.',
  'file.sha3_512': '512-bit Keccak/SHA-3 sponge digest structurally independent of SHA-2.',
  'file.blake2b512': '512-bit BLAKE2b digest designed for speed and cryptographic robustness on 64-bit platforms.',
  'file.blake3': '256-bit parallel Merkle-tree cryptographic digest optimized for large-file forensic hashing.',
  'file.perceptualHash': '64-bit difference hash (dHash) comparing adjacent horizontal pixel gradients. Similar images yield close hashes.',
  'file.aHash': '64-bit average hash (aHash) comparing each 8×8 luminance pixel against the frame mean.',
  'file.pHash': '64-bit perceptual DCT hash (pHash) computed from the low-frequency 8×8 discrete cosine transform block.',
  'exif.dateTimeOriginal': 'Original shutter capture timestamp stored by the camera, preserved with its raw timezone offset when present.',
  'exif.bodySerialNumber': 'Factory serial number of the camera body; can link separate photos to one device.',
  'exif.makerNote': 'Proprietary camera-manufacturer binary block containing undocumented shooting parameters.',
  'gps.latitude': 'North/South angular coordinate embedded at capture time.',
  'gps.longitude': 'East/West angular coordinate embedded at capture time.',
  'video.rotation': 'Display matrix rotation flag telling players how to orient the frame without re-encoding.',
  'document.hasJavaScript': 'Flags /JavaScript or /JS entries inside a PDF that could trigger scripts in some viewers.',
  'document.hasTrackedChanges': 'Detects OOXML revision tags (<w:ins>, <w:del>) that may retain deleted text or reviewer names.',
};

interface EntryOptions {
  group?: string;
  tag?: string;
  tagId?: string;
  rawValue?: string | null;
  source?: ToolSource;
  origin?: MetadataOrigin;
  sensitive?: boolean;
  sensitiveReason?: MetadataEntry['sensitiveReason'];
  mono?: boolean;
  description?: string;
  conflicts?: MetadataConflict[];
}

function pushEntry(
  target: MetadataEntry[],
  key: string,
  label: string,
  value: string | number | boolean | null | undefined,
  opts: EntryOptions = {}
): void {
  if (value === null || value === undefined) return;
  const interpreted = typeof value === 'boolean' ? (value ? 'Yes' : 'No') : String(value).trim();
  if (!interpreted) return;

  const conflictObj = opts.conflicts?.find((c) => c.field === key);

  target.push({
    key,
    label,
    value: interpreted,
    interpretedValue: interpreted,
    rawValue: opts.rawValue !== undefined && opts.rawValue !== null ? String(opts.rawValue) : interpreted,
    group: opts.group,
    tag: opts.tag,
    tagId: opts.tagId,
    source: opts.source ?? 'ExifTool',
    origin: opts.origin ?? 'stored',
    description: opts.description ?? TAG_TOOLTIPS[key],
    conflict: conflictObj?.values,
    sensitive: opts.sensitive,
    sensitiveReason: opts.sensitiveReason,
    mono: opts.mono,
  });
}

function humanizeTagKey(key: string): string {
  return key
    .replace(/[_-]+/g, ' ')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^\w/, (c) => c.toUpperCase());
}

export function buildMetadataSections(params: {
  file: FileInfoMetadata;
  image: ImageMetadata | null;
  video: VideoMetadata | null;
  audio: AudioMetadata | null;
  document: DocumentMetadata | null;
  gps: GpsMetadata | null;
  rawExifTool: Record<string, string | number | boolean | null> | null;
  interpretedExifTool: Record<string, string | number | boolean | null> | null;
  conflicts: MetadataConflict[];
  codeReport?: CodeAnalysisReport | null;
  binaryReport?: BinaryAnalysisReport | null;
  archiveReport?: ArchiveAnalysisReport | null;
  extendedFormat?: ExtendedFormatReport | null;
}): MetadataSectionGroup[] {
  const { file, image, video, audio, document, gps, rawExifTool, interpretedExifTool, conflicts, codeReport, binaryReport, archiveReport, extendedFormat } = params;
  const sections: MetadataSectionGroup[] = [];
  const etRaw = rawExifTool ?? {};

  // 1. File Information (Derived vs Stored)
  const fileEntries: MetadataEntry[] = [];
  pushEntry(fileEntries, 'file.name', 'File name', file.name, { group: 'File', tag: 'FileName', source: 'Filesystem', origin: 'stored' });
  pushEntry(fileEntries, 'file.size', 'File size', `${file.sizeFormatted} (${file.sizeBytes.toLocaleString()} bytes)`, {
    rawValue: String(file.sizeBytes),
    group: 'File',
    tag: 'FileSize',
    source: 'Filesystem',
    origin: 'stored',
    mono: true,
  });
  pushEntry(fileEntries, 'file.mimeType', 'Detected MIME type', file.mimeType, {
    group: 'Magic Bytes',
    tag: 'MIMEType',
    source: 'Binary Parser',
    origin: 'derived',
    mono: true,
  });
  pushEntry(fileEntries, 'file.signatureLabel', 'Binary signature', file.signatureLabel, {
    group: 'Magic Bytes',
    tag: 'Signature',
    source: 'Binary Parser',
    origin: 'derived',
    mono: true,
  });
  if (file.declaredMimeType && file.declaredMimeType !== file.mimeType) {
    pushEntry(fileEntries, 'file.declaredMimeType', 'Browser-declared MIME', file.declaredMimeType, {
      group: 'Upload',
      tag: 'DeclaredMIME',
      source: 'Filesystem',
      origin: 'derived',
      mono: true,
    });
  }
  pushEntry(fileEntries, 'file.detectedExtension', 'Detected extension', `.${file.detectedExtension}`, {
    rawValue: file.detectedExtension,
    group: 'Magic Bytes',
    tag: 'Extension',
    source: 'Binary Parser',
    origin: 'derived',
    mono: true,
  });
  pushEntry(fileEntries, 'file.declaredExtension', 'Uploaded extension', file.declaredExtension ? `.${file.declaredExtension}` : 'None', {
    rawValue: file.declaredExtension || '',
    group: 'Upload',
    tag: 'UploadedExt',
    source: 'Filesystem',
    origin: 'stored',
    mono: true,
  });
  if (file.extensionMismatch) {
    pushEntry(fileEntries, 'file.extensionMismatch', 'Extension check', `Mismatch — binary content is ${file.detectedExtension.toUpperCase()}`, {
      group: 'Integrity',
      tag: 'ExtMismatch',
      source: 'MetaScope',
      origin: 'derived',
    });
  }
  pushEntry(fileEntries, 'file.createdAt', 'Filesystem created', file.createdAt, { group: 'Filesystem', tag: 'BirthTime', source: 'Filesystem', origin: 'stored', mono: true });
  pushEntry(fileEntries, 'file.modifiedAt', 'Filesystem modified', file.modifiedAt, { group: 'Filesystem', tag: 'ModTime', source: 'Filesystem', origin: 'stored', mono: true });
  pushEntry(fileEntries, 'file.accessedAt', 'Filesystem accessed', file.accessedAt, { group: 'Filesystem', tag: 'AccessTime', source: 'Filesystem', origin: 'stored', mono: true });
  if (file.crc32) {
    pushEntry(fileEntries, 'file.crc32', 'CRC-32 checksum', file.crc32, { group: 'Checksum', tag: 'CRC32', source: 'Node Crypto', origin: 'derived', mono: true });
  }
  pushEntry(fileEntries, 'file.md5', 'MD5 hash', file.md5, { group: 'Checksum', tag: 'MD5', source: 'Node Crypto', origin: 'derived', mono: true });
  pushEntry(fileEntries, 'file.sha1', 'SHA-1 hash', file.sha1, { group: 'Checksum', tag: 'SHA1', source: 'Node Crypto', origin: 'derived', mono: true });
  pushEntry(fileEntries, 'file.sha256', 'SHA-256 hash', file.sha256, { group: 'Checksum', tag: 'SHA256', source: 'Node Crypto', origin: 'derived', mono: true });
  if (file.sha384) {
    pushEntry(fileEntries, 'file.sha384', 'SHA-384 hash', file.sha384, { group: 'Checksum', tag: 'SHA384', source: 'Node Crypto', origin: 'derived', mono: true });
  }
  if (file.sha512) {
    pushEntry(fileEntries, 'file.sha512', 'SHA-512 hash', file.sha512, { group: 'Checksum', tag: 'SHA512', source: 'Node Crypto', origin: 'derived', mono: true });
  }
  if (file.sha3_256) {
    pushEntry(fileEntries, 'file.sha3_256', 'SHA3-256 hash', file.sha3_256, { group: 'Checksum', tag: 'SHA3-256', source: 'Node Crypto', origin: 'derived', mono: true });
  }
  if (file.sha3_512) {
    pushEntry(fileEntries, 'file.sha3_512', 'SHA3-512 hash', file.sha3_512, { group: 'Checksum', tag: 'SHA3-512', source: 'Node Crypto', origin: 'derived', mono: true });
  }
  if (file.blake2b512) {
    pushEntry(fileEntries, 'file.blake2b512', 'BLAKE2b-512 hash', file.blake2b512, { group: 'Checksum', tag: 'BLAKE2b512', source: 'Node Crypto', origin: 'derived', mono: true });
  }
  if (file.blake3) {
    pushEntry(fileEntries, 'file.blake3', 'BLAKE3 hash', file.blake3, { group: 'Checksum', tag: 'BLAKE3', source: 'Node Crypto', origin: 'derived', mono: true });
  }
  if (file.fuzzyHash) {
    pushEntry(fileEntries, 'file.fuzzyHash', file.fuzzyHashAlgo || 'Similarity hash (fuzzy)', file.fuzzyHash, { group: 'Checksum', tag: 'FuzzyHash', source: 'MetaScope', origin: 'derived', mono: true });
  }
  if (file.perceptualHash) {
    pushEntry(fileEntries, 'file.perceptualHash', 'Perceptual hash (dHash)', file.perceptualHash, {
      group: 'Perceptual',
      tag: 'dHash64',
      source: 'MetaScope',
      origin: 'derived',
      mono: true,
    });
  }
  if (file.aHash) {
    pushEntry(fileEntries, 'file.aHash', 'Perceptual hash (aHash)', file.aHash, {
      group: 'Perceptual',
      tag: 'aHash64',
      source: 'MetaScope',
      origin: 'derived',
      mono: true,
    });
  }
  if (file.pHash) {
    pushEntry(fileEntries, 'file.pHash', 'Perceptual hash (pHash DCT)', file.pHash, {
      group: 'Perceptual',
      tag: 'pHash64',
      source: 'MetaScope',
      origin: 'derived',
      mono: true,
    });
  }
  if (file.analysisMode) {
    pushEntry(fileEntries, 'file.analysisMode', 'Analysis scan mode', file.analysisMode, {
      group: 'Inspection',
      tag: 'ScanMode',
      source: 'MetaScope',
      origin: 'derived',
      mono: true,
    });
  }

  sections.push({
    id: 'file',
    title: 'File Information',
    subtitle: 'Binary signature, filesystem timestamps, and derived cryptographic checksums',
    entries: fileEntries,
  });

  // 2. Image Properties
  if (image) {
    const imgEntries: MetadataEntry[] = [];
    if (image.width && image.height) {
      pushEntry(imgEntries, 'image.dimensions', 'Dimensions', `${image.width} × ${image.height} px`, {
        rawValue: `${image.width}x${image.height}`,
        group: 'File',
        tag: 'ImageSize',
        source: 'ExifTool',
        origin: 'stored',
        mono: true,
        conflicts,
      });
    }
    pushEntry(imgEntries, 'image.megapixels', 'Megapixels', image.megapixels, { group: 'Derived', tag: 'Megapixels', source: 'MetaScope', origin: 'derived', mono: true });
    pushEntry(imgEntries, 'image.aspectRatio', 'Aspect ratio', image.aspectRatio, { group: 'Derived', tag: 'AspectRatio', source: 'MetaScope', origin: 'derived', mono: true });
    pushEntry(imgEntries, 'image.colorSpace', 'Color space', image.colorSpace, {
      rawValue: etRaw['ExifIFD:ColorSpace'] !== undefined ? String(etRaw['ExifIFD:ColorSpace']) : undefined,
      group: 'EXIF',
      tag: 'ColorSpace',
      tagId: '0xA001',
      source: 'ExifTool',
      origin: 'stored',
    });
    pushEntry(imgEntries, 'image.bitDepth', 'Bit depth', image.bitDepth, { group: 'Header', tag: 'BitsPerSample', source: 'Binary Parser', origin: 'stored' });
    if (image.dpiX || image.dpiY) {
      const dpi = image.dpiX && image.dpiY && image.dpiX === image.dpiY
        ? `${image.dpiX} DPI`
        : `${image.dpiX ?? '—'} × ${image.dpiY ?? '—'} DPI`;
      pushEntry(imgEntries, 'image.dpi', 'Resolution (DPI)', dpi, {
        rawValue: `${image.dpiX ?? ''}x${image.dpiY ?? ''}`,
        group: 'IFD0',
        tag: 'XResolution/YResolution',
        tagId: '0x011A',
        source: 'ExifTool',
        origin: 'stored',
        mono: true,
      });
    }
    pushEntry(imgEntries, 'image.orientation', 'Orientation', image.orientation, {
      rawValue: etRaw['IFD0:Orientation'] !== undefined ? String(etRaw['IFD0:Orientation']) : undefined,
      group: 'IFD0',
      tag: 'Orientation',
      tagId: '0x0112',
      source: 'ExifTool',
      origin: 'stored',
    });
    if (image.hasAlpha !== null) {
      pushEntry(imgEntries, 'image.hasAlpha', 'Alpha channel', image.hasAlpha ? 'Present' : 'None', {
        group: 'Header',
        tag: 'HasAlpha',
        source: 'Binary Parser',
        origin: 'stored',
      });
    }
    if (imgEntries.length > 0) {
      sections.push({
        id: 'image',
        title: 'Image Properties',
        subtitle: 'Pixel geometry, encoding, resolution, and orientation',
        entries: imgEntries,
      });
    }

    // 3. Camera / Device (EXIF)
    if (image.exif) {
      const e = image.exif;
      const exifEntries: MetadataEntry[] = [];
      pushEntry(exifEntries, 'exif.make', 'Camera make', e.make, { group: 'IFD0', tag: 'Make', tagId: '0x010F', sensitive: true, sensitiveReason: 'device', conflicts });
      pushEntry(exifEntries, 'exif.model', 'Camera model', e.model, { group: 'IFD0', tag: 'Model', tagId: '0x0110', sensitive: true, sensitiveReason: 'device' });
      pushEntry(exifEntries, 'exif.lensMake', 'Lens make', e.lensMake, { group: 'ExifIFD', tag: 'LensMake', tagId: '0xA433', sensitive: true, sensitiveReason: 'device' });
      pushEntry(exifEntries, 'exif.lensModel', 'Lens model', e.lensModel, { group: 'ExifIFD', tag: 'LensModel', tagId: '0xA434', sensitive: true, sensitiveReason: 'device' });
      pushEntry(exifEntries, 'exif.bodySerialNumber', 'Body serial number', e.bodySerialNumber, { group: 'ExifIFD', tag: 'SerialNumber', tagId: '0xA431', sensitive: true, sensitiveReason: 'serial', mono: true });
      pushEntry(exifEntries, 'exif.lensSerialNumber', 'Lens serial number', e.lensSerialNumber, { group: 'ExifIFD', tag: 'LensSerialNumber', tagId: '0xA435', sensitive: true, sensitiveReason: 'serial', mono: true });
      pushEntry(exifEntries, 'exif.makerNote', 'MakerNote block', e.makerNotePresent ? `Present${e.makerNoteSizeBytes ? ` (${e.makerNoteSizeBytes} bytes)` : ''}` : null, {
        group: 'ExifIFD',
        tag: 'MakerNote',
        tagId: '0x927C',
        sensitive: true,
        sensitiveReason: 'device',
        mono: true,
      });
      if (exifEntries.length > 0) {
        sections.push({
          id: 'exif',
          title: 'Camera & Device',
          subtitle: 'Hardware identifiers, lenses, serial numbers, and manufacturer blocks',
          entries: exifEntries,
        });
      }

      // 4. Capture Settings & Timestamps
      const captureEntries: MetadataEntry[] = [];
      pushEntry(captureEntries, 'exif.dateTimeOriginal', 'Date taken (original)', e.dateTimeOriginalRaw || e.dateTimeOriginal, {
        rawValue: e.dateTimeOriginalRaw ?? e.dateTimeOriginal,
        group: 'ExifIFD',
        tag: 'DateTimeOriginal',
        tagId: '0x9003',
        mono: true,
      });
      pushEntry(captureEntries, 'exif.offsetTimeOriginal', 'Timezone offset (original)', e.offsetTimeOriginal, {
        group: 'ExifIFD',
        tag: 'OffsetTimeOriginal',
        tagId: '0x9011',
        mono: true,
      });
      pushEntry(captureEntries, 'exif.createDate', 'Create date', e.createDate, { group: 'ExifIFD', tag: 'CreateDate', tagId: '0x9004', mono: true });
      pushEntry(captureEntries, 'exif.modifyDate', 'Modify date', e.modifyDate, { group: 'IFD0', tag: 'ModifyDate', tagId: '0x0132', mono: true });
      pushEntry(captureEntries, 'exif.iso', 'ISO speed', e.iso, {
        rawValue: etRaw['ExifIFD:ISO'] !== undefined ? String(etRaw['ExifIFD:ISO']) : undefined,
        group: 'ExifIFD',
        tag: 'ISO',
        tagId: '0x8827',
        mono: true,
      });
      pushEntry(captureEntries, 'exif.aperture', 'Aperture', e.aperture, {
        rawValue: etRaw['ExifIFD:FNumber'] !== undefined ? String(etRaw['ExifIFD:FNumber']) : undefined,
        group: 'ExifIFD',
        tag: 'FNumber',
        tagId: '0x829D',
        mono: true,
      });
      pushEntry(captureEntries, 'exif.shutterSpeed', 'Shutter speed', e.shutterSpeed, {
        rawValue: etRaw['ExifIFD:ExposureTime'] !== undefined ? String(etRaw['ExifIFD:ExposureTime']) : undefined,
        group: 'ExifIFD',
        tag: 'ExposureTime',
        tagId: '0x829A',
        mono: true,
      });
      pushEntry(captureEntries, 'exif.focalLength', 'Focal length', e.focalLength, {
        rawValue: etRaw['ExifIFD:FocalLength'] !== undefined ? String(etRaw['ExifIFD:FocalLength']) : undefined,
        group: 'ExifIFD',
        tag: 'FocalLength',
        tagId: '0x920A',
        mono: true,
      });
      pushEntry(captureEntries, 'exif.focalLength35mm', '35mm equivalent', e.focalLength35mm, { group: 'ExifIFD', tag: 'FocalLengthIn35mmFormat', tagId: '0xA405', mono: true });
      pushEntry(captureEntries, 'exif.flash', 'Flash', e.flash, {
        rawValue: etRaw['ExifIFD:Flash'] !== undefined ? String(etRaw['ExifIFD:Flash']) : undefined,
        group: 'ExifIFD',
        tag: 'Flash',
        tagId: '0x9209',
      });
      pushEntry(captureEntries, 'exif.exposureProgram', 'Exposure program', e.exposureProgram, { group: 'ExifIFD', tag: 'ExposureProgram', tagId: '0x8822' });
      pushEntry(captureEntries, 'exif.exposureMode', 'Exposure mode', e.exposureMode, { group: 'ExifIFD', tag: 'ExposureMode', tagId: '0xA402' });
      pushEntry(captureEntries, 'exif.exposureCompensation', 'Exposure bias', e.exposureCompensation, { group: 'ExifIFD', tag: 'ExposureCompensation', tagId: '0x9204', mono: true });
      pushEntry(captureEntries, 'exif.meteringMode', 'Metering mode', e.meteringMode, { group: 'ExifIFD', tag: 'MeteringMode', tagId: '0x9207' });
      pushEntry(captureEntries, 'exif.whiteBalance', 'White balance', e.whiteBalance, { group: 'ExifIFD', tag: 'WhiteBalance', tagId: '0xA403' });
      if (captureEntries.length > 0) {
        sections.push({
          id: 'capture',
          title: 'Capture Settings',
          subtitle: 'Exposure triangle, optics, flash state, and unmodified capture timestamps',
          entries: captureEntries,
        });
      }

      // Software & Creator section
      const swEntries: MetadataEntry[] = [];
      pushEntry(swEntries, 'exif.software', 'Software', e.software, { group: 'IFD0', tag: 'Software', tagId: '0x0131', sensitive: true, sensitiveReason: 'software' });
      pushEntry(swEntries, 'exif.artist', 'Artist / Creator', e.artist, { group: 'IFD0', tag: 'Artist', tagId: '0x013B', sensitive: true, sensitiveReason: 'author' });
      pushEntry(swEntries, 'exif.copyright', 'Copyright', e.copyright, { group: 'IFD0', tag: 'Copyright', tagId: '0x8298', sensitive: true, sensitiveReason: 'author' });
      if (swEntries.length > 0) {
        sections.push({
          id: 'software',
          title: 'Software & Ownership',
          subtitle: 'Editing applications, creator credits, and copyright strings',
          entries: swEntries,
        });
      }
    }

    // ICC Profile
    if (image.iccProfile) {
      const iccEntries: MetadataEntry[] = Object.entries(image.iccProfile)
        .slice(0, 40)
        .map(([k, v]) => ({
          key: `icc.${k}`,
          label: humanizeTagKey(k),
          value: v,
          rawValue: v,
          interpretedValue: v,
          group: 'ICC_Profile',
          tag: k,
          source: 'ExifTool' as ToolSource,
          origin: 'stored' as MetadataOrigin,
        }));
      if (iccEntries.length > 0) {
        sections.push({
          id: 'icc',
          title: 'ICC Color Profile',
          subtitle: 'Embedded color management profile headers and gamut descriptors',
          entries: iccEntries,
        });
      }
    }

    // IPTC
    if (image.iptc) {
      const iptcEntries: MetadataEntry[] = Object.entries(image.iptc)
        .slice(0, 60)
        .map(([k, v]) => ({
          key: `iptc.${k}`,
          label: humanizeTagKey(k),
          value: v,
          rawValue: v,
          interpretedValue: v,
          group: 'IPTC',
          tag: k,
          source: 'exifr' as ToolSource,
          origin: 'stored' as MetadataOrigin,
          sensitive: isSensitiveTagKey(k),
          sensitiveReason: isSensitiveTagKey(k) ? ('author' as const) : undefined,
        }));
      if (iptcEntries.length > 0) {
        sections.push({
          id: 'iptc',
          title: 'IPTC Metadata',
          subtitle: 'Editorial captions, credits, keywords, and licensing tags',
          entries: iptcEntries,
        });
      }
    }

    // XMP
    if (image.xmp) {
      const xmpEntries: MetadataEntry[] = Object.entries(image.xmp)
        .slice(0, 60)
        .map(([k, v]) => ({
          key: `xmp.${k}`,
          label: humanizeTagKey(k),
          value: v,
          rawValue: v,
          interpretedValue: v,
          group: 'XMP',
          tag: k,
          source: 'exifr' as ToolSource,
          origin: 'stored' as MetadataOrigin,
          sensitive: isSensitiveTagKey(k),
          sensitiveReason: isSensitiveTagKey(k) ? ('author' as const) : undefined,
        }));
      if (xmpEntries.length > 0) {
        sections.push({
          id: 'xmp',
          title: 'XMP Metadata',
          subtitle: 'Extensible XML metadata packets and edit history',
          entries: xmpEntries,
        });
      }
    }
  }

  // Video details
  if (video) {
    const vidEntries: MetadataEntry[] = [];
    pushEntry(vidEntries, 'video.durationSeconds', 'Duration', video.durationFormatted, { rawValue: video.durationSeconds !== null ? String(video.durationSeconds) : null, group: 'Format', tag: 'duration', source: 'ffprobe', mono: true, conflicts });
    pushEntry(vidEntries, 'video.resolution', 'Resolution', video.resolution, { rawValue: video.width && video.height ? `${video.width}x${video.height}` : null, group: 'VideoStream', tag: 'width/height', source: 'ffprobe', mono: true });
    pushEntry(vidEntries, 'video.aspectRatio', 'Display aspect ratio', video.aspectRatio, { group: 'VideoStream', tag: 'display_aspect_ratio', source: 'ffprobe', mono: true });
    pushEntry(vidEntries, 'video.frameRateFormatted', 'Frame rate', video.frameRateFormatted, { rawValue: video.frameRate !== null ? String(video.frameRate) : null, group: 'VideoStream', tag: 'avg_frame_rate', source: 'ffprobe', mono: true });
    pushEntry(vidEntries, 'video.videoCodec', 'Video codec', video.videoCodec ? (video.videoProfile ? `${video.videoCodec} (${video.videoProfile})` : video.videoCodec) : null, { group: 'VideoStream', tag: 'codec_name', source: 'ffprobe', mono: true });
    pushEntry(vidEntries, 'video.videoCodecLong', 'Codec description', video.videoCodecLong, { group: 'VideoStream', tag: 'codec_long_name', source: 'ffprobe' });
    pushEntry(vidEntries, 'video.pixelFormat', 'Pixel format', video.pixelFormat, { group: 'VideoStream', tag: 'pix_fmt', source: 'ffprobe', mono: true });
    pushEntry(vidEntries, 'video.colorSpace', 'Color space', video.colorSpace, { group: 'VideoStream', tag: 'color_space', source: 'ffprobe' });
    pushEntry(vidEntries, 'video.bitrateFormatted', 'Overall bitrate', video.bitrateFormatted, { rawValue: video.bitrateBps !== null ? String(video.bitrateBps) : null, group: 'Format', tag: 'bit_rate', source: 'ffprobe', mono: true });
    pushEntry(vidEntries, 'video.videoBitrateFormatted', 'Video bitrate', video.videoBitrateFormatted, { group: 'VideoStream', tag: 'bit_rate', source: 'ffprobe', mono: true });
    pushEntry(vidEntries, 'video.audioCodec', 'Audio codec', video.audioCodec, { group: 'AudioStream', tag: 'codec_name', source: 'ffprobe', mono: true });
    pushEntry(vidEntries, 'video.audioChannels', 'Audio channels', video.audioChannels ? (video.audioChannelLayout ? `${video.audioChannels} (${video.audioChannelLayout})` : String(video.audioChannels)) : null, { group: 'AudioStream', tag: 'channels', source: 'ffprobe' });
    pushEntry(vidEntries, 'video.audioSampleRateFormatted', 'Audio sample rate', video.audioSampleRateFormatted, { rawValue: video.audioSampleRateHz !== null ? String(video.audioSampleRateHz) : null, group: 'AudioStream', tag: 'sample_rate', source: 'ffprobe', mono: true });
    pushEntry(vidEntries, 'video.audioBitrateFormatted', 'Audio bitrate', video.audioBitrateFormatted, { group: 'AudioStream', tag: 'bit_rate', source: 'ffprobe', mono: true });
    pushEntry(vidEntries, 'video.containerFormat', 'Container format', video.containerLongName || video.containerFormat, { group: 'Format', tag: 'format_name', source: 'ffprobe' });
    pushEntry(vidEntries, 'video.creationDate', 'Creation date (raw)', video.creationDateRaw || video.creationDate, { group: 'QuickTime', tag: 'creation_time', source: 'ffprobe', mono: true });
    pushEntry(vidEntries, 'video.rotation', 'Rotation', video.rotation !== null ? `${video.rotation}°` : null, { rawValue: video.rotation !== null ? String(video.rotation) : null, group: 'VideoStream', tag: 'rotate', source: 'ffprobe', mono: true });
    pushEntry(vidEntries, 'video.streamCount', 'Total streams', video.streamCount, { group: 'Format', tag: 'nb_streams', source: 'ffprobe', mono: true });
    pushEntry(vidEntries, 'video.deviceMake', 'Device make', video.deviceMake, { group: 'QuickTime', tag: 'make', source: 'ffprobe', sensitive: true, sensitiveReason: 'device' });
    pushEntry(vidEntries, 'video.deviceModel', 'Device model', video.deviceModel, { group: 'QuickTime', tag: 'model', source: 'ffprobe', sensitive: true, sensitiveReason: 'device' });
    pushEntry(vidEntries, 'video.encoder', 'Encoder / Software', video.encoder, { group: 'Format', tag: 'encoder', source: 'ffprobe', sensitive: true, sensitiveReason: 'software' });

    if (vidEntries.length > 0) {
      sections.push({
        id: 'video',
        title: 'Video & Audio Streams',
        subtitle: 'Container, encoding profile, bitrate, audio layout, and rotation matrix',
        entries: vidEntries,
      });
    }
  }

  // Audio details
  if (audio) {
    const audioEntries: MetadataEntry[] = [];
    pushEntry(audioEntries, 'audio.container', 'Container', audio.container, { group: 'Audio', tag: 'Container', source: 'music-metadata' });
    pushEntry(audioEntries, 'audio.codec', 'Codec', audio.codec ? (audio.codecProfile ? `${audio.codec} (${audio.codecProfile})` : audio.codec) : null, { group: 'Audio', tag: 'Codec', source: 'music-metadata', mono: true });
    pushEntry(audioEntries, 'audio.lossless', 'Lossless encoding', audio.lossless, { group: 'Audio', tag: 'Lossless', source: 'music-metadata' });
    pushEntry(audioEntries, 'audio.durationSeconds', 'Duration', audio.durationFormatted, { rawValue: audio.durationSeconds !== null ? String(audio.durationSeconds) : null, group: 'Audio', tag: 'Duration', source: 'music-metadata', mono: true, conflicts });
    pushEntry(audioEntries, 'audio.bitrateFormatted', 'Bitrate', audio.bitrateFormatted, { rawValue: audio.bitrateBps !== null ? String(audio.bitrateBps) : null, group: 'Audio', tag: 'Bitrate', source: 'music-metadata', mono: true });
    pushEntry(audioEntries, 'audio.sampleRateFormatted', 'Sample rate', audio.sampleRateFormatted, { rawValue: audio.sampleRateHz !== null ? String(audio.sampleRateHz) : null, group: 'Audio', tag: 'SampleRate', source: 'music-metadata', mono: true });
    pushEntry(audioEntries, 'audio.bitsPerSample', 'Bit depth', audio.bitsPerSample ? `${audio.bitsPerSample}-bit` : null, { rawValue: audio.bitsPerSample !== null ? String(audio.bitsPerSample) : null, group: 'Audio', tag: 'BitsPerSample', source: 'music-metadata', mono: true });
    pushEntry(audioEntries, 'audio.channels', 'Channels', audio.channels, { group: 'Audio', tag: 'Channels', source: 'music-metadata', mono: true });
    pushEntry(audioEntries, 'audio.tagTypes', 'Tag formats', audio.tagTypes.length > 0 ? audio.tagTypes.join(', ') : null, { group: 'Tags', tag: 'TagTypes', source: 'music-metadata' });
    pushEntry(audioEntries, 'audio.title', 'Title', audio.title, { group: 'ID3', tag: 'Title', source: 'music-metadata' });
    pushEntry(audioEntries, 'audio.artist', 'Artist', audio.artist, { group: 'ID3', tag: 'Artist', source: 'music-metadata', sensitive: true, sensitiveReason: 'author' });
    pushEntry(audioEntries, 'audio.album', 'Album', audio.album, { group: 'ID3', tag: 'Album', source: 'music-metadata' });
    pushEntry(audioEntries, 'audio.year', 'Year', audio.year, { group: 'ID3', tag: 'Year', source: 'music-metadata', mono: true });
    pushEntry(audioEntries, 'audio.track', 'Track', audio.track, { group: 'ID3', tag: 'Track', source: 'music-metadata', mono: true });
    pushEntry(audioEntries, 'audio.genre', 'Genre', audio.genre, { group: 'ID3', tag: 'Genre', source: 'music-metadata' });
    pushEntry(audioEntries, 'audio.composer', 'Composer', audio.composer, { group: 'ID3', tag: 'Composer', source: 'music-metadata', sensitive: true, sensitiveReason: 'author' });
    pushEntry(audioEntries, 'audio.bpm', 'BPM', audio.bpm, { group: 'ID3', tag: 'BPM', source: 'music-metadata', mono: true });
    pushEntry(audioEntries, 'audio.encoder', 'Encoder', audio.encoder, { group: 'ID3', tag: 'Encoder', source: 'music-metadata', sensitive: true, sensitiveReason: 'software' });
    pushEntry(audioEntries, 'audio.copyright', 'Copyright', audio.copyright, { group: 'ID3', tag: 'Copyright', source: 'music-metadata', sensitive: true, sensitiveReason: 'author' });
    pushEntry(audioEntries, 'audio.comment', 'Comment', audio.comment, { group: 'ID3', tag: 'Comment', source: 'music-metadata' });
    if (audio.coverArtMime) {
      pushEntry(audioEntries, 'audio.coverArt', 'Cover art', `${audio.coverArtMime} (${audio.coverArtSizeBytes ?? 0} bytes)`, { group: 'ID3', tag: 'APIC', source: 'music-metadata', mono: true });
    }
    if (audioEntries.length > 0) {
      sections.push({
        id: 'audio',
        title: 'Audio & ID3 Metadata',
        subtitle: 'Codec properties, bitrate, embedded tags, and album artwork details',
        entries: audioEntries,
      });
    }
  }

  // Document details
  if (document) {
    const src: ToolSource = document.docType === 'pdf' ? 'pdf-lib' : document.docType.startsWith('od') ? 'OpenDocument' : 'OOXML Parser';
    const grp = document.docType.toUpperCase();
    const docEntries: MetadataEntry[] = [];
    pushEntry(docEntries, 'document.docType', 'Document format', document.docType.toUpperCase(), { group: grp, tag: 'Format', source: src });
    pushEntry(docEntries, 'document.pdfVersion', 'PDF version', document.pdfVersion, { group: 'PDF', tag: 'Version', source: 'pdf-lib', mono: true });
    pushEntry(docEntries, 'document.pageCount', 'Pages', document.pageCount, { group: grp, tag: 'Pages', source: src, mono: true });
    pushEntry(docEntries, 'document.wordCount', 'Words', document.wordCount, { group: grp, tag: 'Words', source: src, mono: true });
    pushEntry(docEntries, 'document.slideCount', 'Slides', document.slideCount, { group: grp, tag: 'Slides', source: src, mono: true });
    pushEntry(docEntries, 'document.sheetCount', 'Sheets', document.sheetCount, { group: grp, tag: 'Sheets', source: src, mono: true });
    pushEntry(docEntries, 'document.objectCount', document.docType === 'pdf' ? 'PDF objects' : 'Archive entries', document.objectCount, { group: grp, tag: 'ObjectCount', source: src, mono: true });
    pushEntry(docEntries, 'document.title', 'Title', document.title, { group: grp, tag: 'Title', source: src });
    pushEntry(docEntries, 'document.author', 'Author', document.author, { group: grp, tag: 'Author', source: src, sensitive: true, sensitiveReason: 'author' });
    pushEntry(docEntries, 'document.lastModifiedBy', 'Last modified by', document.lastModifiedBy, { group: grp, tag: 'LastModifiedBy', source: src, sensitive: true, sensitiveReason: 'author' });
    pushEntry(docEntries, 'document.company', 'Company / Organization', document.company, { group: grp, tag: 'Company', source: src, sensitive: true, sensitiveReason: 'author' });
    pushEntry(docEntries, 'document.creator', 'Creator application', document.creator, { group: grp, tag: 'Creator', source: src, sensitive: true, sensitiveReason: 'software' });
    pushEntry(docEntries, 'document.producer', 'PDF / File producer', document.producer, { group: grp, tag: 'Producer', source: src, sensitive: true, sensitiveReason: 'software' });
    pushEntry(docEntries, 'document.template', 'Template', document.template, { group: grp, tag: 'Template', source: src });
    pushEntry(docEntries, 'document.revision', 'Revision / Edit cycles', document.revision, { group: grp, tag: 'Revision', source: src, mono: true });
    pushEntry(docEntries, 'document.totalEditTimeMinutes', 'Total edit time', document.totalEditTimeMinutes !== null ? `${document.totalEditTimeMinutes} min` : null, { group: grp, tag: 'TotalTime', source: src, mono: true });
    pushEntry(docEntries, 'document.creationDate', 'Creation date (raw)', document.creationDateRaw || document.creationDate, { group: grp, tag: 'CreationDate', source: src, mono: true });
    pushEntry(docEntries, 'document.modificationDate', 'Modification date (raw)', document.modificationDateRaw || document.modificationDate, { group: grp, tag: 'ModDate', source: src, mono: true });
    pushEntry(docEntries, 'document.encrypted', 'Encrypted', document.encrypted, { group: grp, tag: 'Encrypt', source: src });
    pushEntry(docEntries, 'document.hasJavaScript', 'JavaScript flags', document.hasJavaScript, { group: 'Security', tag: 'JavaScript', source: src, sensitive: Boolean(document.hasJavaScript), sensitiveReason: 'document' });
    pushEntry(docEntries, 'document.hasMacros', 'VBA macros present', document.hasMacros, { group: 'Security', tag: 'vbaProject.bin', source: src, sensitive: Boolean(document.hasMacros), sensitiveReason: 'document' });
    pushEntry(docEntries, 'document.hasTrackedChanges', 'Tracked changes present', document.hasTrackedChanges, { group: 'Review', tag: 'TrackRevisions', source: src, sensitive: Boolean(document.hasTrackedChanges), sensitiveReason: 'document' });
    pushEntry(docEntries, 'document.hasComments', 'Comments present', document.hasComments !== null ? (document.commentCount ? `Yes (${document.commentCount})` : document.hasComments ? 'Yes' : 'No') : null, { group: 'Review', tag: 'Comments', source: src, sensitive: Boolean(document.hasComments), sensitiveReason: 'document' });
    pushEntry(docEntries, 'document.hasAttachments', 'Embedded attachments', document.hasAttachments ? (document.attachmentNames.length ? document.attachmentNames.join(', ') : 'Yes') : 'No', { group: 'Security', tag: 'EmbeddedFiles', source: src });
    if (document.embeddedFonts.length > 0) {
      pushEntry(docEntries, 'document.embeddedFonts', 'Embedded fonts', document.embeddedFonts.slice(0, 12).join(', '), { group: grp, tag: 'BaseFont', source: src });
    }
    if (docEntries.length > 0) {
      sections.push({
        id: 'document',
        title: 'Document Properties',
        subtitle: 'Authoring history, edit cycles, fonts, and active-content security flags',
        entries: docEntries,
      });
    }
  }

  // GPS section
  if (gps) {
    const gpsEntries: MetadataEntry[] = [];
    pushEntry(gpsEntries, 'gps.latitude', 'Latitude', `${gps.latitude.toFixed(6)}° ${gps.latitudeRef}`, { rawValue: String(etRaw['GPS:GPSLatitude'] ?? gps.latitude), group: 'GPS', tag: 'GPSLatitude', tagId: '0x0002', sensitive: true, sensitiveReason: 'gps', mono: true });
    pushEntry(gpsEntries, 'gps.longitude', 'Longitude', `${gps.longitude.toFixed(6)}° ${gps.longitudeRef}`, { rawValue: String(etRaw['GPS:GPSLongitude'] ?? gps.longitude), group: 'GPS', tag: 'GPSLongitude', tagId: '0x0004', sensitive: true, sensitiveReason: 'gps', mono: true });
    pushEntry(gpsEntries, 'gps.dms', 'Coordinates (DMS)', gps.formattedDms, { group: 'GPS', tag: 'GPSPosition', source: 'MetaScope', origin: 'derived', sensitive: true, sensitiveReason: 'gps', mono: true });
    if (gps.altitudeMeters !== null) {
      pushEntry(gpsEntries, 'gps.altitude', 'Altitude', `${gps.altitudeMeters.toFixed(1)} m`, { rawValue: String(etRaw['GPS:GPSAltitude'] ?? gps.altitudeMeters), group: 'GPS', tag: 'GPSAltitude', tagId: '0x0006', sensitive: true, sensitiveReason: 'gps', mono: true });
    }
    pushEntry(gpsEntries, 'gps.direction', 'Compass direction', gps.direction, { group: 'GPS', tag: 'GPSImgDirection', tagId: '0x0011', sensitive: true, sensitiveReason: 'gps', mono: true });
    pushEntry(gpsEntries, 'gps.speed', 'Recorded speed', gps.speed, { group: 'GPS', tag: 'GPSSpeed', tagId: '0x000D', sensitive: true, sensitiveReason: 'gps', mono: true });
    pushEntry(gpsEntries, 'gps.timestamp', 'GPS date stamp', gps.timestamp, { group: 'GPS', tag: 'GPSDateStamp', tagId: '0x001D', sensitive: true, sensitiveReason: 'gps', mono: true });
    pushEntry(gpsEntries, 'gps.googleMapsUrl', 'Google Maps link', gps.googleMapsUrl, { group: 'Derived', tag: 'MapsURL', source: 'MetaScope', origin: 'derived', sensitive: true, sensitiveReason: 'gps' });

    sections.push({
      id: 'gps',
      title: 'GPS Location',
      subtitle: 'Embedded geolocation coordinates, heading, and elevation data',
      entries: gpsEntries,
    });
  }

  // Raw ExifTool Tags section (ALL tags preserved including unknown tags!)
  const interp = interpretedExifTool ?? {};
  const rawKeys = Object.keys(etRaw);
  if (rawKeys.length > 0) {
    const rawEntries: MetadataEntry[] = rawKeys.slice(0, 220).map((fullKey) => {
      const colonIdx = fullKey.indexOf(':');
      const group = colonIdx > 0 ? fullKey.slice(0, colonIdx) : 'Unknown';
      const tag = colonIdx > 0 ? fullKey.slice(colonIdx + 1) : fullKey;
      const rawVal = etRaw[fullKey];
      const interpVal = interp[fullKey] ?? rawVal;
      const sensitive = isSensitiveTagKey(fullKey);
      return {
        key: `raw.${fullKey}`,
        label: tag,
        value: String(interpVal ?? ''),
        interpretedValue: String(interpVal ?? ''),
        rawValue: String(rawVal ?? ''),
        group,
        tag,
        source: 'ExifTool' as ToolSource,
        origin: 'stored' as MetadataOrigin,
        sensitive,
        sensitiveReason: sensitive ? (/gps|loc/i.test(fullKey) ? 'gps' : 'device') : undefined,
        mono: true,
      };
    });

    sections.push({
      id: 'raw',
      title: 'All Stored Tags (ExifTool)',
      subtitle: 'Unfiltered raw & interpreted tag dump preserving unknown and vendor-specific fields',
      entries: rawEntries,
    });
  }

  // Code / Manifest section
  if (codeReport) {
    const codeEntries: MetadataEntry[] = [];
    pushEntry(codeEntries, 'code.language', 'Detected language', `${codeReport.language} (via ${codeReport.detectionMethod})`, { group: 'Code', tag: 'Language', source: 'Code Analyzer', origin: 'derived' });
    pushEntry(codeEntries, 'code.encoding', 'Encoding / BOM', `${codeReport.encoding}${codeReport.hasBom ? ' (BOM present)' : ''}`, { group: 'Code', tag: 'Encoding', source: 'Code Analyzer', origin: 'derived' });
    pushEntry(codeEntries, 'code.lineEndings', 'Line endings', codeReport.lineEndings, { group: 'Code', tag: 'LineEndings', source: 'Code Analyzer', origin: 'derived', mono: true });
    pushEntry(codeEntries, 'code.lines', 'Lines (Code / Comment / Blank)', `${codeReport.codeLines} code · ${codeReport.commentLines} comment · ${codeReport.blankLines} blank (${codeReport.totalLines} total)`, { group: 'Code', tag: 'LOC', source: 'Code Analyzer', origin: 'derived', mono: true });
    pushEntry(codeEntries, 'code.symbols', 'Functions / Classes', `${codeReport.functionsCount} functions · ${codeReport.classesCount} classes`, { group: 'Code', tag: 'Symbols', source: 'Code Analyzer', origin: 'derived', mono: true });
    pushEntry(codeEntries, 'code.todos', 'TODO / FIXME count', codeReport.todoCount, { group: 'Code', tag: 'Todos', source: 'Code Analyzer', origin: 'derived', mono: true });
    pushEntry(codeEntries, 'code.minified', 'Minified / Obfuscated', codeReport.minifiedOrObfuscated ? `Yes (score ${codeReport.obfuscationScore}/100)` : `No (score ${codeReport.obfuscationScore}/100)`, { group: 'Security', tag: 'Obfuscation', source: 'Code Analyzer', origin: 'statistical' });
    if (codeReport.imports.length > 0) pushEntry(codeEntries, 'code.imports', 'Imports / includes', `${codeReport.imports.length} (${codeReport.imports.slice(0, 8).join(', ')}${codeReport.imports.length > 8 ? '…' : ''})`, { group: 'Code', tag: 'Imports', source: 'Code Analyzer', origin: 'derived', mono: true });
    if (codeReport.functionsSample.length > 0) pushEntry(codeEntries, 'code.functionsSample', 'Functions sample', codeReport.functionsSample.slice(0, 10).join(', '), { group: 'Code', tag: 'Functions', source: 'Code Analyzer', origin: 'derived', mono: true });
    if (codeReport.classesSample.length > 0) pushEntry(codeEntries, 'code.classesSample', 'Classes / types sample', codeReport.classesSample.slice(0, 10).join(', '), { group: 'Code', tag: 'Classes', source: 'Code Analyzer', origin: 'derived', mono: true });
    if (codeReport.urlsDetected.length > 0 || codeReport.domainsDetected.length > 0 || codeReport.ipsDetected.length > 0) {
      pushEntry(codeEntries, 'code.networkRefs', 'URLs / Domains / IPs', `${codeReport.urlsDetected.length} URLs · ${codeReport.domainsDetected.length} domains · ${codeReport.ipsDetected.length} IPs`, { group: 'Network', tag: 'Endpoints', source: 'Code Analyzer', origin: 'derived', mono: true, sensitive: true, sensitiveReason: 'document' });
    }
    if (codeReport.copyrightHeaders.length > 0) pushEntry(codeEntries, 'code.copyright', 'Copyright headers', codeReport.copyrightHeaders.slice(0, 2).join(' | '), { group: 'Header', tag: 'Copyright', source: 'Code Analyzer', sensitive: true, sensitiveReason: 'author' });
    if (codeReport.licenseHint) pushEntry(codeEntries, 'code.license', 'License hint', codeReport.licenseHint, { group: 'Header', tag: 'License', source: 'Code Analyzer' });
    if (codeReport.authorsDetected.length > 0) pushEntry(codeEntries, 'code.authors', 'Header authors', codeReport.authorsDetected.join(', '), { group: 'Header', tag: 'Author', source: 'Code Analyzer', sensitive: true, sensitiveReason: 'author' });
    if (codeReport.emailsDetected.length > 0) pushEntry(codeEntries, 'code.emails', 'Emails found', `${codeReport.emailsDetected.length} unique`, { group: 'Header', tag: 'Email', source: 'Code Analyzer', sensitive: true, sensitiveReason: 'author' });
    if (codeReport.secretFindings.length > 0) pushEntry(codeEntries, 'code.secrets', 'Potential secrets (masked)', `${codeReport.secretFindings.length} finding(s)`, { group: 'Security', tag: 'Secrets', source: 'Code Analyzer', origin: 'derived', sensitive: true, sensitiveReason: 'document' });
    if (codeReport.suspiciousCalls.length > 0) pushEntry(codeEntries, 'code.suspiciousCalls', 'Suspicious API calls', `${codeReport.suspiciousCalls.length} finding(s)`, { group: 'Security', tag: 'Calls', source: 'Code Analyzer', origin: 'derived' });
    if (codeReport.manifestType) pushEntry(codeEntries, 'code.manifest', 'Manifest dependencies', `${codeReport.manifestType} (${codeReport.dependencies.length} packages)`, { group: 'SBOM', tag: 'Manifest', source: 'Code Analyzer', origin: 'derived' });
    sections.push({
      id: 'code',
      title: 'Source Code & Static Screening',
      subtitle: 'Language structure, headers, dependencies, and masked static security findings',
      entries: codeEntries,
    });
  }

  // Binary Executable section
  if (binaryReport) {
    const binEntries: MetadataEntry[] = [];
    pushEntry(binEntries, 'binary.format', 'Binary format', binaryReport.format, { group: 'Binary', tag: 'Format', source: 'Binary Parser', origin: 'stored' });
    pushEntry(binEntries, 'binary.arch', 'Architecture', `${binaryReport.architecture}${binaryReport.bitness ? ` (${binaryReport.bitness}-bit)` : ''}`, { group: 'Binary', tag: 'Architecture', source: 'Binary Parser', mono: true });
    pushEntry(binEntries, 'binary.endianness', 'Byte order', binaryReport.endianness, { group: 'Binary', tag: 'Endianness', source: 'Binary Parser' });
    pushEntry(binEntries, 'binary.subsystem', 'OS / Subsystem', binaryReport.subsystemOrOs, { group: 'Binary', tag: 'Subsystem', source: 'Binary Parser' });
    pushEntry(binEntries, 'binary.compileTimestamp', 'Compile timestamp', binaryReport.compileTimestamp, { group: 'Binary', tag: 'TimeDateStamp', source: 'Binary Parser', mono: true });
    pushEntry(binEntries, 'binary.entryPoint', 'Entry point', binaryReport.entryPoint, { group: 'Binary', tag: 'EntryPoint', source: 'Binary Parser', mono: true });
    pushEntry(binEntries, 'binary.isDotNet', '.NET / CLR Assembly', binaryReport.isDotNet, { group: 'Binary', tag: 'CLR', source: 'Binary Parser' });
    pushEntry(binEntries, 'binary.hasDebugInfo', 'Debug info present', binaryReport.hasDebugInfo, { group: 'Binary', tag: 'Debug', source: 'Binary Parser' });
    pushEntry(binEntries, 'binary.hasSignature', 'Code signature directory', binaryReport.hasSignature, { group: 'Security', tag: 'Signature', source: 'Binary Parser' });
    if (binaryReport.packerIndicators.length > 0) {
      pushEntry(binEntries, 'binary.packers', 'Packer / high-entropy indicators', binaryReport.packerIndicators.join('; '), { group: 'Security', tag: 'Packers', source: 'Binary Parser', origin: 'statistical' });
    }
    sections.push({
      id: 'binary',
      title: 'Binary Executable Header',
      subtitle: 'Architecture, sections, imports, debug/signature presence, and packer indicators',
      entries: binEntries,
    });
  }

  // Archive summary section
  if (archiveReport) {
    const arcEntries: MetadataEntry[] = [];
    pushEntry(arcEntries, 'archive.format', 'Archive format', archiveReport.format, { group: 'Archive', tag: 'Format', source: 'Archive Streamer' });
    pushEntry(arcEntries, 'archive.entries', 'Total entries', `${archiveReport.totalEntries.toLocaleString()} (${archiveReport.fileCount.toLocaleString()} files, ${archiveReport.directoryCount.toLocaleString()} dirs)`, { group: 'Archive', tag: 'Entries', source: 'Archive Streamer', mono: true });
    pushEntry(arcEntries, 'archive.sizes', 'Compressed / Uncompressed', `${archiveReport.totalCompressedBytes.toLocaleString()} B → ${archiveReport.totalUncompressedBytes.toLocaleString()} B (${archiveReport.overallRatio}:1)`, { group: 'Archive', tag: 'Ratio', source: 'Archive Streamer', mono: true });
    pushEntry(arcEntries, 'archive.encrypted', 'Encrypted entries', archiveReport.encryptedCount, { group: 'Security', tag: 'Encrypted', source: 'Archive Streamer', mono: true });
    pushEntry(arcEntries, 'archive.leadingBytes', 'Data before first header', `${archiveReport.leadingBytes.toLocaleString()} bytes`, { group: 'Integrity', tag: 'LeadingBytes', source: 'Archive Streamer', mono: true });
    pushEntry(arcEntries, 'archive.trailingBytes', 'Data after EOCD', `${archiveReport.trailingBytes.toLocaleString()} bytes`, { group: 'Integrity', tag: 'TrailingBytes', source: 'Archive Streamer', mono: true });
    pushEntry(arcEntries, 'archive.anomalies', 'Anomalies detected', archiveReport.anomalies.length, { group: 'Security', tag: 'Anomalies', source: 'Archive Streamer', mono: true });
    sections.push({
      id: 'archive',
      title: 'Archive Summary',
      subtitle: 'Central Directory metrics, compression ratios, and structural safety flags',
      entries: arcEntries,
    });
  }

  // Extended format section (SQLite, Email, X.509 Cert, Font)
  if (extendedFormat) {
    const extEntries: MetadataEntry[] = extendedFormat.fields.map((f, idx) => ({
      key: `extended.${idx}`,
      label: f.label,
      value: f.value,
      rawValue: f.value,
      interpretedValue: f.value,
      group: extendedFormat.kind.toUpperCase(),
      tag: f.label,
      source: 'Binary Parser' as ToolSource,
      origin: 'stored' as MetadataOrigin,
      mono: f.mono,
      sensitive: extendedFormat.kind === 'email',
      sensitiveReason: extendedFormat.kind === 'email' ? ('author' as const) : undefined,
    }));
    sections.push({
      id: 'extended',
      title: extendedFormat.title,
      subtitle: 'Format-specific header and structural properties',
      entries: extEntries,
    });
  }

  return sections;
}
