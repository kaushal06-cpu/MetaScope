export type MediaCategory = 'image' | 'video' | 'audio' | 'document' | 'code' | 'archive' | 'binary' | 'generic';

export type PrivacyRiskLevel = 'high' | 'medium' | 'low';

export type MetadataOrigin = 'stored' | 'derived' | 'statistical';

export type AnalysisMode = 'full' | 'sampled' | 'exhaustive' | 'local-sampled' | 'paste-virtual';

export type ToolSource =
  | 'ExifTool'
  | 'exifr'
  | 'ffprobe'
  | 'music-metadata'
  | 'pdf-lib'
  | 'OOXML Parser'
  | 'OpenDocument'
  | 'Binary Parser'
  | 'Code Analyzer'
  | 'Archive Streamer'
  | 'Integrity Engine'
  | 'Local Worker'
  | 'Node Crypto'
  | 'Filesystem'
  | 'Provenance Screening'
  | 'AI Detector'
  | 'Pixel Analysis'
  | 'MetaScope';

export interface ToolProvenance {
  name: string;
  version: string | null;
  role: string;
}

export interface ConflictValue {
  source: ToolSource;
  value: string;
}

export interface MetadataConflict {
  id: string;
  field: string;
  label: string;
  values: ConflictValue[];
  note: string;
}

export interface MetadataEntry {
  key: string;
  label: string;
  value: string;
  /** Raw unmodified value as stored in file (e.g. ExifTool -n numeric/original string) */
  rawValue?: string;
  /** Interpreted human-readable value */
  interpretedValue?: string;
  /** Metadata group (e.g. EXIF, IFD0, IPTC, XMP, ICC_Profile, QuickTime, PDF, ID3v2, File) */
  group?: string;
  /** Exact tag name inside the group */
  tag?: string;
  /** Hexadecimal or numeric tag ID where available */
  tagId?: string;
  /** Tool that extracted this field */
  source?: ToolSource;
  /** Stored inside the file vs computed/derived by MetaScope */
  origin?: MetadataOrigin;
  /** Human explanation shown in tooltip */
  description?: string;
  /** Conflict flag if two extractors disagreed */
  conflict?: ConflictValue[];
  sensitive?: boolean;
  sensitiveReason?: 'gps' | 'device' | 'author' | 'software' | 'serial' | 'document';
  mono?: boolean;
}

export interface FileInfoMetadata {
  name: string;
  sizeBytes: number;
  sizeFormatted: string;
  mimeType: string;
  declaredMimeType: string;
  declaredExtension: string;
  detectedExtension: string;
  signatureLabel: string;
  extensionMismatch: boolean;
  category: MediaCategory;
  createdAt: string | null;
  modifiedAt: string | null;
  accessedAt?: string | null;
  crc32?: string;
  md5: string;
  sha1: string;
  sha256: string;
  sha384?: string;
  sha512?: string;
  sha3_256?: string;
  sha3_512?: string;
  blake2b512?: string;
  blake3?: string;
  fuzzyHash?: string | null;
  fuzzyHashAlgo?: string | null;
  perceptualHash?: string | null;
  aHash?: string | null;
  pHash?: string | null;
  analysisMode?: AnalysisMode;
}

export interface ImageExifMetadata {
  make?: string | null;
  model?: string | null;
  lensModel?: string | null;
  lensMake?: string | null;
  iso?: number | string | null;
  aperture?: string | null;
  shutterSpeed?: string | null;
  focalLength?: string | null;
  focalLength35mm?: string | null;
  flash?: string | null;
  exposureProgram?: string | null;
  exposureMode?: string | null;
  exposureCompensation?: string | null;
  meteringMode?: string | null;
  whiteBalance?: string | null;
  software?: string | null;
  artist?: string | null;
  copyright?: string | null;
  bodySerialNumber?: string | null;
  lensSerialNumber?: string | null;
  dateTimeOriginal?: string | null;
  dateTimeOriginalRaw?: string | null;
  offsetTimeOriginal?: string | null;
  createDate?: string | null;
  modifyDate?: string | null;
  makerNotePresent?: boolean;
  makerNoteSizeBytes?: number | null;
  raw?: Record<string, string>;
}

export interface ImageMetadata {
  width: number | null;
  height: number | null;
  megapixels: string | null;
  aspectRatio: string | null;
  colorSpace: string | null;
  bitDepth: string | null;
  dpiX: number | null;
  dpiY: number | null;
  orientation: string | null;
  hasAlpha: boolean | null;
  frameCount: number | null;
  exif: ImageExifMetadata | null;
  iptc: Record<string, string> | null;
  xmp: Record<string, string> | null;
  iccProfile: Record<string, string> | null;
}

export interface GpsMetadata {
  latitude: number;
  longitude: number;
  altitudeMeters: number | null;
  latitudeRef: string;
  longitudeRef: string;
  formattedDms: string;
  formattedDecimal: string;
  googleMapsUrl: string;
  openStreetMapUrl: string;
  timestamp: string | null;
  speed: string | null;
  direction: string | null;
  accuracyMeters?: number | null;
  datum?: string | null;
}

export interface VideoMetadata {
  containerFormat: string | null;
  containerLongName: string | null;
  durationSeconds: number | null;
  durationFormatted: string | null;
  width: number | null;
  height: number | null;
  resolution: string | null;
  aspectRatio: string | null;
  frameRate: number | null;
  frameRateFormatted: string | null;
  videoCodec: string | null;
  videoCodecLong: string | null;
  videoProfile: string | null;
  pixelFormat: string | null;
  colorSpace: string | null;
  bitrateBps: number | null;
  bitrateFormatted: string | null;
  videoBitrateFormatted: string | null;
  audioCodec: string | null;
  audioCodecLong: string | null;
  audioChannels: number | null;
  audioChannelLayout: string | null;
  audioSampleRateHz: number | null;
  audioSampleRateFormatted: string | null;
  audioBitrateFormatted: string | null;
  streamCount: number | null;
  creationDate: string | null;
  creationDateRaw?: string | null;
  rotation: number | null;
  encoder: string | null;
  deviceMake: string | null;
  deviceModel: string | null;
  locationRaw: string | null;
  tags: Record<string, string> | null;
}

