import assert from 'node:assert/strict';
import test from 'node:test';
import zlib from 'node:zlib';
import type {
  GpsMetadata,
  ImageMetadata,
  InspectionResult,
  MetadataSectionGroup,
} from '../../src/types/metadata';
import { generatePdfReport } from './pdfReport';
import {
  REDACTED_LABEL,
  analyzePrivacyRisks,
  redactReportFully,
  redactSectionsForPrivacy,
} from './privacy';

const sampleGps: GpsMetadata = {
  latitude: 37.7749,
  longitude: -122.4194,
  altitudeMeters: 16.5,
  latitudeRef: 'N',
  longitudeRef: 'W',
  formattedDms: '37° 46\' 29.64" N, 122° 25\' 9.84" W',
  formattedDecimal: '37.774900, -122.419400',
  googleMapsUrl: 'https://www.google.com/maps?q=37.774900%2C-122.419400',
  openStreetMapUrl: 'https://www.openstreetmap.org/?mlat=37.774900&mlon=-122.419400',
  timestamp: '2026:05:10',
  speed: null,
  direction: null,
};

const sampleImage: ImageMetadata = {
  width: 4000,
  height: 3000,
  megapixels: '12.00 MP',
  aspectRatio: '4:3',
  colorSpace: 'sRGB',
  bitDepth: '8-bit per channel',
  dpiX: 72,
  dpiY: 72,
  orientation: 'Normal',
  hasAlpha: false,
  frameCount: null,
  exif: {
    make: 'Apple',
    model: 'iPhone 16 Pro',
    lensModel: '24mm f/1.78',
    bodySerialNumber: 'SN-SECRET-98765',
    software: 'iOS 19.2',
    artist: 'Jane Doe',
    raw: {
      'IFD0:Make': 'Apple',
      'GPS:GPSLatitude': '37.7749',
      'EXIF:ISO': '100',
    },
  },
  iptc: { 'By-line': 'Jane Doe' },
  xmp: { Creator: 'Jane Doe' },
  iccProfile: null,
};

test('flags GPS, device, serial, author, and software privacy risks', () => {
  const summary = analyzePrivacyRisks(sampleGps, sampleImage, null);
  assert.equal(summary.hasSensitiveData, true);
  assert.equal(summary.riskLevel, 'high');
  assert.equal(summary.findings.some((f) => f.category === 'gps'), true);
  assert.equal(summary.findings.some((f) => f.category === 'device'), true);
  assert.equal(summary.findings.some((f) => f.category === 'serial'), true);
  assert.equal(summary.findings.some((f) => f.category === 'author'), true);
  assert.equal(summary.findings.some((f) => f.category === 'software'), true);
});

test('reports no risk when media has no sensitive fields', () => {
  const summary = analyzePrivacyRisks(null, { ...sampleImage, exif: null, iptc: null, xmp: null }, null);
  assert.equal(summary.hasSensitiveData, false);
  assert.equal(summary.riskLevel, 'none');
  assert.equal(summary.findings.length, 0);
});

test('redacts GPS and sensitive entries while preserving safe metadata', () => {
  const sections: MetadataSectionGroup[] = [
    {
      id: 'image',
      title: 'Image Properties',
      subtitle: '',
      entries: [
        { key: 'image.dimensions', label: 'Dimensions', value: '4000 × 3000 px' },
        {
          key: 'exif.make',
          label: 'Camera make',
          value: 'Apple',
          rawValue: 'Apple',
          interpretedValue: 'Apple',
          sensitive: true,
          sensitiveReason: 'device',
        },
      ],
    },
    {
      id: 'gps',
      title: 'GPS Location',
      subtitle: '',
      entries: [{ key: 'gps.latitude', label: 'Latitude', value: '37.774900° N' }],
    },
  ];

  const redacted = redactSectionsForPrivacy(sections, true);
  assert.equal(redacted[0].entries[0].value, '4000 × 3000 px');
  assert.equal(redacted[0].entries[1].value, REDACTED_LABEL);
  assert.equal(redacted[0].entries[1].rawValue, REDACTED_LABEL);
  assert.equal(redacted[1].entries[0].value, REDACTED_LABEL);
});

