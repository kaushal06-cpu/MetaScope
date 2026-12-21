import assert from 'node:assert/strict';
import test from 'node:test';
import type { InspectionResult } from '../types/metadata';
import {
  buildCsvExportPayload,
  buildExportFilename,
  buildHtmlExportPayload,
  buildJsonExportPayload,
} from './format';
import { MAX_FILE_SIZE_BYTES, formatBytesClient, validateClientFile } from './validation';

const sampleReport: InspectionResult = {
  id: 'rep-1',
  inspectedAt: '2026-05-10T10:00:00Z',
  processingMs: 42,
  category: 'image',
  file: {
    name: 'test<script>.jpg',
    sizeBytes: 2048,
    sizeFormatted: '2.00 KB',
    mimeType: 'image/jpeg',
    declaredMimeType: 'image/jpeg',
    declaredExtension: 'jpg',
    detectedExtension: 'jpg',
    signatureLabel: 'JPEG image',
    extensionMismatch: false,
    category: 'image',
    createdAt: null,
    modifiedAt: null,
    md5: 'm1',
    sha1: 's1',
    sha256: 's2',
  },
  image: null,
  video: null,
  audio: null,
  document: null,
  gps: {
    latitude: 48.8566,
    longitude: 2.3522,
    altitudeMeters: 35,
    latitudeRef: 'N',
    longitudeRef: 'E',
    formattedDms: '48° 51\' 23.76" N, 2° 21\' 7.92" E',
    formattedDecimal: '48.856600, 2.352200',
    googleMapsUrl: 'https://www.google.com/maps?q=48.856600%2C2.352200',
    openStreetMapUrl: 'https://www.openstreetmap.org/',
    timestamp: null,
    speed: null,
    direction: null,
  },
  privacy: { hasSensitiveData: true, riskLevel: 'high', findings: [] },
  insights: [],
  integrity: { level: 'caution', label: 'Caution', summary: 'GPS present' },
  conflicts: [],
  timeline: [],
  structure: {
    hexPreview: '',
    asciiPreview: '',
    bytesInspected: 0,
    entropy: 5.2,
    entropyLabel: 'Moderate',
    printableStrings: ['48.8566'],
    segments: [],
  },
  sections: [
    {
      id: 'file',
      title: 'File Info',
      subtitle: 'Basics',
      entries: [
        { key: 'formula', label: 'Untrusted', value: '=CMD("calc")', origin: 'stored' },
        { key: 'xss', label: 'Caption', value: '<img src=x onerror=alert(1)>', origin: 'stored' },
      ],
    },
    {
      id: 'gps',
      title: 'GPS',
      subtitle: 'Coords',
      entries: [{ key: 'gps.lat', label: 'Lat', value: '48.856600' }],
    },
  ],
  rawExifTool: { 'GPS:GPSLatitude': 48.8566, 'EXIF:ISO': 200 },
  rawExifToolInterpreted: null,
  tools: [],
  assets: {
    thumbnailDataUrl: null,
    embeddedThumbDataUrl: null,
    embeddedThumbDimensions: null,
    previewDataUrl: null,
    coverArtDataUrl: null,
    xmpPacketXml: '<x:xmpmeta>48.8566</x:xmpmeta>',
    makerNotePresent: false,
  },
  thumbnailDataUrl: null,
  serverDeletedFile: true,
};

test('validates accepted image, video, audio, doc, and generic fallback files', () => {
  assert.equal(
    validateClientFile({ name: 'vacation.jpg', size: 2_500_000, type: 'image/jpeg' }).valid,
    true
  );
  assert.equal(
    validateClientFile({ name: 'track.flac', size: 12_000_000, type: 'audio/flac' }).valid,
    true
  );
  assert.equal(
    validateClientFile({ name: 'report.pdf', size: 4_000_000, type: 'application/pdf' }).valid,
    true
  );
  assert.equal(
    validateClientFile({ name: 'archive.bin', size: 1024, type: 'application/octet-stream' }).valid,
    true
  );
});

test('rejects empty, oversized, and unsupported files when strict mode is enabled', () => {
  assert.equal(
    validateClientFile({ name: 'empty.jpg', size: 0, type: 'image/jpeg' }).valid,
    false
  );
  assert.equal(
    validateClientFile({ name: 'huge.mov', size: MAX_FILE_SIZE_BYTES + 1, type: 'video/quicktime' })
      .valid,
    false
  );
  assert.equal(
    validateClientFile(
      { name: 'unknown.xyz', size: 1024, type: 'application/octet-stream' },
      { allowGeneric: false }
    ).valid,
    false
  );
});