export interface AudioMetadata {
  container: string | null;
  codec: string | null;
  codecProfile: string | null;
  lossless: boolean | null;
  durationSeconds: number | null;
  durationFormatted: string | null;
  bitrateBps: number | null;
  bitrateFormatted: string | null;
  sampleRateHz: number | null;
  sampleRateFormatted: string | null;
  bitsPerSample: number | null;
  channels: number | null;
  tagTypes: string[];
  title: string | null;
  artist: string | null;
  album: string | null;
  albumArtist: string | null;
  year: number | null;
  track: string | null;
  genre: string | null;
  composer: string | null;
  comment: string | null;
  encoder: string | null;
  copyright: string | null;
  bpm: number | null;
  coverArtMime: string | null;
  coverArtSizeBytes: number | null;
  tags: Record<string, string> | null;
}

export interface DocumentMetadata {
  docType: 'pdf' | 'docx' | 'xlsx' | 'pptx' | 'odt' | 'ods' | 'odp';
  title: string | null;
  author: string | null;
  subject: string | null;
  keywords: string | null;
  creator: string | null;
  producer: string | null;
  lastModifiedBy: string | null;
  company: string | null;
  template: string | null;
  revision: string | null;
  totalEditTimeMinutes: number | null;
  creationDate: string | null;
  creationDateRaw?: string | null;
  modificationDate: string | null;
  modificationDateRaw?: string | null;
  pageCount: number | null;
  wordCount: number | null;
  slideCount: number | null;
  sheetCount: number | null;
  pdfVersion: string | null;
  encrypted: boolean | null;
  hasJavaScript: boolean | null;
  hasAttachments: boolean | null;
  attachmentNames: string[];
  embeddedFonts: string[];
  objectCount: number | null;
  hasTrackedChanges: boolean | null;
  hasComments: boolean | null;
  commentCount: number | null;
  hasMacros: boolean | null;
  properties: Record<string, string> | null;
}

export interface FileStructureSegment {
  offset: string;
  name: string;
  size?: number;
  detail?: string;
}

export interface FileStructureInfo {
  hexPreview: string;
  asciiPreview: string;
  bytesInspected: number;
  entropy: number;
  entropyLabel: string;
  printableStrings: string[];
  segments: FileStructureSegment[];
}

export interface CaptureTimelineEvent {
  label: string;
  rawValue: string;
  source: ToolSource;
  timezoneOffset?: string | null;
  kind: 'capture' | 'modify' | 'filesystem' | 'gps';
}

export interface SmartInsight {
  id: string;
  severity: 'high' | 'medium' | 'low' | 'info';
  category:
    | 'software'
    | 'date'
    | 'gps'
    | 'device'
    | 'thumbnail'
    | 'missing'
    | 'document'
    | 'conflict'
    | 'extension';
  title: string;
  explanation: string;
  evidenceFields: string[];
}

export interface IntegrityIndicator {
  level: 'clean' | 'caution' | 'alert';
  label: string;
  summary: string;
}

export interface PrivacyFinding {
  id: string;
  category: 'gps' | 'device' | 'author' | 'software' | 'serial' | 'document';
  severity: PrivacyRiskLevel;
  title: string;
  description: string;
  fields: string[];
}

export interface PrivacySummary {
  hasSensitiveData: boolean;
  riskLevel: PrivacyRiskLevel | 'none';
  findings: PrivacyFinding[];
}

export type SectionId =
  | 'file'
  | 'image'
  | 'exif'
  | 'capture'
  | 'iptc'
  | 'xmp'
  | 'icc'
  | 'gps'
  | 'video'
  | 'audio'
  | 'document'
  | 'code'
  | 'binary'
  | 'archive'
  | 'extended'
  | 'software'
  | 'raw';

export interface MetadataSectionGroup {
  id: SectionId;
  title: string;
  subtitle: string;
  entries: MetadataEntry[];
}

export interface EmbeddedAssets {
  thumbnailDataUrl: string | null;
  embeddedThumbDataUrl: string | null;
  embeddedThumbDimensions: string | null;
  previewDataUrl: string | null;
  coverArtDataUrl: string | null;
  xmpPacketXml: string | null;
  makerNotePresent: boolean;
}

export interface InspectionResult {
  id: string;
  inspectedAt: string;
  processingMs: number;
  category: MediaCategory;
  file: FileInfoMetadata;
  image: ImageMetadata | null;
  video: VideoMetadata | null;
  audio: AudioMetadata | null;
  document: DocumentMetadata | null;
  gps: GpsMetadata | null;
  privacy: PrivacySummary;
  insights: SmartInsight[];
  integrity: IntegrityIndicator;
  conflicts: MetadataConflict[];
  timeline: CaptureTimelineEvent[];
  structure: FileStructureInfo;
  sections: MetadataSectionGroup[];
  rawExifTool: Record<string, string | number | boolean | null> | null;
  rawExifToolInterpreted: Record<string, string | number | boolean | null> | null;
  tools: ToolProvenance[];
  assets: EmbeddedAssets;
  thumbnailDataUrl: string | null;
  serverDeletedFile: boolean;
  /** Analysis scan mode used for this report */
  analysisMode?: AnalysisMode;
  /** Complete byte-level forensic report */
  forensics?: ForensicsReport | null;
  /** Phase 2: Source code static analysis report */
  codeReport?: CodeAnalysisReport | null;
  /** Phase 2: Compiled binary analysis report */
  binaryReport?: BinaryAnalysisReport | null;
  /** Phase 3: Streaming archive inspection report */
  archiveReport?: ArchiveAnalysisReport | null;
  /** Phase 4: Structured integrity & trailer classification */
  integrityReport?: IntegrityReport | null;
  /** Phase 5: Extended format details (SQLite, EML, X.509 cert, Font) */
  extendedFormat?: ExtendedFormatReport | null;
  /** AI-generated content provenance & heuristic screening */
  aiDetection?: AiDetectionReport | null;
  /** Optional pixel-level editing/compression indicators (separate from metadata verdict) */
  pixelAnalysis?: PixelAnalysisReport | null;
  /** Video multi-frame, scene-change, temporal consistency & A/V sync forensics */
  videoForensics?: VideoForensicsReport | null;
  /** Audio multi-segment spectral, bandwidth, noise-floor & codec forensics */
  audioForensics?: AudioForensicsReport | null;
  /** Document embedded-image extraction, scan & structural forensics */
  documentForensics?: DocumentForensicsExtended | null;
  /** Source code explicit generation signatures & provenance markers */
  codeProvenance?: CodeProvenanceReport | null;
  /** Structural validity gate result */
  validity?: ValidityReport;
}