test('redactReportFully scrubs GPS, rawExifTool, exif.raw, XMP, IPTC, video tags, and strings', () => {
  const report: InspectionResult = {
    id: 'test-report-1',
    inspectedAt: '2026-05-10T12:00:00Z',
    processingMs: 120,
    category: 'image',
    file: {
      name: 'secret.jpg',
      sizeBytes: 12345,
      sizeFormatted: '12.06 KB',
      mimeType: 'image/jpeg',
      declaredMimeType: 'image/jpeg',
      declaredExtension: 'jpg',
      detectedExtension: 'jpg',
      signatureLabel: 'JPEG image',
      extensionMismatch: false,
      category: 'image',
      createdAt: null,
      modifiedAt: null,
      md5: 'abc',
      sha1: 'def',
      sha256: 'ghi',
    },
    image: sampleImage,
    video: {
      containerFormat: 'mov',
      containerLongName: 'QuickTime',
      durationSeconds: 3,
      durationFormatted: '00:03',
      width: 1920,
      height: 1080,
      resolution: '1920x1080',
      aspectRatio: '16:9',
      frameRate: 30,
      frameRateFormatted: '30 fps',
      videoCodec: 'h264',
      videoCodecLong: 'H.264',
      videoProfile: 'High',
      pixelFormat: 'yuv420p',
      colorSpace: null,
      bitrateBps: null,
      bitrateFormatted: null,
      videoBitrateFormatted: null,
      audioCodec: null,
      audioCodecLong: null,
      audioChannels: null,
      audioChannelLayout: null,
      audioSampleRateHz: null,
      audioSampleRateFormatted: null,
      audioBitrateFormatted: null,
      streamCount: 1,
      creationDate: null,
      rotation: 0,
      encoder: 'SecretEncoder',
      deviceMake: 'Apple',
      deviceModel: 'iPhone 16 Pro',
      locationRaw: '+37.7749-122.4194/',
      tags: { 'com.apple.quicktime.location.ISO6709': '+37.7749-122.4194/' },
    },
    audio: null,
    document: null,
    gps: sampleGps,
    privacy: analyzePrivacyRisks(sampleGps, sampleImage, null),
    insights: [
      {
        id: 'gps-note',
        severity: 'high',
        category: 'gps',
        title: 'GPS embedded',
        explanation: 'Found coordinates 37.7749, -122.4194 from SN-SECRET-98765',
        evidenceFields: ['GPSLatitude'],
      },
    ],
    integrity: { level: 'caution', label: 'Caution', summary: 'Sensitive fields found.' },
    conflicts: [],
    timeline: [
      { label: 'GPS Date', rawValue: '2026:05:10', source: 'ExifTool', kind: 'gps' },
      { label: 'Capture', rawValue: '2026:05:10 12:00:00', source: 'ExifTool', kind: 'capture' },
    ],
    structure: {
      hexPreview: '0000  FF D8 FF E0',
      asciiPreview: '....',
      bytesInspected: 4,
      entropy: 6.1,
      entropyLabel: 'Moderate',
      printableStrings: ['Jane Doe', '37.7749,-122.4194', 'SN-SECRET-98765'],
      segments: [],
    },
    sections: [
      {
        id: 'gps',
        title: 'GPS',
        subtitle: '',
        entries: [{ key: 'gps.decimal', label: 'Coordinates', value: '37.774900, -122.419400' }],
      },
    ],
    rawExifTool: {
      'GPS:GPSLatitude': 37.7749,
      'IFD0:Make': 'Apple',
      'EXIF:BodySerialNumber': 'SN-SECRET-98765',
      'EXIF:ISO': 100,
    },
    rawExifToolInterpreted: {
      'GPS:GPSLatitude': '37 deg 46 min 29.64 sec N',
      'EXIF:ISO': 100,
    },
    tools: [],
    assets: {
      thumbnailDataUrl: null,
      embeddedThumbDataUrl: 'data:image/jpeg;base64,secret',
      embeddedThumbDimensions: '160x120',
      previewDataUrl: null,
      coverArtDataUrl: null,
      xmpPacketXml: '<x:xmpmeta>Jane Doe 37.7749</x:xmpmeta>',
      makerNotePresent: true,
    },
    thumbnailDataUrl: null,
    serverDeletedFile: true,
  };

  const redacted = redactReportFully(report, true);
  const serialized = JSON.stringify(redacted);

  assert.equal(redacted.gps, null);
  assert.equal(redacted.image?.iptc, null);
  assert.equal(redacted.image?.xmp, null);
  assert.equal(redacted.assets.xmpPacketXml, '[XMP packet omitted for privacy]');
  assert.equal(redacted.assets.embeddedThumbDataUrl, null);
  assert.equal(redacted.structure.printableStrings.length, 0);
  assert.equal(redacted.timeline.some((e) => e.kind === 'gps'), false);

  // Confirm ZERO secret leakage anywhere in the serialized redacted report
  assert.equal(serialized.includes('37.7749'), false, 'Latitude leaked in redacted report');
  assert.equal(serialized.includes('-122.4194'), false, 'Longitude leaked in redacted report');
  assert.equal(serialized.includes('SN-SECRET-98765'), false, 'Serial leaked in redacted report');
  assert.equal(serialized.includes('Jane Doe'), false, 'Author leaked in redacted report');
  assert.equal(serialized.includes('Apple'), false, 'Device make leaked in redacted report');
  assert.equal(serialized.includes('SecretEncoder'), false, 'Encoder leaked in redacted report');
  // Safe field stays intact
  assert.equal(redacted.rawExifTool?.['EXIF:ISO'], 100);
});

