export type DictionaryCategory =
  | 'EXIF & Camera'
  | 'GPS'
  | 'Hashes & Perceptual'
  | 'Media & Containers'
  | 'Documents'
  | 'Code & Binary'
  | 'Security & Forensics';

export interface MetadataDictionaryEntry {
  tagId: string;
  name: string;
  group: string;
  category: DictionaryCategory;
  dataType: string;
  unit?: string;
  standard: string;
  origin: 'Stored' | 'Derived' | 'Statistical';
  meaning: string;
}

export const DICTIONARY_CATEGORIES: DictionaryCategory[] = [
  'EXIF & Camera',
  'GPS',
  'Hashes & Perceptual',
  'Media & Containers',
  'Documents',
  'Code & Binary',
  'Security & Forensics',
];

export const METADATA_DICTIONARY: MetadataDictionaryEntry[] = [
  // EXIF & Camera
  { tagId: '0x010F', name: 'Make', group: 'IFD0 / EXIF', category: 'EXIF & Camera', dataType: 'ASCII string', standard: 'EXIF 2.32', origin: 'Stored', meaning: 'Manufacturer of the recording equipment (camera, phone, or scanner).' },
  { tagId: '0x0110', name: 'Model', group: 'IFD0 / EXIF', category: 'EXIF & Camera', dataType: 'ASCII string', standard: 'EXIF 2.32', origin: 'Stored', meaning: 'Model name or number of the device that captured the image.' },
  { tagId: '0x0112', name: 'Orientation', group: 'IFD0 / EXIF', category: 'EXIF & Camera', dataType: 'uint16 (1–8)', standard: 'EXIF 2.32', origin: 'Stored', meaning: 'Row/column rotation flag instructing viewers how to display the pixels.' },
  { tagId: '0x011A', name: 'XResolution', group: 'IFD0 / EXIF', category: 'EXIF & Camera', dataType: 'Rational', unit: 'pixels/unit', standard: 'EXIF 2.32', origin: 'Stored', meaning: 'Horizontal print density (DPI/DPCM) declared for display or printing.' },
  { tagId: '0x011B', name: 'YResolution', group: 'IFD0 / EXIF', category: 'EXIF & Camera', dataType: 'Rational', unit: 'pixels/unit', standard: 'EXIF 2.32', origin: 'Stored', meaning: 'Vertical print density (DPI/DPCM) declared for display or printing.' },
  { tagId: '0x0131', name: 'Software', group: 'IFD0 / EXIF', category: 'EXIF & Camera', dataType: 'ASCII string', standard: 'EXIF 2.32', origin: 'Stored', meaning: 'Firmware, operating system, or editor that last processed the image.' },
  { tagId: '0x0132', name: 'ModifyDate', group: 'IFD0 / EXIF', category: 'EXIF & Camera', dataType: 'ASCII datetime', standard: 'EXIF 2.32', origin: 'Stored', meaning: 'Last modification timestamp written by the camera or editor (local time unless paired with OffsetTime).' },
  { tagId: '0x013B', name: 'Artist', group: 'IFD0 / EXIF', category: 'EXIF & Camera', dataType: 'ASCII string', standard: 'EXIF 2.32', origin: 'Stored', meaning: 'Creator or photographer name configured in the camera or editor.' },
  { tagId: '0x013C', name: 'HostComputer', group: 'IFD0 / EXIF', category: 'EXIF & Camera', dataType: 'ASCII string', standard: 'TIFF / EXIF', origin: 'Stored', meaning: 'Workstation name or OS string used to create or export the image.' },
  { tagId: '0x8298', name: 'Copyright', group: 'IFD0 / EXIF', category: 'EXIF & Camera', dataType: 'ASCII string', standard: 'EXIF 2.32', origin: 'Stored', meaning: 'Copyright holder notice embedded at capture or export time.' },
  { tagId: '0x829A', name: 'ExposureTime', group: 'ExifIFD', category: 'EXIF & Camera', dataType: 'Rational', unit: 'seconds', standard: 'EXIF 2.32', origin: 'Stored', meaning: 'Shutter duration for the exposure (e.g., 1/250 s = 0.004).' },
  { tagId: '0x829D', name: 'FNumber', group: 'ExifIFD', category: 'EXIF & Camera', dataType: 'Rational', unit: 'f-stop', standard: 'EXIF 2.32', origin: 'Stored', meaning: 'Relative lens aperture ratio (focal length divided by pupil diameter).' },
  { tagId: '0x8822', name: 'ExposureProgram', group: 'ExifIFD', category: 'EXIF & Camera', dataType: 'uint16', standard: 'EXIF 2.32', origin: 'Stored', meaning: 'Shooting mode such as Manual, Aperture Priority, Shutter Priority, or Portrait.' },
  { tagId: '0x8827', name: 'ISO', group: 'ExifIFD', category: 'EXIF & Camera', dataType: 'uint16', unit: 'ISO', standard: 'EXIF 2.32', origin: 'Stored', meaning: 'Sensor sensitivity speed rating used during capture.' },
  { tagId: '0x9003', name: 'DateTimeOriginal', group: 'ExifIFD', category: 'EXIF & Camera', dataType: 'ASCII datetime', standard: 'EXIF 2.32', origin: 'Stored', meaning: 'Original moment the shutter opened and image data was captured.' },
  { tagId: '0x9004', name: 'CreateDate', group: 'ExifIFD', category: 'EXIF & Camera', dataType: 'ASCII datetime', standard: 'EXIF 2.32', origin: 'Stored', meaning: 'Timestamp when the image was digitized into a file.' },
  { tagId: '0x9010', name: 'OffsetTime', group: 'ExifIFD', category: 'EXIF & Camera', dataType: 'ASCII ±HH:MM', standard: 'EXIF 2.31', origin: 'Stored', meaning: 'UTC timezone offset paired with ModifyDate.' },
  { tagId: '0x9011', name: 'OffsetTimeOriginal', group: 'ExifIFD', category: 'EXIF & Camera', dataType: 'ASCII ±HH:MM', standard: 'EXIF 2.31', origin: 'Stored', meaning: 'Explicit UTC timezone offset recorded alongside DateTimeOriginal.' },
  { tagId: '0x9204', name: 'ExposureCompensation', group: 'ExifIFD', category: 'EXIF & Camera', dataType: 'SRational', unit: 'EV', standard: 'EXIF 2.32', origin: 'Stored', meaning: 'Manual brightness offset applied relative to the meter reading.' },
  { tagId: '0x9207', name: 'MeteringMode', group: 'ExifIFD', category: 'EXIF & Camera', dataType: 'uint16', standard: 'EXIF 2.32', origin: 'Stored', meaning: 'How the camera measured scene brightness (Multi-segment, Spot, Center-weighted).' },
  { tagId: '0x9209', name: 'Flash', group: 'ExifIFD', category: 'EXIF & Camera', dataType: 'uint16 bitfield', standard: 'EXIF 2.32', origin: 'Stored', meaning: 'Bitmask indicating whether the flash fired, strobe return, and red-eye reduction.' },
  { tagId: '0x920A', name: 'FocalLength', group: 'ExifIFD', category: 'EXIF & Camera', dataType: 'Rational', unit: 'mm', standard: 'EXIF 2.32', origin: 'Stored', meaning: 'Actual optical focal length of the lens.' },
  { tagId: '0x927C', name: 'MakerNote', group: 'ExifIFD', category: 'EXIF & Camera', dataType: 'Undefined binary', standard: 'Vendor Proprietary', origin: 'Stored', meaning: 'Manufacturer-specific binary block containing AF points, shutter counts, lens corrections, or device hints.' },
  { tagId: '0x9286', name: 'UserComment', group: 'ExifIFD', category: 'EXIF & Camera', dataType: 'Undefined text', standard: 'EXIF 2.32', origin: 'Stored', meaning: 'Free-form user or app note stored with an explicit encoding prefix.' },
  { tagId: '0xA001', name: 'ColorSpace', group: 'ExifIFD', category: 'EXIF & Camera', dataType: 'uint16', standard: 'EXIF 2.32', origin: 'Stored', meaning: 'Declared color gamut (1 = sRGB, 0xFFFF = Uncalibrated / Wide Gamut).' },
  { tagId: '0xA402', name: 'ExposureMode', group: 'ExifIFD', category: 'EXIF & Camera', dataType: 'uint16', standard: 'EXIF 2.32', origin: 'Stored', meaning: 'Auto, Manual, or Auto-Bracket exposure mode.' },
  { tagId: '0xA403', name: 'WhiteBalance', group: 'ExifIFD', category: 'EXIF & Camera', dataType: 'uint16', standard: 'EXIF 2.32', origin: 'Stored', meaning: 'Indicates Auto or Manual white balance calibration.' },
  { tagId: '0xA405', name: 'FocalLengthIn35mmFormat', group: 'ExifIFD', category: 'EXIF & Camera', dataType: 'uint16', unit: 'mm', standard: 'EXIF 2.3', origin: 'Stored', meaning: 'Equivalent focal length mapped to a 35mm full-frame sensor.' },
  { tagId: '0xA420', name: 'ImageUniqueID', group: 'ExifIFD', category: 'EXIF & Camera', dataType: 'ASCII hex', standard: 'EXIF 2.3', origin: 'Stored', meaning: 'Unique identifier assigned to an individual photo by camera or app.' },
  { tagId: '0xA431', name: 'BodySerialNumber', group: 'ExifIFD', category: 'EXIF & Camera', dataType: 'ASCII string', standard: 'EXIF 2.3', origin: 'Stored', meaning: 'Unique camera body serial number — high privacy risk because it links separate files to one device.' },
  { tagId: '0xA433', name: 'LensMake', group: 'ExifIFD', category: 'EXIF & Camera', dataType: 'ASCII string', standard: 'EXIF 2.3', origin: 'Stored', meaning: 'Manufacturer of the attached interchangeable lens.' },
  { tagId: '0xA434', name: 'LensModel', group: 'ExifIFD', category: 'EXIF & Camera', dataType: 'ASCII string', standard: 'EXIF 2.3', origin: 'Stored', meaning: 'Exact mounted lens identification string.' },
  { tagId: '0xA435', name: 'LensSerialNumber', group: 'ExifIFD', category: 'EXIF & Camera', dataType: 'ASCII string', standard: 'EXIF 2.3', origin: 'Stored', meaning: 'Factory serial number of the attached lens.' },

  // GPS
  { tagId: '0x0001', name: 'GPSLatitudeRef', group: 'GPS', category: 'GPS', dataType: 'ASCII (N/S)', standard: 'EXIF GPS', origin: 'Stored', meaning: 'Hemisphere reference indicating North or South latitude.' },
  { tagId: '0x0002', name: 'GPSLatitude', group: 'GPS', category: 'GPS', dataType: 'Rational[3]', unit: 'degrees', standard: 'EXIF GPS', origin: 'Stored', meaning: 'Geographic latitude stored as degrees, minutes, and seconds.' },
  { tagId: '0x0003', name: 'GPSLongitudeRef', group: 'GPS', category: 'GPS', dataType: 'ASCII (E/W)', standard: 'EXIF GPS', origin: 'Stored', meaning: 'Hemisphere reference indicating East or West longitude.' },
  { tagId: '0x0004', name: 'GPSLongitude', group: 'GPS', category: 'GPS', dataType: 'Rational[3]', unit: 'degrees', standard: 'EXIF GPS', origin: 'Stored', meaning: 'Geographic longitude stored as degrees, minutes, and seconds.' },
  { tagId: '0x0006', name: 'GPSAltitude', group: 'GPS', category: 'GPS', dataType: 'Rational', unit: 'meters', standard: 'EXIF GPS', origin: 'Stored', meaning: 'Elevation above or below sea level at capture time.' },
  { tagId: '0x0007', name: 'GPSTimeStamp', group: 'GPS', category: 'GPS', dataType: 'Rational[3]', unit: 'UTC', standard: 'EXIF GPS', origin: 'Stored', meaning: 'Atomic UTC hour, minute, and second from the GPS receiver.' },
  { tagId: '0x000D', name: 'GPSSpeed', group: 'GPS', category: 'GPS', dataType: 'Rational', unit: 'km/h | mph | knots', standard: 'EXIF GPS', origin: 'Stored', meaning: 'Velocity of the GPS receiver when the photo or video frame was captured.' },
  { tagId: '0x0011', name: 'GPSImgDirection', group: 'GPS', category: 'GPS', dataType: 'Rational', unit: 'degrees', standard: 'EXIF GPS', origin: 'Stored', meaning: 'Compass bearing the camera lens was pointing (0–359.99°).' },
  { tagId: '0x001D', name: 'GPSDateStamp', group: 'GPS', category: 'GPS', dataType: 'ASCII date', standard: 'EXIF GPS', origin: 'Stored', meaning: 'UTC calendar date recorded by the satellite receiver (YYYY:MM:DD).' },
  { tagId: '0x001F', name: 'GPSHPositioningError', group: 'GPS', category: 'GPS', dataType: 'Rational', unit: 'meters', standard: 'EXIF 2.3', origin: 'Stored', meaning: 'Estimated horizontal positioning uncertainty radius reported by the device.' },

  // Hashes & Perceptual
  { tagId: 'CRC-32', name: 'CRC-32 Checksum', group: 'Checksum', category: 'Hashes & Perceptual', dataType: 'Hex (8 chars)', unit: '32 bits', standard: 'ISO 3309 / IEEE 802.3', origin: 'Derived', meaning: 'Fast non-cryptographic error-detection checksum used in PNG chunks and ZIP headers.' },
  { tagId: 'MD5', name: 'MD5 Digest', group: 'Checksum', category: 'Hashes & Perceptual', dataType: 'Hex (32 chars)', unit: '128 bits', standard: 'RFC 1321', origin: 'Derived', meaning: 'Legacy checksum for quick lookup compatibility; vulnerable to chosen-prefix collisions.' },
  { tagId: 'SHA-1', name: 'SHA-1 Digest', group: 'Checksum', category: 'Hashes & Perceptual', dataType: 'Hex (40 chars)', unit: '160 bits', standard: 'FIPS 180-4', origin: 'Derived', meaning: 'Legacy cryptographic hash retained for forensic index matching.' },
  { tagId: 'SHA-256', name: 'SHA-256 Digest', group: 'Checksum', category: 'Hashes & Perceptual', dataType: 'Hex (64 chars)', unit: '256 bits', standard: 'FIPS 180-4', origin: 'Derived', meaning: 'Standard cryptographic hash uniquely fingerprinting exact file bytes.' },
  { tagId: 'SHA-384', name: 'SHA-384 Digest', group: 'Checksum', category: 'Hashes & Perceptual', dataType: 'Hex (96 chars)', unit: '384 bits', standard: 'FIPS 180-4', origin: 'Derived', meaning: 'Truncated SHA-512 variant offering strong security margin and 64-bit performance.' },
  { tagId: 'SHA-512', name: 'SHA-512 Digest', group: 'Checksum', category: 'Hashes & Perceptual', dataType: 'Hex (128 chars)', unit: '512 bits', standard: 'FIPS 180-4', origin: 'Derived', meaning: 'High-strength SHA-2 digest for archival integrity verification.' },
  { tagId: 'SHA3-256', name: 'SHA3-256 Digest', group: 'Checksum', category: 'Hashes & Perceptual', dataType: 'Hex (64 chars)', unit: '256 bits', standard: 'FIPS 202', origin: 'Derived', meaning: 'Keccak sponge-based digest structurally independent from the SHA-2 family.' },
  { tagId: 'SHA3-512', name: 'SHA3-512 Digest', group: 'Checksum', category: 'Hashes & Perceptual', dataType: 'Hex (128 chars)', unit: '512 bits', standard: 'FIPS 202', origin: 'Derived', meaning: '512-bit Keccak sponge digest for maximum collision and preimage resistance.' },
  { tagId: 'BLAKE2b', name: 'BLAKE2b-512 Digest', group: 'Checksum', category: 'Hashes & Perceptual', dataType: 'Hex (128 chars)', unit: '512 bits', standard: 'RFC 7693', origin: 'Derived', meaning: 'High-speed modern cryptographic hash optimized for 64-bit CPUs.' },
  { tagId: 'BLAKE3', name: 'BLAKE3 Digest', group: 'Checksum', category: 'Hashes & Perceptual', dataType: 'Hex (64 chars)', unit: '256 bits', standard: 'BLAKE3 spec', origin: 'Derived', meaning: 'Parallel Merkle-tree cryptographic hash optimized for high-speed forensic hashing.' },
  { tagId: 'FuzzyHash', name: 'Rolling Similarity Hash', group: 'Checksum', category: 'Hashes & Perceptual', dataType: 'Base64 string', standard: 'ms-fuzzy-v1', origin: 'Derived', meaning: 'Context-triggered rolling digest that shares segments across slightly modified files.' },
  { tagId: 'dHash64', name: 'Difference Hash', group: 'Perceptual', category: 'Hashes & Perceptual', dataType: 'Hex (16 chars)', unit: '64 bits', standard: 'Visual Hash', origin: 'Derived', meaning: 'Captures adjacent pixel gradient structure to detect resized or re-compressed duplicate images.' },
  { tagId: 'aHash64', name: 'Average Hash', group: 'Perceptual', category: 'Hashes & Perceptual', dataType: 'Hex (16 chars)', unit: '64 bits', standard: 'Visual Hash', origin: 'Derived', meaning: 'Compares each pixel of an 8×8 grayscale thumbnail to its mean brightness.' },
  { tagId: 'pHash64', name: 'DCT Perceptual Hash', group: 'Perceptual', category: 'Hashes & Perceptual', dataType: 'Hex (16 chars)', unit: '64 bits', standard: 'Visual Hash (DCT)', origin: 'Derived', meaning: 'Uses low-frequency 2D DCT coefficients for strong resilience against compression and minor edits.' },

  // Media & Containers
  { tagId: 'xmpMM:History', name: 'History', group: 'XMP', category: 'Media & Containers', dataType: 'Seq<ResourceEvent>', standard: 'ISO 16684-1', origin: 'Stored', meaning: 'Chronological edit-action history logged by tools like Photoshop or Lightroom.' },
  { tagId: 'hdrgm:Version', name: 'GainMap', group: 'XMP (Ultra HDR)', category: 'Media & Containers', dataType: 'Float / XMP', standard: 'ISO 21496-1 / Gain Map', origin: 'Stored', meaning: 'Indicates an embedded HDR gain map alongside an SDR base JPEG.' },
  { tagId: 'ICC_Profile', name: 'Color Profile Header', group: 'ICC', category: 'Media & Containers', dataType: 'Binary', standard: 'ISO 15076-1', origin: 'Stored', meaning: 'Describes device color gamut (sRGB, Display P3, Adobe RGB) and rendering intent.' },
  { tagId: 'IPTC:By-line', name: 'Creator By-line', group: 'IPTC', category: 'Media & Containers', dataType: 'String', standard: 'IPTC-IIM / Core', origin: 'Stored', meaning: 'Editorial credit for the photographer or creator.' },
  { tagId: 'IPTC:Keywords', name: 'Editorial Keywords', group: 'IPTC', category: 'Media & Containers', dataType: 'String[]', standard: 'IPTC Core', origin: 'Stored', meaning: 'Searchable taxonomy terms embedded by newsroom or DAM workflows.' },
  { tagId: 'IHDR', name: 'PNG Image Header', group: 'PNG Chunk', category: 'Media & Containers', dataType: '13-byte critical', standard: 'ISO/IEC 15948', origin: 'Stored', meaning: 'Declares PNG width, height, bit depth, color type, compression, filter, and interlace mode.' },
  { tagId: 'IDAT', name: 'PNG Image Data', group: 'PNG Chunk', category: 'Media & Containers', dataType: 'zlib stream', standard: 'ISO/IEC 15948', origin: 'Stored', meaning: 'Deflate-compressed scanline pixel data split across one or more IDAT chunks.' },
  { tagId: 'IEND', name: 'PNG Trailer Marker', group: 'PNG Chunk', category: 'Media & Containers', dataType: '0-byte critical', standard: 'ISO/IEC 15948', origin: 'Stored', meaning: 'Marks the formal end of a PNG datastream; bytes after IEND indicate trailing data.' },
  { tagId: 'tEXt / iTXt', name: 'PNG Text Chunks', group: 'PNG Chunk', category: 'Media & Containers', dataType: 'UTF-8 / Latin-1', standard: 'ISO/IEC 15948', origin: 'Stored', meaning: 'Stores software names, prompts, descriptions, XML/XMP, or comments inside PNG files.' },
  { tagId: 'DQT', name: 'Quantization Table', group: 'JPEG Segment', category: 'Media & Containers', dataType: 'Binary matrix', standard: 'ISO/IEC 10918', origin: 'Stored', meaning: '8×8 DCT quantization coefficients useful for estimating JPEG save quality and editor lineage.' },
  { tagId: 'MPF', name: 'Multi-Picture Format', group: 'APP2 / MPF', category: 'Media & Containers', dataType: 'IFD binary', standard: 'CIPA DC-007', origin: 'Stored', meaning: 'Stores secondary JPEGs (depth maps, gain maps, stereo views, previews) inside one JPEG file.' },
  { tagId: 'SEFT', name: 'Samsung Trailer', group: 'Trailer', category: 'Media & Containers', dataType: 'Vendor Footer', standard: 'Samsung Android', origin: 'Stored', meaning: 'Standard mobile camera footer storing UTC time, shot mode, or Motion Photo offsets. Not tampering.' },
  { tagId: 'ftyp', name: 'ISO BMFF File Type Box', group: 'QuickTime / MP4', category: 'Media & Containers', dataType: '4CC brands', standard: 'ISO/IEC 14496-12', origin: 'Stored', meaning: 'Identifies container major and compatible brands (isom, mp42, qt, heic, avif, M4A).' },
  { tagId: 'rotate', name: 'Display Matrix Rotation', group: 'VideoStream', category: 'Media & Containers', dataType: 'Degrees', standard: 'QuickTime / MP4', origin: 'Stored', meaning: 'Instructs video players to rotate frames (90°/180°/270°) without re-encoding pixels.' },
  { tagId: 'APIC', name: 'Embedded Cover Art', group: 'ID3v2', category: 'Media & Containers', dataType: 'MIME + binary', standard: 'ID3v2.3/2.4', origin: 'Stored', meaning: 'Album artwork image embedded directly inside an audio file.' },

  // Documents
  { tagId: '/ByteRange', name: 'PDF Signature ByteRange', group: 'PDF Security', category: 'Documents', dataType: 'Integer[4]', standard: 'ISO 32000', origin: 'Stored', meaning: 'Exact byte offsets covered by an embedded PDF cryptographic signature.' },
  { tagId: '%%EOF', name: 'Incremental Revision Marker', group: 'PDF Structure', category: 'Documents', dataType: 'ASCII Marker', standard: 'ISO 32000', origin: 'Stored', meaning: 'Marks the end of a PDF revision. Multiple %%EOF markers represent valid incremental updates.' },
  { tagId: '/Producer', name: 'PDF Producer', group: 'PDF Info', category: 'Documents', dataType: 'String', standard: 'ISO 32000', origin: 'Stored', meaning: 'Library or engine that converted/generated the final PDF file.' },
  { tagId: '/JavaScript', name: 'PDF Active Script Flag', group: 'PDF Security', category: 'Documents', dataType: 'Dict / Stream', standard: 'ISO 32000', origin: 'Stored', meaning: 'Indicates executable script actions embedded inside a PDF document.' },
  { tagId: 'BaseFont', name: 'Embedded Font Name', group: 'PDF Fonts', category: 'Documents', dataType: 'Name', standard: 'ISO 32000', origin: 'Stored', meaning: 'Font families referenced or subset-embedded within the PDF.' },
  { tagId: 'lastModifiedBy', name: 'Last Modified By', group: 'OOXML Core', category: 'Documents', dataType: 'String', standard: 'ECMA-376', origin: 'Stored', meaning: 'Account or username of the last person to save an Office document.' },
  { tagId: 'Template', name: 'Document Template Path', group: 'OOXML App', category: 'Documents', dataType: 'String / Path', standard: 'ECMA-376', origin: 'Stored', meaning: 'Template name or local path used to create the file; may reveal usernames or network shares.' },
  { tagId: 'TrackRevisions', name: 'Tracked Changes Flag', group: 'OOXML Review', category: 'Documents', dataType: 'Boolean / XML', standard: 'ECMA-376', origin: 'Stored', meaning: 'Flags <w:ins> or <w:del> revision markup that can preserve deleted draft text.' },
  { tagId: 'vbaProject.bin', name: 'VBA Macro Storage', group: 'OOXML Security', category: 'Documents', dataType: 'OLE Compound', standard: 'ECMA-376', origin: 'Stored', meaning: 'Embedded executable macro container inside Office documents (.docm/.xlsm/.docx).' },

  // Code & Binary
  { tagId: 'BOM', name: 'Byte Order Mark', group: 'Source Code', category: 'Code & Binary', dataType: '2–3 bytes', standard: 'Unicode', origin: 'Stored', meaning: 'Leading magic bytes indicating UTF-8, UTF-16LE, or UTF-16BE text encoding.' },
  { tagId: 'Shebang', name: 'Interpreter Directive (#!)', group: 'Source Code', category: 'Code & Binary', dataType: 'ASCII line', standard: 'POSIX', origin: 'Stored', meaning: 'First-line hint identifying the runtime interpreter (python3, node, bash, lua, etc.).' },
  { tagId: 'CycloneDX', name: 'Software Bill of Materials', group: 'SBOM', category: 'Code & Binary', dataType: 'JSON 1.5', standard: 'CycloneDX', origin: 'Derived', meaning: 'Structured dependency inventory generated from manifests like package.json or Cargo.toml.' },
  { tagId: 'SPDX-ID', name: 'License Identifier', group: 'Source Header', category: 'Code & Binary', dataType: 'String', standard: 'SPDX', origin: 'Stored', meaning: 'Standardized machine-readable license declaration found in file headers.' },
  { tagId: 'TimeDateStamp', name: 'PE Compile Timestamp', group: 'PE Header', category: 'Code & Binary', dataType: 'uint32 epoch', standard: 'Microsoft PE/COFF', origin: 'Stored', meaning: 'UTC build timestamp in Windows executables (may be zeroed or spoofed in reproducible builds).' },
  { tagId: 'EntryPoint', name: 'Binary Entry Address', group: 'PE / ELF / Mach-O', category: 'Code & Binary', dataType: 'Hex RVA/VA', standard: 'OS ABI', origin: 'Stored', meaning: 'Memory address where program execution begins after loading.' },
  { tagId: 'CLR', name: '.NET Assembly Header', group: 'PE Optional', category: 'Code & Binary', dataType: 'Data Directory', standard: 'ECMA-335', origin: 'Stored', meaning: 'Indicates managed .NET IL bytecode inside a PE executable or DLL.' },

  // Security & Forensics
  { tagId: 'c2pa.manifest', name: 'Content Credentials', group: 'JUMBF / C2PA', category: 'Security & Forensics', dataType: 'CBOR / COSE', standard: 'C2PA 2.x', origin: 'Stored', meaning: 'Cryptographically signed provenance claim describing capture, edits, or AI generation.' },
  { tagId: 'Entropy', name: 'Shannon Entropy', group: 'Statistics', category: 'Security & Forensics', dataType: 'Float (0–8)', unit: 'bits/byte', standard: 'Information Theory', origin: 'Statistical', meaning: 'Measures byte randomness. Values near 8.0 occur in compressed media, encrypted data, or random noise.' },
  { tagId: 'ChiSquare', name: 'PoV Chi-Square', group: 'Stego Test', category: 'Security & Forensics', dataType: 'Float (p-value)', standard: 'Westfeld & Pfitzmann', origin: 'Statistical', meaning: 'Tests whether adjacent byte pairs are artificially equalized by sequential LSB replacement.' },
  { tagId: 'LSB-Plane', name: 'Least Significant Bit Plane', group: 'Stego Test', category: 'Security & Forensics', dataType: 'Bitplane (0–7)', standard: 'Spatial Analysis', origin: 'Statistical', meaning: 'Visualizes bit 0–2 of RGB channels to inspect unusual noise or embedded payloads.' },
  { tagId: 'ExtMismatch', name: 'Extension vs Magic Mismatch', group: 'Integrity', category: 'Security & Forensics', dataType: 'Boolean', standard: 'Content Sniffing', origin: 'Derived', meaning: 'Flags files whose filename extension disagrees with their actual binary magic-byte header.' },
  { tagId: 'ZipSlip', name: 'Path Traversal Entry', group: 'Archive Security', category: 'Security & Forensics', dataType: 'Path check', standard: 'CWE-22', origin: 'Derived', meaning: 'Archive entry containing "../" or absolute path segments that could escape the extraction folder.' },
  { tagId: 'ZipBomb', name: 'Extreme Compression Ratio', group: 'Archive Security', category: 'Security & Forensics', dataType: 'Ratio check', standard: 'CWE-409', origin: 'Derived', meaning: 'Warns when uncompressed archive size dwarfs compressed size beyond safe thresholds.' },
  { tagId: 'SecretMask', name: 'Masked Credential Finding', group: 'Code Security', category: 'Security & Forensics', dataType: 'Redacted string', standard: 'Static Scan', origin: 'Derived', meaning: 'Flags likely API keys, tokens, or private keys while masking values so secrets are never exposed.' },
];