export type ValidityStatus = 'valid' | 'damaged' | 'unreadable';

export interface ValidityReport {
  status: ValidityStatus;
  reasons: string[];
}

export interface StripMetadataResult {
  filename: string;
  mode: 'all' | 'gps';
  originalSizeBytes: number;
  strippedSizeBytes: number;
  originalFieldCount: number;
  remainingFieldCount: number;
  removedTags: string[];
  remainingTags: string[];
  mimeType: string;
  fileBase64: string;
}

export interface PdfReportRequest {
  report: InspectionResult;
  hideSensitive: boolean;
  includeThumbnail: boolean;
  includeMap: boolean;
  valueMode?: 'interpreted' | 'raw';
}

/* ============================================================
   Phase A: Async Jobs & Chunked Resumable Uploads
   ============================================================ */

export type InspectionJobStage =
  | 'queued'
  | 'verifying'
  | 'extracting'
  | 'analyzing'
  | 'building'
  | 'done'
  | 'error'
  | 'cancelled';

export interface InspectionJobStatus {
  jobId: string;
  status: 'pending' | 'running' | 'done' | 'error' | 'cancelled';
  stage: InspectionJobStage;
  percent: number;
  fileName: string;
  createdAt: string;
  updatedAt: string;
  result?: InspectionResult;
  error?: string;
  code?: string;
  httpStatus?: number;
  analysisMode?: AnalysisMode;
}

export interface ChunkUploadInitRequest {
  fileName: string;
  sizeBytes: number;
  mimeType?: string;
  expectedSha256?: string;
  lastModified?: number;
}

export interface ChunkUploadInitResponse {
  uploadId: string;
  chunkSizeBytes: number;
  totalChunks: number;
  uploadedChunks: number[];
  expiresAt: string;
}

export interface ChunkUploadStatusResponse {
  uploadId: string;
  fileName: string;
  sizeBytes: number;
  chunkSizeBytes: number;
  totalChunks: number;
  uploadedChunks: number[];
  expiresAt: string;
}

export interface ChunkUploadCompleteResponse {
  jobId: string;
  status: 'pending' | 'running';
  stage: InspectionJobStage;
  sizeBytes: number;
  sha256: string;
}

/* ============================================================
   Phase B: Complete Forensic Analysis Engine Types
   ============================================================ */

export type DataOriginKind = 'stored' | 'derived' | 'statistical';

export type StegoVerdict = 'no_evidence' | 'inconclusive' | 'suspicious';

export interface SignatureHit {
  location: 'file' | 'decompressed' | 'lsb-R' | 'lsb-G' | 'lsb-B' | 'lsb-RGB';
  offset: number;
  signature: string;
  mimeHint: string;
}

export interface StringsSummary {
  totalCount: number;
  sample: string[];
  urlCount: number;
  emailCount: number;
}

export interface MissingMetadataItem {
  key: string;
  label: string;
  present: boolean;
  valuePreview?: string | null;
  sensitive?: boolean;
}

export interface StegoAssessment {
  verdict: StegoVerdict;
  verdictLabel: 'No evidence found' | 'Inconclusive' | 'Suspicious indicators';
  confidence: 'low' | 'moderate' | 'high';
  summary: string;
  reasons: string[];
  limits: string[];
}

export interface OverallAssessment {
  dimensionsClass: string;
  format: string;
  transparency: string;
  metadataRichness: string;
  integrityStatus: 'valid' | 'warning' | 'invalid';
  integritySummary: string;
  conclusion: string;
}

/* ---- PNG Deep Forensics ---- */

export interface PngChunkDetail {
  offset: number;
  length: number;
  type: string;
  crcExpectedHex: string;
  crcActualHex: string;
  crcValid: boolean;
  critical: boolean;
  detail?: string;
}

export interface PngIhdrInfo {
  width: number;
  height: number;
  bitDepth: number;
  colorType: number;
  colorTypeName: string;
  compression: number;
  filter: number;
  interlace: number;
  interlaceName: string;
}

export interface ColorChannelStats {
  channel: 'R' | 'G' | 'B' | 'A';
  min: number;
  max: number;
  mean: number;
  stdDev: number;
  entropy: number;
  histogram: number[];
}

export interface NistTestResult {
  name: string;
  statistic: number;
  pValue: number;
  passed: boolean;
  note: string;
}

export interface BitPlaneInfo {
  channel: 'R' | 'G' | 'B';
  bit: number;
  onesPercent: number;
  previewDataUrl: string | null;
}

export interface LsbChannelSummary {
  channel: 'R' | 'G' | 'B';
  bytesExtracted: number;
  zerosPercent: number;
  onesPercent: number;
  entropy: number;
}