test('neutralizes CSV formulas, escapes HTML, and redacts JSON exports', () => {
  const csv = buildCsvExportPayload(sampleReport, true, 'interpreted');
  assert.equal(csv.includes('"\'=CMD(""calc"")"'), true);
  assert.equal(csv.includes('48.8566'), false);

  const html = buildHtmlExportPayload(sampleReport, true, 'interpreted');
  assert.equal(html.includes('<script>'), false);
  assert.equal(html.includes('<img src=x'), false);
  assert.equal(html.includes('&lt;img src=x'), true);
  assert.equal(html.includes('48.8566'), false);

  const json = buildJsonExportPayload(sampleReport, true);
  assert.equal(json.includes('48.8566'), false);
  assert.equal(json.includes('"EXIF:ISO": 200'), true);
});

test('formats bytes and export filenames cleanly', () => {
  assert.equal(formatBytesClient(0), '0 B');
  assert.equal(formatBytesClient(1536), '1.50 KB');
  assert.equal(buildExportFilename('My Photo (Final).JPG', 'pdf', true), 'metascope-my-photo-final-redacted.pdf');
  assert.equal(buildExportFilename('report.pdf', 'csv', false), 'metascope-report.csv');
});

test('embeds inline MetaScope SVG logo in HTML export and redacts code/document leaks in JSON and HTML exports', () => {
  const report: InspectionResult = {
    ...sampleReport,
    category: 'code',
    document: {
      docType: 'docx',
      title: 'Plan',
      author: 'Dana',
      subject: null,
      keywords: null,
      creator: 'Word',
      producer: 'Word',
      lastModifiedBy: null,
      company: 'PrivateCo',
      template: '\\\\fileserver\\HiddenTemplate.dotx',
      revision: '1',
      totalEditTimeMinutes: 5,
      creationDate: null,
      modificationDate: null,
      pageCount: 1,
      wordCount: 50,
      slideCount: null,
      sheetCount: null,
      pdfVersion: null,
      encrypted: false,
      hasJavaScript: false,
      hasAttachments: false,
      attachmentNames: [],
      embeddedFonts: [],
      objectCount: null,
      hasTrackedChanges: false,
      hasComments: false,
      commentCount: 0,
      hasMacros: false,
      properties: {},
    },
    codeReport: {
      language: 'Python',
      detectionMethod: 'extension',
      encoding: 'UTF-8',
      hasBom: false,
      lineEnding: 'LF',
      totalLines: 12,
      codeLines: 10,
      commentLines: 1,
      blankLines: 1,
      commentRatio: 0.08,
      avgLineLength: 24,
      maxLineLength: 48,
      imports: ['requests'],
      functionsSample: ['run'],
      classesSample: [],
      todosCount: 0,
      authorsDetected: ['Dana'],
      emailsDetected: ['dana@private.example'],
      copyrightHeaders: ['Copyright PrivateCo'],
      urlsDetected: ['https://secret.private.example/hook'],
      ipsDetected: ['192.168.42.7'],
      domainsDetected: ['secret.private.example'],
      suspiciousCalls: [
        { category: 'exec', pattern: 'os.system', line: 9, snippet: 'os.system("curl https://secretTokenArg")' },
      ],
      secretFindings: [],
      highEntropyStrings: [],
      hasShebang: false,
      shebangLine: null,
      isMinified: false,
      isObfuscated: false,
      obfuscationSignals: [],
      entropy: 4.3,
      staticOnlyNotice: 'Static analysis only — code was never executed.',
    } as unknown as InspectionResult['codeReport'],
  };

  const json = buildJsonExportPayload(report, true);
  assert.equal(json.includes('HiddenTemplate.dotx'), false);
  assert.equal(json.includes('secret.private.example'), false);
  assert.equal(json.includes('192.168.42.7'), false);
  assert.equal(json.includes('secretTokenArg'), false);

  const html = buildHtmlExportPayload(report, true, 'interpreted');
  assert.equal(html.includes('<svg'), true);
  assert.equal(html.includes('HiddenTemplate.dotx'), false);
  assert.equal(html.includes('secret.private.example'), false);
  assert.equal(html.includes('192.168.42.7'), false);
  assert.equal(html.includes('secretTokenArg'), false);
});