test('redactReportFully scrubs document template, office links, document insights, and code network/snippet leaks', () => {
  const report: InspectionResult = {
    id: 'test-report-2',
    inspectedAt: '2026-05-10T12:00:00Z',
    processingMs: 45,
    category: 'code',
    file: {
      name: 'app.ts',
      sizeBytes: 512,
      sizeFormatted: '512 B',
      mimeType: 'text/plain',
      declaredMimeType: 'text/plain',
      declaredExtension: 'ts',
      detectedExtension: 'ts',
      signatureLabel: 'Source code',
      extensionMismatch: false,
      category: 'code',
      createdAt: null,
      modifiedAt: null,
      md5: 'm',
      sha1: 's1',
      sha256: 's2',
    },
    image: null,
    video: null,
    audio: null,
    document: {
      docType: 'docx',
      title: 'Budget',
      author: 'Alice',
      subject: null,
      keywords: null,
      creator: 'Word',
      producer: 'Word',
      lastModifiedBy: 'Bob',
      company: 'Acme Corp',
      template: '\\\\intranet\\templates\\SecretCorp.dotx',
      revision: '3',
      totalEditTimeMinutes: 12,
      creationDate: null,
      modificationDate: null,
      pageCount: 2,
      wordCount: 100,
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
    gps: null,
    privacy: { hasSensitiveData: true, riskLevel: 'medium', findings: [] },
    insights: [
      {
        id: 'doc-insight',
        severity: 'medium',
        category: 'document',
        title: 'Internal template path',
        explanation: 'References \\\\intranet\\templates\\SecretCorp.dotx authored by Alice',
        evidenceFields: ['Template'],
      },
    ],
    integrity: { level: 'caution', label: 'Caution', summary: 'Sensitive fields found.' },
    conflicts: [],
    timeline: [],
    structure: {
      hexPreview: '0000',
      asciiPreview: '',
      bytesInspected: 2,
      entropy: 4.1,
      entropyLabel: 'Moderate',
      printableStrings: [],
      segments: [],
    },
    sections: [],
    rawExifTool: null,
    rawExifToolInterpreted: null,
    tools: [],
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
    forensics: {
      schemaVersion: '1',
      fileTypeLabel: 'DOCX',
      overallAssessment: { score: 85, grade: 'B', riskLevel: 'low', conclusion: 'Minor metadata.', factors: [] },
      editHistoryScore: { score: 10, level: 'low', indicators: [] },
      stringsSummary: { totalFound: 1, asciiCount: 1, utf16Count: 0, sample: ['leaked-string'] },
      missingMetadataChecklist: [],
      office: {
        format: 'docx',
        author: 'Alice',
        lastModifiedBy: 'Bob',
        company: 'Acme Corp',
        template: '\\\\intranet\\templates\\SecretCorp.dotx',
        revisionCount: 3,
        totalEditMinutes: 12,
        externalLinks: ['https://internal.acme.example/feed'],
        hasMacros: false,
        hasComments: false,
        hasTrackChanges: false,
        embeddedObjects: 0,
      },
    } as unknown as InspectionResult['forensics'],
    codeReport: {
      language: 'TypeScript',
      detectionMethod: 'extension',
      encoding: 'UTF-8',
      hasBom: false,
      lineEnding: 'LF',
      totalLines: 10,
      codeLines: 8,
      commentLines: 1,
      blankLines: 1,
      commentRatio: 0.1,
      avgLineLength: 20,
      maxLineLength: 40,
      imports: [],
      functionsSample: [],
      classesSample: [],
      todosCount: 0,
      authorsDetected: ['Alice'],
      emailsDetected: ['alice@acme.example'],
      copyrightHeaders: ['Copyright Acme Corp'],
      urlsDetected: ['https://api.internal.acme.example/v1'],
      ipsDetected: ['10.24.8.99'],
      domainsDetected: ['api.internal.acme.example'],
      suspiciousCalls: [
        { category: 'exec', pattern: 'eval', line: 5, snippet: 'eval(secretTokenPayload)' },
      ],
      secretFindings: [],
      highEntropyStrings: [],
      hasShebang: false,
      shebangLine: null,
      isMinified: false,
      isObfuscated: false,
      obfuscationSignals: [],
      entropy: 4.2,
      staticOnlyNotice: 'Static analysis only — code was never executed.',
    } as unknown as InspectionResult['codeReport'],
  };

  const redacted = redactReportFully(report, true);
  const serialized = JSON.stringify(redacted);

  assert.equal(redacted.document?.template, REDACTED_LABEL);
  assert.equal(redacted.forensics?.office?.template, REDACTED_LABEL);
  assert.deepEqual(redacted.forensics?.office?.externalLinks, [REDACTED_LABEL]);
  assert.deepEqual(redacted.codeReport?.urlsDetected, [REDACTED_LABEL]);
  assert.deepEqual(redacted.codeReport?.ipsDetected, [REDACTED_LABEL]);
  assert.deepEqual(redacted.codeReport?.domainsDetected, [REDACTED_LABEL]);
  assert.equal(redacted.codeReport?.suspiciousCalls[0].snippet, REDACTED_LABEL);

  assert.equal(serialized.includes('SecretCorp.dotx'), false, 'document/office template leaked');
  assert.equal(serialized.includes('internal.acme.example'), false, 'external link / URL / domain leaked');
  assert.equal(serialized.includes('10.24.8.99'), false, 'IP address leaked');
  assert.equal(serialized.includes('secretTokenPayload'), false, 'suspicious snippet leaked');
  assert.equal(serialized.includes('Alice'), false, 'document insight author leaked');
});

function extractPdfText(pdfBuffer: Buffer): string {
  const parts: string[] = [pdfBuffer.toString('latin1')];
  const streamMarker = Buffer.from('stream');
  const endMarker = Buffer.from('endstream');
  let pos = 0;

  while (pos < pdfBuffer.length) {
    const start = pdfBuffer.indexOf(streamMarker, pos);
    if (start === -1) break;
    let dataStart = start + streamMarker.length;
    if (pdfBuffer[dataStart] === 0x0d && pdfBuffer[dataStart + 1] === 0x0a) dataStart += 2;
    else if (pdfBuffer[dataStart] === 0x0a) dataStart += 1;
    const end = pdfBuffer.indexOf(endMarker, dataStart);
    if (end === -1) break;
    const rawStream = pdfBuffer.subarray(dataStart, end);
    try {
      const inflated = zlib.inflateSync(rawStream);
      parts.push(inflated.toString('latin1'));
    } catch {
      parts.push(rawStream.toString('latin1'));
    }
    // Also decode PDF hex strings (<...>) if present in inflated text streams
    pos = end + endMarker.length;
  }

  const combined = parts.join('\n');
  // Reassemble kerned PDFKit TJ arrays like [<5345...> 120 <41> 0] TJ and decode hex tokens
  const tjDecoded = combined.replace(/\[([^\]]*)\]\s*TJ/g, (_, body: string) => {
    const hexChunks = [...body.matchAll(/<([0-9A-Fa-f]+)>/g)].map((m) => m[1]);
    if (hexChunks.length > 0) {
      return hexChunks.map((h) => Buffer.from(h, 'hex').toString('latin1')).join('');
    }
    const litChunks = [...body.matchAll(/\(([^)]*)\)/g)].map((m) => m[1]);
    return litChunks.join('');
  });
  const hexDecoded = combined.replace(/<([0-9A-Fa-f]{4,})>/g, (_, hex: string) => {
    try {
      return Buffer.from(hex, 'hex').toString('latin1');
    } catch {
      return '';
    }
  });
  return `${combined}\n${tjDecoded}\n${hexDecoded}`;
}