export interface PngForensicsData {
  signatureValid: boolean;
  ihdr: PngIhdrInfo | null;
  chunks: PngChunkDetail[];
  idatCount: number;
  idatSizes: number[];
  iendOffset: number | null;
  trailingBytesCount: number;
  trailingBytesPreviewHex: string | null;
  ancillaryChunks: Array<{ type: string; offset: number; length: number; summary: string }>;
  crcErrors: number;
  imageFacts: {
    aspectRatio: string | null;
    totalPixels: number;
    colorMode: string;
    channels: number;
    hasTransparency: boolean;
    isAnimated: boolean;
    animationFrames: number | null;
    fileSizeBytes: number;
    fileSizeKb: number;
    dpiX: number | null;
    dpiY: number | null;
    gamma: number | null;
    hasEmbeddedThumbnail: boolean;
    iccProfileName: string | null;
  };
  colorAnalysis: {
    decoded: boolean;
    decodeNote?: string;
    uniqueRgbaCount: number | null;
    alphaMin: number | null;
    alphaMax: number | null;
    fullyOpaquePixels: number | null;
    fullyTransparentPixels: number | null;
    channels: ColorChannelStats[];
  };
  entropy: {
    wholeFile: number;
    combinedRgb: number | null;
    perChannel: { R: number | null; G: number | null; B: number | null; A: number | null };
    compressedIdatBytes: number;
    decompressedBytes: number | null;
    compressionRatio: number | null;
  };
  lsbExtraction: LsbChannelSummary[];
  bitPlanes: BitPlaneInfo[];
  chiSquare: {
    chiSquare: number;
    degreesOfFreedom: number;
    pValue: number;
    interpretation: string;
  } | null;
  nistTests: NistTestResult[];
  neighborCorrelation: {
    horizontalR: number;
    verticalR: number;
    horizontalG: number;
    verticalG: number;
    horizontalB: number;
    verticalB: number;
  } | null;
  signatureHits: SignatureHit[];
  stringsSummary: StringsSummary;
}

/* ---- JPEG Deep Forensics ---- */

export interface JpegForensicsData {
  segments: Array<{ offset: number; marker: string; name: string; length: number; detail?: string }>;
  quantizationTables: Array<{ tableId: number; precisionBits: number; offset: number }>;
  encoding: 'progressive' | 'baseline' | 'other';
  subsampling: string | null;
  width: number | null;
  height: number | null;
  components: number | null;
  bytesAfterEoi: number;
  trailingBytesPreviewHex: string | null;
  embeddedThumbCount: number;
}

/* ---- GIF / WEBP / BMP / TIFF Forensics ---- */

export interface GenericImageForensicsData {
  format: string;
  framesCount: number | null;
  chunks: Array<{ offset: number; name: string; size: number; detail?: string }>;
  trailingBytes: number;
  notes: string[];
}

/* ---- PDF Deep Forensics ---- */

export interface PdfForensicsData {
  version: string | null;
  revisionCount: number;
  incrementalUpdates: boolean;
  objectCount: number | null;
  pageCount: number | null;
  encrypted: boolean;
  encryptDetails: string | null;
  hasJavaScript: boolean;
  hasEmbeddedFiles: boolean;
  embeddedFileNames: string[];
  hasForms: boolean;
  fonts: string[];
  xmpHistoryPresent: boolean;
  producer: string | null;
  creator: string | null;
  creationDate: string | null;
  modificationDate: string | null;
  trailingBytesAfterEof: number;
  trailingBytesPreviewHex: string | null;
}

/* ---- Office & ODF Deep Forensics ---- */

export interface OfficeForensicsData {
  docType: 'docx' | 'xlsx' | 'pptx' | 'odt' | 'ods' | 'odp';
  author: string | null;
  lastModifiedBy: string | null;
  company: string | null;
  template: string | null;
  revision: string | null;
  totalEditTimeMinutes: number | null;
  commentCount: number;
  hasTrackedChanges: boolean;
  hasMacros: boolean;
  vbaProjectPresent: boolean;
  embeddedObjectsCount: number;
  externalLinks: string[];
  hiddenSheetsOrSlides: string[];
}

/* ---- Video & Audio Deep Forensics ---- */

export interface MediaForensicsData {
  streams: Array<{
    index: number;
    type: string;
    codec: string;
    profile: string | null;
    width: number | null;
    height: number | null;
    sampleRate: string | null;
    channels: number | null;
    bitrate: string | null;
    duration: string | null;
  }>;
  containerBoxes: Array<{ offset: string; type: string; size: number; detail?: string }>;
  chapters: Array<{ title: string; startSec: number; endSec: number }>;
  encoderTraces: string[];
  timecodes: string[];
  rawRotation: number | null;
  displayResolution: string | null;
  coverArtPresent: boolean;
  tagCount: number;
}

export interface ForensicsReport {
  category: MediaCategory;
  fullFileEntropy: number;
  fullFileBytes: number;
  trailingDataBytes: number;
  signatureHits: SignatureHit[];
  stringsSummary: StringsSummary;
  missingMetadataChecklist: MissingMetadataItem[];
  missingMetadataNote: string;
  stegoAssessment: StegoAssessment;
  overallAssessment: OverallAssessment;
  png?: PngForensicsData;
  jpeg?: JpegForensicsData;
  genericImage?: GenericImageForensicsData;
  pdf?: PdfForensicsData;
  office?: OfficeForensicsData;
  media?: MediaForensicsData;
  entropyMap?: Array<{ offsetBytes: number; lengthBytes: number; entropy: number; label: string }>;
  analysisMode?: AnalysisMode;
}

/* ============================================================
   Phase 2: Source Code, Manifest SBOM & Compiled Binary Types
   ============================================================ */

export interface CodeSecretFinding {
  id: string;
  type: string;
  severity: 'critical' | 'high' | 'medium' | 'low';
  line: number;
  maskedPreview: string;
  note: string;
}

export interface CodeSuspiciousCall {
  pattern: string;
  line: number;
  snippet: string;
  risk: 'high' | 'medium' | 'low';
  reason: string;
}

export interface ManifestDependency {
  name: string;
  version: string;
  scope?: 'runtime' | 'dev' | 'optional' | 'build';
  ecosystem: 'npm' | 'pypi' | 'maven' | 'gradle' | 'cargo' | 'go' | 'unknown';
}

