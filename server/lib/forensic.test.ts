import type { IZipEntry } from 'adm-zip';
import assert from 'node:assert/strict';
import test from 'node:test';
import type { InspectionResult } from '../../src/types/metadata';
import { detectMetadataConflicts } from './conflicts';
import { verifyZipSafety } from './documentMetadata';
import { generateSmartInsights } from './insights';
import { generatePdfReport } from './pdfReport';
import { buildHexDump, computeShannonEntropy, extractPrintableStrings } from './structureAndEntropy';

test('verifyZipSafety blocks zip bombs by ratio and entry count', () => {
  const normalEntry = {
    entryName: 'word/document.xml',
    header: { size: 50_000, compressedSize: 10_000 },
  } as IZipEntry;
  assert.equal(verifyZipSafety([normalEntry]).safe, true);

  const bombEntry = {
    entryName: 'word/huge.xml',
    header: { size: 50_000_000, compressedSize: 1000 },
  } as IZipEntry;
  assert.equal(verifyZipSafety([bombEntry]).safe, false);

  const tooMany = Array.from({ length: 2600 }, (_, i) => ({
    entryName: `f${i}.xml`,
    header: { size: 100, compressedSize: 50 },
  })) as IZipEntry[];
  assert.equal(verifyZipSafety(tooMany).safe, false);
});

test('computes entropy, hex dump, and printable strings accurately', () => {
  assert.equal(computeShannonEntropy(Buffer.alloc(0)), 0);
  assert.equal(computeShannonEntropy(Buffer.alloc(100, 0x41)), 0);
  const varied = Buffer.from(Array.from({ length: 256 }, (_, i) => i));
  assert.equal(computeShannonEntropy(varied), 8);

  const dump = buildHexDump(Buffer.from('Hello\x00World'));
  assert.equal(dump.hexPreview.includes('48 65 6C 6C 6F'), true);
  assert.equal(dump.asciiPreview.includes('Hello.World'), true);

  const strings = extractPrintableStrings(Buffer.from('\x00\x01MetaScope\x00\x02hi\x00Forensic'));
  assert.deepEqual(strings, ['MetaScope', 'Forensic']);
});

test('detects cross-tool conflicts across dimensions, make, and duration', () => {
  const conflicts = detectMetadataConflicts({
    exiftoolRaw: {
      'File:ImageWidth': 4000,
      'File:ImageHeight': 3000,
      'IFD0:Make': 'Canon',
      'QuickTime:Duration': 12.5,
    },
    image: {
      width: 2000,
      height: 1500,
      megapixels: '3.00 MP',
      aspectRatio: '4:3',
      colorSpace: 'sRGB',
      bitDepth: null,
      dpiX: null,
      dpiY: null,
      orientation: null,
      hasAlpha: null,
      frameCount: null,
      exif: { make: 'Nikon' },
      iptc: null,
      xmp: null,
      iccProfile: null,
    },
    video: {
      containerFormat: 'mp4',
      containerLongName: 'MP4',
      durationSeconds: 10,
      durationFormatted: '00:10',
      width: null,
      height: null,
      resolution: null,
      aspectRatio: null,
      frameRate: null,
      frameRateFormatted: null,
      videoCodec: null,
      videoCodecLong: null,
      videoProfile: null,
      pixelFormat: null,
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
      encoder: null,
      deviceMake: null,
      deviceModel: null,
      locationRaw: null,
      tags: null,
    },
    audio: null,
  });

  assert.equal(conflicts.some((c) => c.id === 'image-dimensions'), true);
  assert.equal(conflicts.some((c) => c.id === 'camera-make'), true);
  assert.equal(conflicts.some((c) => c.id === 'video-duration'), true);
});

test('smart insights use careful non-absolute wording and flag PDF JS / edit software', () => {
  const result = generateSmartInsights({
    file: {
      name: 'doc.pdf',
      sizeBytes: 1000,
      sizeFormatted: '1000 B',
      mimeType: 'application/pdf',
      declaredMimeType: 'application/pdf',
      declaredExtension: 'pdf',
      detectedExtension: 'pdf',
      signatureLabel: 'PDF',
      extensionMismatch: false,
      category: 'document',
      createdAt: null,
      modifiedAt: null,
      md5: 'a',
      sha1: 'b',
      sha256: 'c',
    },
    image: null,
    video: null,
    audio: null,
    document: {
      docType: 'pdf',
      title: null,
      author: null,
      subject: null,
      keywords: null,
      creator: 'Adobe Acrobat Pro',
      producer: null,
      lastModifiedBy: null,
      company: null,
      template: null,
      revision: null,
      totalEditTimeMinutes: null,
      creationDate: '2026-06-10T00:00:00Z',
      modificationDate: '2026-06-01T00:00:00Z',
      pageCount: 1,
      wordCount: null,
      slideCount: null,
      sheetCount: null,
      pdfVersion: '1.7',
      encrypted: false,
      hasJavaScript: true,
      hasAttachments: false,
      attachmentNames: [],
      embeddedFonts: [],
      objectCount: 5,
      hasTrackedChanges: null,
      hasComments: null,
      commentCount: null,
      hasMacros: null,
      properties: null,
    },
    gps: null,
    conflicts: [],
    embeddedThumbDimensions: null,
  });

  assert.equal(result.insights.some((i) => i.title.toLowerCase().includes('javascript')), true);
  assert.equal(result.integrity.level, 'alert');
  for (const ins of result.insights) {
    assert.equal(/\bproves\b/i.test(ins.explanation), false);
  }
});