test('generatePdfReport strips all sentinel device, lens, serial, MakerNote, and GPS values when hideSensitive=true', async () => {
  const sentinels = {
    make: 'SENTINEL_MAKE_ZETA',
    model: 'SENTINEL_MODEL_OMEGA99',
    bodySerial: 'SENTINEL_BODY_SN_778899',
    lensMake: 'SENTINEL_LENS_MAKE_OPTIX',
    lensModel: 'SENTINEL_LENS_MODEL_85MM',
    lensSerial: 'SENTINEL_LENS_SN_334455',
    makerNote: 'SENTINEL_MAKERNOTE_BLOB_42',
    lat: '48.858370',
    lon: '2.294481',
  };

  const sentinelGps: GpsMetadata = {
    latitude: 48.85837,
    longitude: 2.294481,
    altitudeMeters: 35,
    latitudeRef: 'N',
    longitudeRef: 'E',
    formattedDms: '48° 51\' 30.13" N, 2° 17\' 40.13" E',
    formattedDecimal: `${sentinels.lat}, ${sentinels.lon}`,
    googleMapsUrl: `https://www.google.com/maps?q=${sentinels.lat},${sentinels.lon}`,
    openStreetMapUrl: `https://www.openstreetmap.org/?mlat=${sentinels.lat}&mlon=${sentinels.lon}`,
    timestamp: '2026:05:10',
    speed: null,
    direction: null,
  };

  const report: InspectionResult = {
    id: 'pdf-redaction-test',
    inspectedAt: '2026-05-10T12:00:00Z',
    processingMs: 55,
    category: 'image',
    file: {
      name: 'sentinel_camera.jpg',
      sizeBytes: 24576,
      sizeFormatted: '24.00 KB',
      mimeType: 'image/jpeg',
      declaredMimeType: 'image/jpeg',
      declaredExtension: 'jpg',
      detectedExtension: 'jpg',
      signatureLabel: 'JPEG image',
      extensionMismatch: false,
      category: 'image',
      createdAt: null,
      modifiedAt: null,
      md5: 'a'.repeat(32),
      sha1: 'b'.repeat(40),
      sha256: 'c'.repeat(64),
    },
    image: {
      ...sampleImage,
      exif: {
        make: sentinels.make,
        model: sentinels.model,
        lensMake: sentinels.lensMake,
        lensModel: sentinels.lensModel,
        bodySerialNumber: sentinels.bodySerial,
        lensSerialNumber: sentinels.lensSerial,
        software: 'SENTINEL_FW_v9',
        artist: 'SENTINEL_PHOTOGRAPHER',
        raw: {
          'IFD0:Make': sentinels.make,
          'IFD0:Model': sentinels.model,
          'EXIF:BodySerialNumber': sentinels.bodySerial,
          'EXIF:LensMake': sentinels.lensMake,
          'EXIF:LensModel': sentinels.lensModel,
          'EXIF:LensSerialNumber': sentinels.lensSerial,
          'MakerNotes:InternalTag': sentinels.makerNote,
          'GPS:GPSLatitude': sentinels.lat,
          'EXIF:ISO': '200',
        },
      },
      iptc: null,
      xmp: null,
    },
    video: null,
    audio: null,
    document: null,
    gps: sentinelGps,
    privacy: analyzePrivacyRisks(sentinelGps, sampleImage, null),
    insights: [
      {
        id: 'dev-ins',
        severity: 'medium',
        category: 'device',
        title: `Captured on ${sentinels.model}`,
        explanation: `Lens ${sentinels.lensModel} with serial ${sentinels.lensSerial}`,
        evidenceFields: [sentinels.lensSerial, sentinels.bodySerial],
      },
    ],
    integrity: { level: 'caution', label: 'Caution', summary: 'Sensitive fields present.' },
    conflicts: [
      {
        id: 'c1',
        field: 'LensModel',
        label: 'Lens mismatch',
        values: [{ source: 'ExifTool', value: sentinels.lensModel }],
        note: `Discrepancy involving ${sentinels.lensModel}`,
      },
    ],
    timeline: [],
    structure: {
      hexPreview: '0000 FF D8',
      asciiPreview: sentinels.make,
      bytesInspected: 2,
      entropy: 5.5,
      entropyLabel: 'Moderate',
      printableStrings: [sentinels.make, sentinels.lensSerial, sentinels.makerNote],
      segments: [],
    },
    sections: [
      {
        id: 'exif',
        title: 'Camera & EXIF',
        subtitle: 'Embedded camera settings',
        entries: [
          { key: 'exif.make', label: 'Camera Make', value: sentinels.make, group: 'IFD0' },
          { key: 'exif.model', label: 'Camera Model', value: sentinels.model, group: 'IFD0' },
          { key: 'exif.lensMake', label: 'Lens Make', value: sentinels.lensMake, group: 'EXIF' },
          { key: 'exif.lensModel', label: 'Lens Model', value: sentinels.lensModel, group: 'EXIF' },
          { key: 'exif.bodySerialNumber', label: 'Body Serial', value: sentinels.bodySerial, group: 'EXIF' },
          { key: 'exif.lensSerialNumber', label: 'Lens Serial', value: sentinels.lensSerial, group: 'EXIF' },
          { key: 'exif.makerNote', label: 'MakerNote', value: sentinels.makerNote, group: 'MakerNotes' },
        ],
      },
      {
        id: 'gps',
        title: 'GPS Location',
        subtitle: 'Coordinates',
        entries: [
          { key: 'gps.decimal', label: 'Coordinates', value: `${sentinels.lat}, ${sentinels.lon}`, group: 'GPS' },
        ],
      },
    ],
    rawExifTool: {
      'IFD0:Make': sentinels.make,
      'EXIF:LensModel': sentinels.lensModel,
      'EXIF:LensSerialNumber': sentinels.lensSerial,
      'EXIF:BodySerialNumber': sentinels.bodySerial,
      'MakerNotes:Secret': sentinels.makerNote,
      'GPS:GPSLatitude': sentinels.lat,
      'EXIF:ISO': 200,
    },
    rawExifToolInterpreted: {
      'IFD0:Make': sentinels.make,
      'EXIF:LensModel': sentinels.lensModel,
    },
    tools: [{ name: 'ExifTool', version: '13.69', role: 'Tag extraction' }],
    assets: {
      thumbnailDataUrl: null,
      embeddedThumbDataUrl: null,
      embeddedThumbDimensions: null,
      previewDataUrl: null,
      coverArtDataUrl: null,
      xmpPacketXml: `<rdf>${sentinels.make} ${sentinels.lensSerial}</rdf>`,
      makerNotePresent: true,
    },
    thumbnailDataUrl: null,
    serverDeletedFile: true,
  };

  // Sanity check: unredacted PDF DOES contain sentinel values
  const unredactedPdf = await generatePdfReport({
    report,
    hideSensitive: false,
    includeThumbnail: false,
    includeMap: false,
  });
  const unredactedText = extractPdfText(unredactedPdf);
  assert.ok(unredactedText.includes(sentinels.make), 'Expected unredacted PDF to contain make sentinel');
  assert.ok(unredactedText.includes(sentinels.lensModel), 'Expected unredacted PDF to contain lensModel sentinel');

  // Redacted PDF MUST NOT contain ANY sentinel value
  const redactedPdf = await generatePdfReport({
    report,
    hideSensitive: true,
    includeThumbnail: false,
    includeMap: false,
  });
  const redactedText = extractPdfText(redactedPdf);

  for (const [label, value] of Object.entries(sentinels)) {
    assert.equal(
      redactedText.includes(value),
      false,
      `Sentinel "${label}" (${value}) leaked into redacted PDF!`
    );
  }
});