export interface CodeAnalysisReport {
  language: string;
  detectionMethod: 'extension' | 'shebang' | 'content' | 'hint';
  encoding: string;
  hasBom: boolean;
  lineEndings: 'LF' | 'CRLF' | 'CR' | 'Mixed' | 'Single-line';
  totalLines: number;
  codeLines: number;
  commentLines: number;
  blankLines: number;
  functionsCount: number;
  classesCount: number;
  functionsSample: string[];
  classesSample: string[];
  imports: string[];
  todoCount: number;
  minifiedOrObfuscated: boolean;
  obfuscationScore: number;
  obfuscationReasons: string[];
  licenseHint: string | null;
  copyrightHeaders: string[];
  authorsDetected: string[];
  emailsDetected: string[];
  urlsDetected: string[];
  ipsDetected: string[];
  domainsDetected: string[];
  secretFindings: CodeSecretFinding[];
  suspiciousCalls: CodeSuspiciousCall[];
  largeBase64Blobs: Array<{ line: number; length: number; preview: string }>;
  highEntropyStrings: Array<{ line: number; entropy: number; maskedPreview: string }>;
  manifestType: 'package.json' | 'requirements.txt' | 'pom.xml' | 'build.gradle' | 'Cargo.toml' | 'go.mod' | null;
  dependencies: ManifestDependency[];
  cycloneDxSbom: Record<string, unknown> | null;
  isVirtualPaste: boolean;
  staticOnlyNotice: string;
}

export interface BinarySectionInfo {
  name: string;
  virtualSize: number;
  rawSize: number;
  entropy?: number;
  flags?: string;
}

export interface BinaryAnalysisReport {
  format: 'PE' | 'ELF' | 'Mach-O' | 'Java Class' | 'Python Bytecode' | 'JAR/APK/WAR' | 'Unknown Binary';
  architecture: string;
  bitness: 32 | 64 | null;
  endianness: 'Little-Endian' | 'Big-Endian' | null;
  compileTimestamp: string | null;
  entryPoint: string | null;
  subsystemOrOs: string | null;
  isDotNet: boolean;
  hasDebugInfo: boolean;
  hasSignature: boolean;
  packerIndicators: string[];
  sections: BinarySectionInfo[];
  importsSample: string[];
  versionDetail: string | null;
  manifestSummary: Record<string, string> | null;
}

/* ============================================================
   Phase 3: Streaming Archive Analysis Types
   ============================================================ */

export type ArchiveAnomalyType =
  | 'zip_slip'
  | 'absolute_path'
  | 'symlink_escape'
  | 'duplicate_name'
  | 'nested_archive'
  | 'zip_bomb'
  | 'extension_mismatch'
  | 'executable_or_script'
  | 'hidden_file'
  | 'leading_data'
  | 'trailing_data'
  | 'overlapping_entry'
  | 'timestamp_anomaly'
  | 'encrypted_entry'
  | 'crc_mismatch';

export interface ArchiveAnomaly {
  type: ArchiveAnomalyType;
  severity: 'info' | 'notice' | 'warning' | 'critical';
  path: string;
  detail: string;
}

export interface ArchiveEntryInfo {
  index: number;
  path: string;
  isDirectory: boolean;
  isSymlink: boolean;
  symlinkTarget: string | null;
  compressedSize: number;
  uncompressedSize: number;
  ratio: number;
  crc32Hex: string;
  crcVerified: boolean | null;
  method: string;
  modifiedAt: string | null;
  creatorOs: string;
  permissions: string | null;
  encrypted: boolean;
  comment: string | null;
  detectedTypeHint: string;
  depth: number;
  localHeaderOffset: number;
  anomalies: ArchiveAnomalyType[];
}

export interface ArchiveAnalysisReport {
  format: 'ZIP' | 'TAR' | 'TAR.GZ' | '7Z' | 'RAR' | 'JAR' | 'APK' | 'WHL';
  totalEntries: number;
  fileCount: number;
  directoryCount: number;
  totalCompressedBytes: number;
  totalUncompressedBytes: number;
  overallRatio: number;
  encryptedCount: number;
  leadingBytes: number;
  trailingBytes: number;
  truncatedByLimit: boolean;
  maxDepthReached: number;
  entries: ArchiveEntryInfo[];
  anomalies: ArchiveAnomaly[];
  typeBreakdown: Array<{ type: string; count: number; totalBytes: number }>;
  largestEntries: Array<{ path: string; uncompressedSize: number; compressedSize: number }>;
  nestedArchivesFound: string[];
  notice: string;
}

/* ============================================================
   Phase 4: Metadata Integrity, Trailer Classification & C2PA
   ============================================================ */

export type IntegritySeverity = 'info' | 'notice' | 'warning' | 'critical';

export interface TrailingDataFinding {
  container: string;
  offset: number;
  sizeBytes: number;
  percentOfFile: number;
  classification: string;
  severity: IntegritySeverity;
  explanation: string;
  hexPreview: string;
  asciiPreview: string;
  knownSignature: string | null;
  isTamperingLikely: boolean;
}

export interface IntegrityCheckItem {
  id: string;
  label: string;
  status: 'pass' | 'notice' | 'warn' | 'fail' | 'na';
  weight: number;
  detail: string;
}

export type CryptoProvenanceStatus = 'verified' | 'present_invalid_or_untrusted' | 'absent';

export interface C2paSummary {
  present: boolean;
  claimGenerator: string | null;
  manifestCount: number;
  actionsDetected: string[];
  signaturePresent: boolean;
  verified?: boolean;
  trustedIssuer?: boolean;
  hashesMatch?: boolean;
  verificationStatus?: 'none' | 'present_unverified' | 'verified';
  cryptoStatus?: CryptoProvenanceStatus;
  validationState?: 'Trusted' | 'Valid' | 'Invalid' | null;
  issuer?: string | null;
  signingTime?: string | null;
  signingAlgorithm?: string | null;
  digitalSourceTypes?: string[];
  softwareAgents?: string[];
  failureCodes?: string[];
  successCodes?: string[];
  trustListDate?: string | null;
  note: string;
}

export interface PdfSignatureSummary {
  present: boolean;
  count: number;
  byteRanges: string[];
  filters: string[];
  subFilters: string[];
  signingDates: string[];
  coversWholeFile: boolean | null;
  note: string;
}