test('generatePdfReport produces valid PDF and omits sensitive strings when redacted', async () => {
  const report: InspectionResult = {
    id: 'pdf-redact-test',
    inspectedAt: '2026-05-10T10:00:00Z',
    processingMs: 12,
    category: 'image',
    file: {
      name: 'field.jpg',
      sizeBytes: 4096,
      sizeFormatted: '4.00 KB',
      mimeType: 'image/jpeg',
      declaredMimeType: 'image/jpeg',
      declaredExtension: 'jpg',
      detectedExtension: 'jpg',
      signatureLabel: 'JPEG image',
      extensionMismatch: false,
      category: 'image',
      createdAt: null,
      modifiedAt: null,
      md5: '111',
      sha1: '222',
      sha256: '333',
    },
    image: {
      width: 1200,
      height: 800,
      megapixels: '0.96 MP',
      aspectRatio: '3:2',
      colorSpace: 'sRGB',
      bitDepth: '8-bit',
      dpiX: 72,
      dpiY: 72,
      orientation: 'Normal',
      hasAlpha: false,
      frameCount: null,
      exif: {
        make: 'UniqueMakeXYZ',
        model: 'UniqueModel999',
        bodySerialNumber: 'SERIAL-ZZZ-777',
      },
      iptc: null,
      xmp: null,
      iccProfile: null,
    },
    video: null,
    audio: null,
    document: null,
    gps: {
      latitude: 51.507412,
      longitude: -0.127758,
      altitudeMeters: 11,
      latitudeRef: 'N',
      longitudeRef: 'W',
      formattedDms: '51° 30\' 26" N, 0° 7\' 39" W',
      formattedDecimal: '51.507412, -0.127758',
      googleMapsUrl: 'https://www.google.com/maps?q=51.507412,-0.127758',
      openStreetMapUrl: 'https://www.openstreetmap.org/',
      timestamp: null,
      speed: null,
      direction: null,
    },
    privacy: { hasSensitiveData: true, riskLevel: 'high', findings: [] },
    insights: [
      {
        id: 'gps',
        severity: 'high',
        category: 'gps',
        title: 'GPS present',
        explanation: 'Coordinates 51.507412, -0.127758 on UniqueModel999',
        evidenceFields: ['GPSLatitude'],
      },
    ],
    integrity: { level: 'caution', label: 'Caution', summary: 'Review privacy fields.' },
    conflicts: [],
    timeline: [],
    structure: {
      hexPreview: '0000  FF D8 FF E0',
      asciiPreview: '....',
      bytesInspected: 4,
      entropy: 6.2,
      entropyLabel: 'Moderate',
      printableStrings: ['SERIAL-ZZZ-777'],
      segments: [],
    },
    sections: [
      {
        id: 'image',
        title: 'Image Properties',
        subtitle: '',
        entries: [
          { key: 'image.dimensions', label: 'Dimensions', value: '1200 × 800 px' },
          {
            key: 'exif.serial',
            label: 'Body Serial',
            value: 'SERIAL-ZZZ-777',
            sensitive: true,
            sensitiveReason: 'serial',
          },
        ],
      },
      {
        id: 'gps',
        title: 'GPS Location',
        subtitle: '',
        entries: [{ key: 'gps.decimal', label: 'Coordinates', value: '51.507412, -0.127758' }],
      },
    ],
    rawExifTool: { 'GPS:GPSLatitude': 51.507412, 'EXIF:BodySerialNumber': 'SERIAL-ZZZ-777' },
    rawExifToolInterpreted: null,
    tools: [{ name: 'ExifTool', version: '13.0', role: 'Primary' }],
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
  };

  const pdfBuffer = await generatePdfReport({
    report,
    hideSensitive: true,
    includeThumbnail: false,
    includeMap: true,
    valueMode: 'raw',
  });

  assert.equal(pdfBuffer.subarray(0, 5).toString('ascii'), '%PDF-');
  const rawLatin = pdfBuffer.toString('latin1');
  assert.equal(rawLatin.includes('51.507412'), false);
  assert.equal(rawLatin.includes('SERIAL-ZZZ-777'), false);
  assert.equal(rawLatin.includes('UniqueMakeXYZ'), false);
  assert.equal(rawLatin.includes('UniqueModel999'), false);
});