export interface IntegrityReport {
  score: number;
  grade: 'High confidence' | 'Generally consistent' | 'Review suggested' | 'Multiple anomalies';
  scoreBreakdown: Array<{ category: string; score: number; maxScore: number }>;
  checks: IntegrityCheckItem[];
  trailingFindings: TrailingDataFinding[];
  c2pa: C2paSummary;
  pdfSignatures: PdfSignatureSummary | null;
  mpfDetected: boolean;
  ultraHdrDetected: boolean;
  motionPhotoDetected: boolean;
  methodologyNote: string;
}

/* ============================================================
   Phase 5: Extended Formats (SQLite, Email, X.509 Cert, Fonts)
   ============================================================ */

export interface ExtendedFormatReport {
  kind: 'sqlite' | 'email' | 'certificate' | 'font';
  title: string;
  fields: Array<{ label: string; value: string; mono?: boolean }>;
  receivedChain?: string[];
}

/* ============================================================
   AI-Generated Content / Provenance Screening Types
   ============================================================ */

export type AiVerdict =
  | 'ai_markers_found'
  | 'camera_markers_found'
  | 'no_provenance_data'
  | 'conflicting_signals';

export type FinalVerdictState =
  | 'ai_verified_provenance'
  | 'likely_ai_classifier'
  | 'ai_manipulated'
  | 'human_origin_evidence'
  | 'no_ai_evidence'
  | 'inconclusive'
  | 'unsupported';

export type FusionDomainId =
  | 'metadata'
  | 'crypto_provenance'
  | 'watermark'
  | 'neural_classifier'
  | 'structural_forensics'
  | 'file_integrity'
  | 'temporal_consistency';

export interface FusionDomainSignal {
  domain: FusionDomainId;
  label: string;
  status: 'ai_support' | 'ai_edit_support' | 'human_support' | 'anomaly' | 'neutral' | 'unavailable' | 'unsupported';
  strength: 'strong' | 'moderate' | 'weak' | 'none';
  summary: string;
  detail: string;
}

export interface EvidenceFusionSummary {
  /** Raw/calibrated model probability when a neural image classifier ran (null for video/audio/doc/code) */
  modelProbability: number | null;
  /** Calibrated confidence tier for the active verdict */
  calibratedConfidence: 'high' | 'medium' | 'low' | 'none';
  /** Strength of independent evidence across modalities */
  evidenceStrength: 'cryptographic' | 'multi_signal' | 'probabilistic' | 'weak' | 'none';
  /** Dedicated provenance verification status */
  provenanceStatus: 'verified_ai' | 'verified_ai_edit' | 'verified_camera' | 'unverified_ai_markers' | 'invalid_or_untrusted' | 'absent';
  /** Final 7-state verdict */
  verdict: FinalVerdictState;
  /** Human-readable disagreements across independent layers */
  disagreements: string[];
  /** Independent per-domain evidence entries (never blindly averaged) */
  domains: FusionDomainSignal[];
  note: string;
}

export interface AiDetectionSignal {
  id: string;
  label: string;
  direction: 'ai' | 'human' | 'neutral';
  category:
    | 'provenance'
    | 'metadata'
    | 'generator_tag'
    | 'structure'
    | 'stylometry'
    | 'hardware'
    | 'text_mention'
    | 'raw_bytes'
    | 'watermark';
  strength: 'strong' | 'moderate' | 'weak';
  weight: number;
  detail: string;
  source: string;
  sensitive?: boolean;
  /** True when the matched generator name is weak/ambiguous and requires corroboration */
  requiresCorroboration?: boolean;
}

export interface ClassifierTileStat {
  label: string;
  x: number;
  y: number;
  width: number;
  height: number;
  rawProbability: number;
  calibratedProbability: number;
  band: 'likely_ai' | 'inconclusive' | 'no_ai_evidence';
}

export interface VideoFrameStat {
  frameIndex: number;
  timestampSec: number;
  rawProbability: number;
  calibratedProbability: number;
  band: 'likely_ai' | 'inconclusive' | 'no_ai_evidence';
  samplingMode: 'full-crop-384' | 'native-tiles-384' | 'resize-224' | null;
}

export interface WatermarkSummary {
  status: 'detected' | 'not_detected' | 'not_checked';
  decoder: string;
  payload?: string | null;
  note: string;
}

export interface EvalCalibrationInfo {
  datasetDate: string | null;
  totalBaseSamples: number;
  realCount: number;
  aiCount: number;
  fprOnReal: number | null;
  temperature: number | null;
  advisoryOnly: boolean;
}

export interface LayerAProvenance {
  status: 'ai_markers_found' | 'none_found';
  label: string;
  evidence: string[];
  informationalMentionsCount: number;
  note: string;
}

export interface LayerBCryptoProvenance {
  status: CryptoProvenanceStatus;
  label: string;
  validationState: 'Trusted' | 'Valid' | 'Invalid' | null;
  signatureValid: boolean;
  trustedIssuer: boolean;
  hashesMatch: boolean;
  claimGenerator: string | null;
  issuer: string | null;
  signingTime: string | null;
  isAiDeclared: boolean;
  isCameraDeclared: boolean;
  failureCodes: string[];
  trustListDate: string | null;
  onlineChecksEnabled?: boolean;
  note: string;
}

export interface LayerCContentAnalysis {
  kind: 'image_classifier' | 'video_frames' | 'audio_unsupported' | 'text_unsupported' | 'unavailable';
  status: 'ok' | 'inconclusive' | 'unsupported' | 'unavailable' | 'skipped' | 'error' | 'checksum_mismatch';
  label: string;
  modelName: string | null;
  modelVersion: string | null;
  modelSha256: string | null;
  modelLicense: string | null;
  samplingMode: 'full-crop-384' | 'native-tiles-384' | 'resize-224' | null;
  rawProbability: number | null;
  calibratedProbability: number | null;
  temperature: number | null;
  calibrationMethod: string | null;
  uncertainBand: [number, number] | null;
  band: 'likely_ai' | 'inconclusive' | 'no_ai_evidence' | null;
  advisoryOnly: boolean;
  advisoryReason: string | null;
  tiles?: ClassifierTileStat[];
  videoFrames?: VideoFrameStat[];
  videoStats?: {
    minProb: number | null;
    medianProb: number | null;
    maxProb: number | null;
    likelyAiFrames: number;
    inconclusiveFrames: number;
    noEvidenceFrames: number;
  };
  watermark: WatermarkSummary;
  evalSummary: EvalCalibrationInfo | null;
  limits: string[];
  note: string;
}

export interface AiDetectionLayers {
  finalVerdict: FinalVerdictState;
  finalVerdictLabel: string;
  confidence: 'high' | 'medium' | 'low' | 'none';
  hasConflict: boolean;
  conflictLabel: string | null;
  conflictDetails: string[];
  evidence: string[];
  limitsNote: string;
  provenance: LayerAProvenance;
  cryptoProvenance: LayerBCryptoProvenance;
  contentAnalysis: LayerCContentAnalysis;
  evidenceFusion?: EvidenceFusionSummary;
}

export interface AiDetectionReport {
  /** Authoritative verdict derived from layers.finalVerdict when layered analysis ran (falls back to metadata verdict in local-only mode) */
  verdict: FinalVerdictState | AiVerdict;
  /** Authoritative verdict label derived from layers.finalVerdictLabel when layered analysis ran */
  verdictLabel: string;
  confidence: 'high' | 'medium' | 'low' | 'none';
  /** Metadata-layer (Layer A) sub-result code preserved separately so it never contradicts the authoritative verdict */
  metadataVerdict?: AiVerdict;
  /** Metadata-layer (Layer A) sub-result label */
  metadataVerdictLabel?: string;
  /** Metadata-layer (Layer A) confidence */
  metadataConfidence?: 'high' | 'medium' | 'low' | 'none';
  /** Metadata evidence score 0..100 (null when no provenance data exists). NOT an AI probability. */
  score: number | null;
  scoreLabel: string;
  scoreTooltip: string;
  detectedTool: string | null;
  detectedFamily: string | null;
  aiSignalsCount: number;
  humanSignalsCount: number;
  weakSignalsCount?: number;
  c2paStatus?: 'none' | 'present_unverified' | 'verified';
  signals: AiDetectionSignal[];
  summary: string;
  methodologyNote: string;
  checkedItems: string[];
  notCheckedItems: string[];
  failureReasons: string[];
  analyzedScope: string;
  /** Three-layer honest verdict model (Layer A metadata, Layer B C2PA crypto, Layer C content classifier) */
  layers?: AiDetectionLayers;
}

export type PixelDetectorProvider = 'baseline' | 'http' | 'onnx';

export interface PixelAnalysisIndicators {
  elaMean: number | null;
  elaMax: number | null;
  elaBlockVariance: number | null;
  doubleJpegSuspected: boolean | null;
  quantTableCount: number | null;
  noiseResidualStd: number | null;
  noiseBlockVariance: number | null;
  dctPeriodicityScore?: number | null;
  blockinessRatio?: number | null;
  elaLocalizationRatio?: number | null;
  noiseLocalizationRatio?: number | null;
  /** High-frequency to low-frequency spectral energy ratio (2D DFT/gradient radial energy) */
  frequencyHighLowRatio?: number | null;
  /** Log-log radial spectral power slope (natural photos typically fall near -1.8 to -3.0) */
  radialSpectralSlope?: number | null;
  /** Periodic second-derivative autocorrelation score indicative of resampling/interpolation */
  resamplingPeriodicityScore?: number | null;
  /** Cross-channel chromatic noise correlation ratio (sensor vs synthetic smoothing indicator) */
  chromaNoiseConsistency?: number | null;
  /** Variance of local 8×8 block Shannon texture entropy */
  textureEntropyVariance?: number | null;
  samplingMode?: 'full-resolution' | 'sampled-tiles' | null;
  decodedWidth?: number | null;
  decodedHeight?: number | null;
}

export interface PixelAnalysisReport {
  /** Editing/compression anomaly indicator 0..100 (or external detector score). null when unavailable. NOT AI proof. */
  score: number | null;
  label: string;
  limits: string[];
  modelName: string;
  version: string;
  provider: PixelDetectorProvider;
  status: 'ok' | 'skipped' | 'fallback' | 'error';
  indicators: PixelAnalysisIndicators;
  note?: string;
}

/* ============================================================
   Multi-Modal AI Forensics Reports (Video, Audio, Document, Code)
   ============================================================ */

export interface VideoFrameForensicEntry {
  frameIndex: number;
  timestampSec: number;
  reason: 'scene_change' | 'uniform';
  aiProbability: number | null;
  rawProbability: number | null;
  band: 'likely_ai' | 'inconclusive' | 'no_ai_evidence' | null;
  meanLuma: number | null;
  lumaDiffFromPrev: number | null;
  noiseResidualStd: number | null;
  sharpnessScore: number | null;
  samplingMode: 'full-crop-384' | 'native-tiles-384' | 'resize-224' | null;
}

export interface VideoSuspiciousInterval {
  startSec: number;
  endSec: number;
  peakProbability: number;
  frameCount: number;
  reason: string;
}

export interface VideoForensicsReport {
  status: 'ok' | 'partial' | 'unavailable' | 'error';
  durationSeconds: number | null;
  framesAnalyzed: number;
  samplingStrategy: 'adaptive_scene_and_uniform' | 'uniform_fallback';
  sceneChangesDetected: number;
  sceneChangeTimestamps: number[];
  frames: VideoFrameForensicEntry[];
  temporalConsistency: {
    scoreVariance: number | null;
    maxAdjacentScoreJump: number | null;
    lumaFlickerStd: number | null;
    noiseStdAcrossFrames: number | null;
    sharpnessStdAcrossFrames?: number | null;
    meanFrameAbsDiff?: number | null;
    maxFrameAbsDiff?: number | null;
    highFreqTemporalDiffStd?: number | null;
    freezeFramePairs?: number;
    flickerSpikeCount?: number;
    assessment: 'consistent' | 'variable' | 'insufficient_frames';
    note: string;
  };
  avSync: {
    videoDurationSec: number | null;
    audioDurationSec: number | null;
    videoStartSec: number | null;
    audioStartSec: number | null;
    durationDriftSec: number | null;
    startTimeOffsetSec: number | null;
    hasAudioStream: boolean;
    status: 'aligned' | 'drift_detected' | 'no_audio' | 'unknown';
    note: string;
  };
  suspiciousIntervals: VideoSuspiciousInterval[];
  watermarkStatus: WatermarkSummary;
  encoderSummary: {
    encoder: string | null;
    videoCodec: string | null;
    audioCodec: string | null;
    frameRate: number | null;
    resolution: string | null;
  };
  modelAvailable: boolean;
  /** Always false until a dedicated spatio-temporal video deepfake model is bundled */
  isDedicatedVideoModel?: boolean;
  /** Configured maximum frames allowed for adaptive sampling */
  maxFrameBudget?: number;
  /** Separates whole-video AI-generation cues from localized edit/composite cues (advisory) */
  aiGeneratedVsEditedAssessment?: {
    assessment: 'insufficient_evidence' | 'consistent_ai_frame_cues' | 'localized_anomaly_or_edit_cues';
    rationale: string;
  };
  /** Minimum coverage, frame decorrelation, and per-scene disagreement summary */
  coverage?: {
    framesExtracted: number;
    minFramesRequired: number;
    minFramesMet: boolean;
    distinctScenes: number;
    minScenesRequired: number;
    minScenesMet: boolean;
    effectiveIndependentFrames: number;
    sceneDisagreementDetected: boolean;
    sceneSummaries: Array<{
      sceneIndex: number;
      startSec: number;
      endSec: number;
      frameCount: number;
      scoredCount: number;
      likelyAiCount: number;
      noEvidenceCount: number;
      inconclusiveCount: number;
      meanProbability: number | null;
    }>;
  };
  modelName: string | null;
  limits: string[];
  note: string;
}

export interface AudioSegmentForensic {
  segmentIndex: number;
  startSec: number;
  endSec: number;
  rmsDb: number;
  peakDb: number;
  clippingRatio: number;
  zeroCrossingRate: number;
  spectralCentroidHz: number;
  spectralRolloffHz: number;
  spectralFlatness: number;
  highFreqCutoffHz: number;
  noiseFloorDb: number;
  /** Energy ratio above 8 kHz relative to total (0..1) */
  bandRatioAbove8k: number;
  /** Energy ratio between 4 kHz and 8 kHz relative to total (0..1) */
  bandRatio4kTo8k: number;
}

export interface AudioForensicsReport {
  status: 'ok' | 'unavailable' | 'error';
  sampleRateAnalyzedHz: number;
  durationSeconds: number | null;
  segmentsAnalyzed: number;
  segments: AudioSegmentForensic[];
  acousticSummary: {
    profile: 'speech_like' | 'music_like' | 'mixed' | 'silence_or_low' | 'unknown';
    meanRmsDb: number | null;
    dynamicRangeDb: number | null;
    clippingRatio: number | null;
    meanSpectralCentroidHz: number | null;
    meanSpectralRolloffHz: number | null;
    meanSpectralFlatness: number | null;
    effectiveBandwidthHz: number | null;
    /** Segment-to-segment spectral centroid delta suggesting splice/edit transitions */
    maxSpliceDiscontinuity: number | null;
    noiseFloorConsistencyDb: number | null;
    compressionCue: string;
  };
  neuralClassification: {
    syntheticSpeechStatus: 'unsupported';
    voiceCloningStatus: 'unsupported';
    aiMusicStatus: 'unsupported';
    note: string;
  };
  watermarkStatus: WatermarkSummary;
  limits: string[];
  note: string;
}

export interface EmbeddedImageScanResult {
  entryName: string;
  sizeBytes: number;
  mimeType: string;
  c2paStatus: CryptoProvenanceStatus;
  c2paClaimGenerator: string | null;
  c2paIsAiDeclared: boolean;
  classifierStatus: 'ok' | 'unavailable' | 'skipped' | 'error';
  calibratedProbability: number | null;
  band: 'likely_ai' | 'inconclusive' | 'no_ai_evidence' | null;
  pixelAnomalyScore: number | null;
  watermarkStatus: WatermarkSummary['status'];
  note: string;
}

export interface DocumentForensicsExtended {
  docType: DocumentMetadata['docType'];
  embeddedImagesFound: number;
  embeddedImagesScanned: number;
  embeddedImages: EmbeddedImageScanResult[];
  /** Counts of PDF image XObject stream filters seen (helps surface non-JPEG embedded images) */
  pdfImageFilterCounts?: {
    dctDecode: number;
    flateDecode: number;
    jpxDecode: number;
    other: number;
  };
  /** Bounded structural text extraction stats (never used to claim AI authorship) */
  textExtractionSummary?: {
    extractedWordCount: number;
    extractedCharCount: number;
    source: 'ooxml_xml' | 'odf_xml' | 'not_extracted';
    note: string;
  };
  structure: {
    fontCount: number;
    fontsSample: string[];
    externalLinksCount: number;
    externalLinksSample: string[];
    revisionCount: number | null;
    commentAuthors: string[];
    hasTrackedChanges: boolean | null;
    hasMacros: boolean | null;
    xmlAnomalies: string[];
  };
  ocr: {
    available: boolean;
    engine: string | null;
    status: 'available_not_run' | 'unsupported';
    note: string;
  };
  textAiDetection: {
    status: 'unsupported';
    note: string;
  };
  limits: string[];
  note: string;
}

export interface CodeProvenanceFinding {
  id: string;
  kind: 'generated_marker' | 'ai_attribution' | 'git_trailer' | 'editor_config' | 'lockfile_artifact' | 'dependency_note';
  label: string;
  line: number | null;
  detail: string;
  evidence: string;
}

export interface CodeProvenanceReport {
  hasGeneratedMarkers: boolean;
  hasExplicitAiAttribution: boolean;
  findings: CodeProvenanceFinding[];
  styleNotice: string;
  limits: string[];
}

