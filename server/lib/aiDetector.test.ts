import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import zlib from 'node:zlib';
import { exiftool } from 'exiftool-vendored';
import type { FileInfoMetadata } from '../../src/types/metadata';
import { detectAiGeneratedContent } from './aiDetector';
import { ensureUploadDir } from './cleanup';
import { crc32 } from './forensics/stats';
import { runInspectionPipeline } from './inspectPipeline';
import { config } from '../config';

function baseFile(overrides: Partial<FileInfoMetadata>): FileInfoMetadata {
  return {
    name: 'sample.bin',
    sizeBytes: 1024,
    sizeFormatted: '1.00 KB',
    mimeType: 'application/octet-stream',
    declaredMimeType: 'application/octet-stream',
    declaredExtension: 'bin',
    detectedExtension: 'bin',
    signatureLabel: 'Binary',
    extensionMismatch: false,
    category: 'image',
    createdAt: null,
    modifiedAt: null,
    md5: 'm',
    sha1: 's1',
    sha256: 's2',
    ...overrides,
  };
}

function baseImage(width: number, height: number, extra: Partial<NonNullable<Parameters<typeof detectAiGeneratedContent>[0]['image']>> = {}) {
  return {
    width,
    height,
    megapixels: `${((width * height) / 1e6).toFixed(2)} MP`,
    aspectRatio: `${width}:${height}`,
    colorSpace: 'sRGB',
    bitDepth: '8',
    dpiX: null,
    dpiY: null,
    orientation: null,
    hasAlpha: false,
    frameCount: 1,
    exif: null,
    iptc: null,
    xmp: null,
    iccProfile: null,
    ...extra,
  };
}

test('A1111 parameters PNG chunk produces ai_markers_found with high confidence', () => {
  const res = detectAiGeneratedContent({
    file: baseFile({ name: 'render.png', mimeType: 'image/png', detectedExtension: 'png', category: 'image' }),
    image: baseImage(1024, 1024),
    video: null,
    audio: null,
    document: null,
    gps: null,
    rawExifTool: {
      'PNG:Parameters': 'portrait, dramatic lighting\nNegative prompt: blurry, lowres\nSteps: 30, Sampler: DPM++ 2M, CFG scale: 7, Seed: 42, Model hash: abcd1234',
    },
    xmpPacketXml: null,
    forensics: null,
    integrityReport: null,
    codeReport: null,
    binaryReport: null,
    archiveReport: null,
    extendedFormat: null,
  });

  assert.equal(res.metadataVerdict, 'ai_markers_found');
  assert.equal(res.metadataConfidence, 'high');
  assert.equal(res.verdict, res.layers?.finalVerdict);
  assert.equal(res.verdictLabel, res.layers?.finalVerdictLabel);
  assert.equal(res.layers?.provenance.label, 'AI markers found');
  assert.match(res.verdictLabel, /AI markers found.*self-declared, unverified/i);
  assert.ok(res.detectedTool?.includes('Stable Diffusion'));
});

test('real DSLR photo with EXIF + MakerNote + GPS yields camera_markers_found (unverified, low confidence)', () => {
  const res = detectAiGeneratedContent({
    file: baseFile({ name: 'dslr.jpg', mimeType: 'image/jpeg', detectedExtension: 'jpg', category: 'image' }),
    image: baseImage(6000, 4000, {
      exif: {
        make: 'Canon',
        model: 'EOS R6',
        lensModel: 'RF 50mm F1.8 STM',
        iso: 200,
        shutterSpeed: '1/250',
        aperture: 'f/2.8',
        focalLength: '50mm',
        makerNotePresent: true,
      },
    }),
    video: null,
    audio: null,
    document: null,
    gps: {
      latitude: 37.7749,
      longitude: -122.4194,
      altitudeMeters: 15,
      latitudeRef: 'N',
      longitudeRef: 'W',
      formattedDms: '',
      formattedDecimal: '',
      googleMapsUrl: '',
      openStreetMapUrl: '',
      timestamp: null,
      speed: null,
      direction: null,
    },
    rawExifTool: null,
    xmpPacketXml: null,
    forensics: null,
    integrityReport: null,
    codeReport: null,
    binaryReport: null,
    archiveReport: null,
    extendedFormat: null,
  });

  assert.equal(res.metadataVerdict, 'camera_markers_found');
  assert.equal(res.metadataConfidence, 'low');
  assert.equal(res.verdict, 'no_ai_evidence');
  assert.equal(res.verdict, res.layers?.finalVerdict);
  assert.ok(res.metadataVerdictLabel?.toLowerCase().includes('unverified'));
  assert.ok(!/likely\s+(?:authentic|human)/i.test(res.metadataVerdictLabel ?? ''));
  assert.ok(!/likely\s+(?:authentic|human)/i.test(res.verdictLabel));
});

test('detects AI markers across audio encoder tags and explicit code attribution comments', () => {
  const audioRes = detectAiGeneratedContent({
    file: baseFile({ name: 'song.mp3', mimeType: 'audio/mpeg', detectedExtension: 'mp3', category: 'audio' }),
    image: null,
    video: null,
    audio: {
      container: 'MPEG',
      codec: 'MP3',
      codecProfile: null,
      lossless: false,
      durationSeconds: 120,
      durationFormatted: '02:00',
      bitrateBps: 192000,
      bitrateFormatted: '192 kbps',
      sampleRateHz: 44100,
      sampleRateFormatted: '44.1 kHz',
      bitsPerSample: null,
      channels: 2,
      tagTypes: ['ID3v2.3'],
      title: 'Midnight',
      artist: null,
      album: null,
      albumArtist: null,
      year: null,
      track: null,
      genre: null,
      composer: null,
      comment: null,
      encoder: 'Suno',
      copyright: null,
      bpm: null,
      coverArtMime: null,
      coverArtSizeBytes: null,
      tags: null,
    },
    document: null,
    gps: null,
    rawExifTool: null,
    xmpPacketXml: null,
    forensics: null,
    integrityReport: null,
    codeReport: null,
    binaryReport: null,
    archiveReport: null,
    extendedFormat: null,
  });
  assert.equal(audioRes.metadataVerdict, 'ai_markers_found');
  assert.equal(audioRes.verdict, audioRes.layers?.finalVerdict);
  assert.equal(audioRes.verdictLabel, audioRes.layers?.finalVerdictLabel);

  const codeBuf = Buffer.from('// Generated by ChatGPT\n// Step 1: Configure API client\nconst key = "YOUR_API_KEY";\n', 'utf8');
  const codeRes = detectAiGeneratedContent({
    file: baseFile({ name: 'helper.ts', mimeType: 'text/plain', detectedExtension: 'ts', category: 'code' }),
    image: null,
    video: null,
    audio: null,
    document: null,
    gps: null,
    rawExifTool: null,
    xmpPacketXml: null,
    forensics: null,
    integrityReport: null,
    codeReport: {
      language: 'TypeScript',
      detectionMethod: 'extension',
      encoding: 'UTF-8',
      hasBom: false,
      lineEndings: 'LF',
      totalLines: 3,
      codeLines: 1,
      commentLines: 2,
      blankLines: 0,
      functionsCount: 0,
      classesCount: 0,
      functionsSample: [],
      classesSample: [],
      imports: [],
      todoCount: 0,
      minifiedOrObfuscated: false,
      obfuscationScore: 0,
      obfuscationReasons: [],
      licenseHint: null,
      copyrightHeaders: [],
      authorsDetected: [],
      emailsDetected: [],
      urlsDetected: [],
      ipsDetected: [],
      domainsDetected: [],
      secretFindings: [],
      suspiciousCalls: [],
      largeBase64Blobs: [],
      highEntropyStrings: [],
      manifestType: null,
      dependencies: [],
      cycloneDxSbom: null,
      isVirtualPaste: false,
      staticOnlyNotice: '',
    },
    binaryReport: null,
    archiveReport: null,
    extendedFormat: null,
    sampleBuffer: codeBuf,
  });
  assert.equal(codeRes.metadataVerdict, 'ai_markers_found');
  assert.equal(codeRes.verdict, codeRes.layers?.finalVerdict);
  assert.equal(codeRes.verdictLabel, codeRes.layers?.finalVerdictLabel);
});

test('stripped real photo at 3000x2000 and 1200x1200 (JPEG and PNG) returns no_provenance_data, never AI', () => {
  const formats = [
    { ext: 'jpg', mime: 'image/jpeg' },
    { ext: 'png', mime: 'image/png' },
  ] as const;
  for (const fmt of formats) {
    for (const [w, h] of [[3000, 2000], [1200, 1200]] as const) {
      const res = detectAiGeneratedContent({
        file: baseFile({
          name: `stripped-${w}x${h}.${fmt.ext}`,
          mimeType: fmt.mime,
          detectedExtension: fmt.ext,
          category: 'image',
        }),
        image: baseImage(w, h),
        video: null,
        audio: null,
        document: null,
        gps: null,
        rawExifTool: null,
        xmpPacketXml: null,
        forensics: null,
        integrityReport: null,
        codeReport: null,
        binaryReport: null,
        archiveReport: null,
        extendedFormat: null,
      });

      assert.equal(res.metadataVerdict, 'no_provenance_data', `expected no_provenance_data for ${fmt.ext} ${w}x${h}`);
      assert.equal(res.verdict, 'no_ai_evidence');
      assert.equal(res.verdict, res.layers?.finalVerdict);
      assert.equal(res.aiSignalsCount, 0);
      assert.equal(res.score, null);
      assert.equal(res.metadataConfidence, 'none');
    }
  }
});

test('real photo with caption/description/keywords mentioning Midjourney / Stability AI / Ideogram produces no AI marker', () => {
  const res = detectAiGeneratedContent({
    file: baseFile({ name: 'article-photo.jpg', mimeType: 'image/jpeg', detectedExtension: 'jpg', category: 'image' }),
    image: baseImage(1600, 1066, {
      iptc: {
        'Caption-Abstract': 'Panelists debating Midjourney, Stability AI, and Ideogram at a press event.',
        Keywords: 'Midjourney, Stability AI, Ideogram',
        Headline: 'AI art discussion',
      },
      xmp: {
        Description: 'Photo taken at a conference comparing Midjourney and Stability AI',
        Title: 'Midjourney vs Photography',
      },
    }),
    video: null,
    audio: null,
    document: null,
    gps: null,
    rawExifTool: {
      'EXIF:ImageDescription': 'Conference slide discussing Midjourney and Stability AI',
      'EXIF:UserComment': 'Not generated with Ideogram',
      'IPTC:Caption-Abstract': 'Midjourney, Stability AI, Ideogram',
    },
    xmpPacketXml: '<dc:description>Midjourney and Stability AI debate</dc:description>',
    forensics: null,
    integrityReport: null,
    codeReport: null,
    binaryReport: null,
    archiveReport: null,
    extendedFormat: null,
    sampleBuffer: Buffer.from('Midjourney Stability AI Ideogram generated', 'utf8'),
  });

  assert.equal(res.metadataVerdict, 'no_provenance_data');
  assert.equal(res.verdict, 'no_ai_evidence');
  assert.equal(res.verdict, res.layers?.finalVerdict);
  assert.equal(res.aiSignalsCount, 0);
  assert.equal(res.score, null);
});

test('AI image with copied camera EXIF + IPTC trainedAlgorithmicMedia returns conflicting_signals', () => {
  const res = detectAiGeneratedContent({
    file: baseFile({ name: 'forged-exif.jpg', mimeType: 'image/jpeg', detectedExtension: 'jpg', category: 'image' }),
    image: baseImage(2048, 2048, {
      exif: {
        make: 'Sony',
        model: 'ILCE-7M4',
        lensModel: 'FE 24-70mm F2.8 GM II',
        iso: 100,
        shutterSpeed: '1/125',
        aperture: 'f/4.0',
        focalLength: '35mm',
        makerNotePresent: true,
      },
      iptc: {
        DigitalSourceType: 'http://cv.iptc.org/newscodes/digitalsourcetype/trainedAlgorithmicMedia',
      },
    }),
    video: null,
    audio: null,
    document: null,
    gps: null,
    rawExifTool: null,
    xmpPacketXml: null,
    forensics: null,
    integrityReport: null,
    codeReport: null,
    binaryReport: null,
    archiveReport: null,
    extendedFormat: null,
  });

  assert.equal(res.metadataVerdict, 'conflicting_signals');
  assert.equal(res.verdict, res.layers?.finalVerdict);
  assert.equal(res.verdict, 'inconclusive');
  assert.ok(res.aiSignalsCount >= 1);
  assert.ok(res.humanSignalsCount >= 1);
});

test('C2PA camera claim (unverifiable) is labeled "present, not verified", never authentic', () => {
  const res = detectAiGeneratedContent({
    file: baseFile({ name: 'camera-c2pa.jpg', mimeType: 'image/jpeg', detectedExtension: 'jpg', category: 'image' }),
    image: baseImage(4032, 3024, {
      exif: {
        make: 'Leica',
        model: 'M11-P',
        iso: 64,
        shutterSpeed: '1/500',
        aperture: 'f/2',
        focalLength: '35mm',
      },
    }),
    video: null,
    audio: null,
    document: null,
    gps: null,
    rawExifTool: null,
    xmpPacketXml: null,
    forensics: null,
    integrityReport: {
      score: 92,
      grade: 'High confidence',
      scoreBreakdown: [],
      checks: [],
      trailingFindings: [],
      c2pa: {
        present: true,
        claimGenerator: 'Leica M11-P Content Credentials',
        manifestCount: 1,
        actionsDetected: ['c2pa.created'],
        signaturePresent: true,
        verified: false,
        trustedIssuer: false,
        hashesMatch: false,
        verificationStatus: 'present_unverified',
        note: 'C2PA present, not verified.',
      },
      pdfSignatures: null,
      mpfDetected: false,
      ultraHdrDetected: false,
      motionPhotoDetected: false,
      methodologyNote: '',
    },
    codeReport: null,
    binaryReport: null,
    archiveReport: null,
    extendedFormat: null,
  });

  assert.equal(res.c2paStatus, 'present_unverified');
  assert.equal(res.metadataVerdict, 'camera_markers_found');
  assert.equal(res.metadataConfidence, 'low');
  assert.equal(res.verdict, res.layers?.finalVerdict);
  assert.ok(res.signals.some((s) => /c2pa present, not verified/i.test(s.label)));
  assert.ok(!/likely\s+(?:authentic|human)/i.test(res.metadataVerdictLabel ?? ''));
  assert.ok(!/likely\s+(?:authentic|human)/i.test(res.verdictLabel));
});

test('document mentioning ChatGPT in body text, title, or keywords produces no AI marker', () => {
  const res = detectAiGeneratedContent({
    file: baseFile({ name: 'report.pdf', mimeType: 'application/pdf', detectedExtension: 'pdf', category: 'document' }),
    image: null,
    video: null,
    audio: null,
    document: {
      docType: 'pdf',
      title: 'Enterprise Adoption of ChatGPT in 2026',
      author: 'Jane Doe',
      subject: 'ChatGPT policy memo',
      keywords: 'ChatGPT, AI, governance',
      creator: 'Microsoft Word',
      producer: 'Adobe PDF Library',
      lastModifiedBy: null,
      company: null,
      template: null,
      revision: null,
      totalEditTimeMinutes: null,
      creationDate: null,
      modificationDate: null,
      pageCount: 12,
      wordCount: 4500,
      slideCount: null,
      sheetCount: null,
      pdfVersion: '1.7',
      encrypted: false,
      hasJavaScript: false,
      hasAttachments: false,
      attachmentNames: [],
      embeddedFonts: [],
      objectCount: null,
      hasTrackedChanges: false,
      hasComments: false,
      commentCount: null,
      hasMacros: false,
      properties: {
        Subject: 'Discussion of ChatGPT and Midjourney tools',
      },
    },
    gps: null,
    rawExifTool: null,
    xmpPacketXml: null,
    forensics: null,
    integrityReport: null,
    codeReport: null,
    binaryReport: null,
    archiveReport: null,
    extendedFormat: null,
    sampleBuffer: Buffer.from('This document analyzes how ChatGPT is used inside engineering teams.', 'utf8'),
  });

  assert.equal(res.metadataVerdict, 'no_provenance_data');
  assert.equal(res.verdict, res.layers?.finalVerdict);
  assert.equal(res.aiSignalsCount, 0);
  assert.equal(res.score, null);
});

test('weak generator name alone (Ideogram) requires corroboration and does not yield ai_markers_found', () => {
  const res = detectAiGeneratedContent({
    file: baseFile({ name: 'weak.png', mimeType: 'image/png', detectedExtension: 'png', category: 'image' }),
    image: baseImage(1024, 1024, {
      exif: {
        software: 'Ideogram',
      },
    }),
    video: null,
    audio: null,
    document: null,
    gps: null,
    rawExifTool: null,
    xmpPacketXml: null,
    forensics: null,
    integrityReport: null,
    codeReport: null,
    binaryReport: null,
    archiveReport: null,
    extendedFormat: null,
  });

  assert.equal(res.metadataVerdict, 'no_provenance_data');
  assert.equal(res.verdict, res.layers?.finalVerdict);
  assert.equal(res.weakSignalsCount, 1);
});

test('HTML page mentioning ChatGPT in body text produces no AI marker', () => {
  const html = Buffer.from(
    '<!doctype html><html><head><title>ChatGPT Overview</title></head><body><h1>About ChatGPT</h1><p>This article compares ChatGPT and other assistants.</p></body></html>',
    'utf8'
  );
  const res = detectAiGeneratedContent({
    file: baseFile({ name: 'page.html', mimeType: 'text/html', detectedExtension: 'html', category: 'code' }),
    image: null,
    video: null,
    audio: null,
    document: null,
    gps: null,
    rawExifTool: null,
    xmpPacketXml: null,
    forensics: null,
    integrityReport: null,
    codeReport: {
      language: 'HTML',
      detectionMethod: 'extension',
      encoding: 'UTF-8',
      hasBom: false,
      lineEndings: 'LF',
      totalLines: 1,
      codeLines: 1,
      commentLines: 0,
      blankLines: 0,
      functionsCount: 0,
      classesCount: 0,
      functionsSample: [],
      classesSample: [],
      imports: [],
      todoCount: 0,
      minifiedOrObfuscated: false,
      obfuscationScore: 0,
      obfuscationReasons: [],
      licenseHint: null,
      copyrightHeaders: [],
      authorsDetected: [],
      emailsDetected: [],
      urlsDetected: [],
      ipsDetected: [],
      domainsDetected: [],
      secretFindings: [],
      suspiciousCalls: [],
      largeBase64Blobs: [],
      highEntropyStrings: [],
      manifestType: null,
      dependencies: [],
      cycloneDxSbom: null,
      isVirtualPaste: false,
      staticOnlyNotice: '',
    },
    binaryReport: null,
    archiveReport: null,
    extendedFormat: null,
    sampleBuffer: html,
  });

  assert.equal(res.metadataVerdict, 'no_provenance_data');
  assert.equal(res.verdict, res.layers?.finalVerdict);
  assert.equal(res.aiSignalsCount, 0);
  assert.equal(res.score, null);
});

test('ExifTool CBOR/JUMBF C2PA manifest with c2pa.created + trainedAlgorithmicMedia + fal.ai yields ai_markers_found', () => {
  const res = detectAiGeneratedContent({
    file: baseFile({ name: 'fal-output.mp4', mimeType: 'video/mp4', detectedExtension: 'mp4', category: 'video' }),
    image: null,
    video: {
      containerFormat: 'mov,mp4,m4a,3gp,3g2,mj2',
      containerLongName: 'QuickTime / MOV',
      durationSeconds: 4,
      durationFormatted: '00:04',
      width: 1280,
      height: 720,
      resolution: '1280x720',
      aspectRatio: '16:9',
      frameRate: 24,
      frameRateFormatted: '24 fps',
      videoCodec: 'h264',
      videoCodecLong: 'H.264 / AVC',
      videoProfile: 'High',
      pixelFormat: 'yuv420p',
      colorSpace: null,
      bitrateBps: 2_000_000,
      bitrateFormatted: '2 Mbps',
      videoBitrateFormatted: '2 Mbps',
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
      tags: {},
    },
    audio: null,
    document: null,
    gps: null,
    rawExifTool: {
      'CBOR:ActionsAction': 'c2pa.created',
      'CBOR:ActionsDigitalSourceType': 'http://cv.iptc.org/newscodes/digitalsourcetype/trainedAlgorithmicMedia',
      'CBOR:ActionsSoftwareAgentName': 'fal.ai',
      'CBOR:Claim_Generator_InfoName': 'fal.ai',
      'CBOR:Claim_Generator_InfoVersion': '1.0',
      'JUMBF:JUMDLabel': 'ai.fal.info',
    },
    xmpPacketXml: null,
    forensics: null,
    integrityReport: null,
    codeReport: null,
    binaryReport: null,
    archiveReport: null,
    extendedFormat: null,
  });

  assert.equal(res.metadataVerdict, 'ai_markers_found');
  assert.equal(res.verdict, res.layers?.finalVerdict);
  assert.equal(res.verdictLabel, res.layers?.finalVerdictLabel);
  assert.equal(res.c2paStatus, 'present_unverified');
  assert.equal(res.detectedTool, 'fal.ai');
  assert.ok(
    res.signals.some((s) => s.id === 'c2pa-ai-generator' && s.label === 'declared in C2PA manifest, signature not verified'),
    'expected c2pa-ai-generator signal with exact label'
  );
  assert.ok(res.metadataVerdictLabel?.includes('declared in C2PA manifest, signature not verified'));
  assert.equal(res.verdict, 'inconclusive');
  assert.match(res.verdictLabel, /^AI markers found \(self-declared, unverified\)/);
  assert.match(res.verdictLabel, /fal\.ai/);
  assert.match(res.verdictLabel, /conflicting signals/i);
});

test('ExifTool C2PA manifest with c2pa.actions digitalSourceType trainedAlgorithmicMedia (no agent) yields ai_markers_found', () => {
  const res = detectAiGeneratedContent({
    file: baseFile({ name: 'gen.png', mimeType: 'image/png', detectedExtension: 'png', category: 'image' }),
    image: baseImage(1024, 1024),
    video: null,
    audio: null,
    document: null,
    gps: null,
    rawExifTool: {
      'CBOR:ActionsAction': 'c2pa.created',
      'c2pa.actions digitalSourceType': 'http://cv.iptc.org/newscodes/digitalsourcetype/trainedAlgorithmicMedia',
    },
    xmpPacketXml: null,
    forensics: null,
    integrityReport: null,
    codeReport: null,
    binaryReport: null,
    archiveReport: null,
    extendedFormat: null,
  });

  assert.equal(res.metadataVerdict, 'ai_markers_found');
  assert.equal(res.verdict, res.layers?.finalVerdict);
  assert.equal(res.verdictLabel, res.layers?.finalVerdictLabel);
  assert.equal(res.c2paStatus, 'present_unverified');
  assert.ok(
    res.signals.some((s) => s.label === 'declared in C2PA manifest, signature not verified')
  );
});

test('ExifTool C2PA manifest present with NO AI declaration keeps "C2PA present, not verified"', () => {
  const res = detectAiGeneratedContent({
    file: baseFile({ name: 'neutral-c2pa.png', mimeType: 'image/png', detectedExtension: 'png', category: 'image' }),
    image: baseImage(1024, 1024),
    video: null,
    audio: null,
    document: null,
    gps: null,
    rawExifTool: {
      'CBOR:ActionsAction': 'c2pa.created',
      'CBOR:Claim_Generator_InfoName': 'Example Editor App',
    },
    xmpPacketXml: null,
    forensics: null,
    integrityReport: null,
    codeReport: null,
    binaryReport: null,
    archiveReport: null,
    extendedFormat: null,
  });

  assert.equal(res.metadataVerdict, 'no_provenance_data');
  assert.equal(res.verdict, res.layers?.finalVerdict);
  assert.equal(res.c2paStatus, 'present_unverified');
  assert.ok(res.signals.some((s) => s.label === 'C2PA present, not verified'));
});

const NO_MARKERS_DISCLAIMER =
  'No AI provenance markers found. This does not mean the file is not AI-generated (metadata is easily stripped or forged)';

function makePngChunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([len, body, crcBuf]);
}

function buildTinyPng(extraChunks: Buffer[] = []): Buffer {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const width = 16;
  const height = 16;
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 2; // RGB
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;
  const raw = Buffer.alloc(height * (1 + width * 3), 128);
  for (let y = 0; y < height; y += 1) raw[y * (1 + width * 3)] = 0;
  return Buffer.concat([
    sig,
    makePngChunk('IHDR', ihdr),
    ...extraChunks,
    makePngChunk('IDAT', zlib.deflateSync(raw)),
    makePngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function buildCleanJpegBuffer(): Buffer {
  return execFileSync('ffmpeg', [
    '-v', 'error',
    '-f', 'lavfi', '-i', 'color=c=gray:s=32x32:d=1',
    '-frames:v', '1',
    '-map_metadata', '-1',
    '-f', 'image2pipe', '-vcodec', 'mjpeg', '-',
  ]);
}

async function inspectFixture(buf: Buffer, originalName: string, mimeType: string) {
  await ensureUploadDir();
  const tempPath = path.join(config.uploadDir, `ai-fixture-${crypto.randomUUID()}.tmp`);
  await fs.writeFile(tempPath, buf);
  try {
    return await runInspectionPipeline({
      tempPath,
      originalName,
      declaredMimeType: mimeType,
    });
  } finally {
    await fs.rm(tempPath, { force: true }).catch(() => undefined);
  }
}

test('fixture: PNG with Stable Diffusion parameters chunk -> ai_markers_found', async () => {
  const paramText =
    'a calm mountain lake at sunrise\nNegative prompt: blurry, watermark\nSteps: 28, Sampler: Euler a, CFG scale: 7, Seed: 123456, Model hash: deadbeef';
  const textChunk = makePngChunk('tEXt', Buffer.concat([Buffer.from('parameters\0', 'latin1'), Buffer.from(paramText, 'latin1')]));
  const pngBuf = buildTinyPng([textChunk]);

  const result = await inspectFixture(pngBuf, 'sd-fixture.png', 'image/png');
  assert.ok(result.aiDetection, 'expected aiDetection report');
  assert.equal(result.aiDetection.verdict, result.aiDetection.layers?.finalVerdict);
  assert.equal(result.aiDetection.verdictLabel, result.aiDetection.layers?.finalVerdictLabel);
  assert.equal(result.aiDetection.metadataVerdict, 'ai_markers_found');
  assert.equal(result.aiDetection.layers?.provenance.label, 'AI markers found');
  assert.match(result.aiDetection.verdictLabel, /^AI markers found \(self-declared, unverified\)/);
  assert.ok(result.aiDetection.aiSignalsCount >= 1);
});

test('A1111 markers with classifier no_ai_evidence still label as "AI markers found (self-declared, unverified)"', () => {
  const res = detectAiGeneratedContent({
    file: baseFile({ name: 'a1111-cls-miss.png', mimeType: 'image/png', detectedExtension: 'png', category: 'image' }),
    image: baseImage(1024, 1024),
    video: null,
    audio: null,
    document: null,
    gps: null,
    rawExifTool: {
      'PNG:Parameters': 'a calm lake\nNegative prompt: blurry\nSteps: 28, Sampler: Euler a, CFG scale: 7, Seed: 123',
    },
    xmpPacketXml: null,
    forensics: null,
    integrityReport: null,
    codeReport: null,
    binaryReport: null,
    archiveReport: null,
    extendedFormat: null,
    imageClassifier: {
      available: true,
      status: 'ok',
      modelName: 'TestClassifier',
      modelVersion: '1.0',
      modelSha256: 'abc',
      modelLicense: 'MIT',
      samplingMode: 'full-crop-384',
      rawLogit: -2.44,
      rawProbability: 0.08,
      calibratedProbability: 0.08,
      temperature: 1,
      calibrationMethod: 'none',
      uncertainBand: [0.35, 0.65],
      band: 'no_ai_evidence',
      advisoryOnly: false,
      advisoryReason: null,
      tileResults: [],
      watermark: { status: 'not_checked', decoder: 'none', note: '' },
      evalSummary: null,
      limits: [],
      note: 'mock classifier miss',
    },
  });

  assert.equal(res.metadataVerdict, 'ai_markers_found');
  assert.equal(res.verdict, 'inconclusive');
  assert.equal(res.layers?.hasConflict, true);
  assert.equal(res.verdictLabel, res.layers?.finalVerdictLabel);
  assert.match(res.verdictLabel, /^AI markers found \(self-declared, unverified\)/);
  assert.doesNotMatch(res.verdictLabel, /conflicting signals/i);
  assert.match(res.verdictLabel, /A1111|Stable Diffusion/i);
});

test('fixture: file with XMP DigitalSourceType=trainedAlgorithmicMedia -> ai_markers_found', async () => {
  const xmp = `<?xpacket begin="" id="W5M0MpCehiHzreSzNTczkc9d"?>
<x:xmpmeta xmlns:x="adobe:ns:meta/">
  <rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">
    <rdf:Description rdf:about="" xmlns:Iptc4xmpExt="http://iptc.org/std/Iptc4xmpExt/2008-02-29/">
      <Iptc4xmpExt:DigitalSourceType>http://cv.iptc.org/newscodes/digitalsourcetype/trainedAlgorithmicMedia</Iptc4xmpExt:DigitalSourceType>
    </rdf:Description>
  </rdf:RDF>
</x:xmpmeta>
<?xpacket end="w"?>`;
  const itxtData = Buffer.concat([
    Buffer.from('XML:com.adobe.xmp\0', 'latin1'),
    Buffer.from([0, 0]), // uncompressed flag, compression method
    Buffer.from('\0\0', 'latin1'), // empty language tag + empty translated keyword
    Buffer.from(xmp, 'utf8'),
  ]);
  const pngBuf = buildTinyPng([makePngChunk('iTXt', itxtData)]);

  const result = await inspectFixture(pngBuf, 'xmp-ai-fixture.png', 'image/png');
  assert.ok(result.aiDetection, 'expected aiDetection report');
  assert.equal(result.aiDetection.verdict, result.aiDetection.layers?.finalVerdict);
  assert.equal(result.aiDetection.metadataVerdict, 'ai_markers_found');
  assert.ok(result.aiDetection.aiSignalsCount >= 1);
});

test('fixture: stripped JPEG -> no markers found with exact honest disclaimer', async () => {
  const strippedJpeg = buildCleanJpegBuffer();
  const result = await inspectFixture(strippedJpeg, 'stripped-fixture.jpg', 'image/jpeg');
  assert.ok(result.aiDetection, 'expected aiDetection report');
  assert.equal(result.aiDetection.verdict, 'no_ai_evidence');
  assert.equal(result.aiDetection.verdict, result.aiDetection.layers?.finalVerdict);
  assert.equal(result.aiDetection.metadataVerdict, 'no_provenance_data');
  assert.equal(result.aiDetection.aiSignalsCount, 0);
  assert.ok(
    result.aiDetection.summary.includes(NO_MARKERS_DISCLAIMER),
    `Expected summary to include disclaimer, got: ${result.aiDetection.summary}`
  );
  assert.doesNotMatch(result.aiDetection.verdictLabel, /\b(authentic|real|human-made|verified)\b/i);
});

test('fixture: camera JPEG -> no AI markers found with exact honest disclaimer', async () => {
  await ensureUploadDir();
  const camPath = path.join(config.uploadDir, `camera-fixture-${crypto.randomUUID()}.jpg`);
  const baseJpeg = buildCleanJpegBuffer();
  await fs.writeFile(camPath, baseJpeg);
  try {
    await exiftool.write(
      camPath,
      {
        Make: 'Canon',
        Model: 'EOS R6 Mark II',
        ISO: 200,
        ExposureTime: '1/250',
        FNumber: 2.8,
        FocalLength: '50 mm',
        LensModel: 'RF 50mm F1.8 STM',
      },
      ['-overwrite_original']
    );
    const camBytes = await fs.readFile(camPath);
    const result = await inspectFixture(camBytes, 'camera-fixture.jpg', 'image/jpeg');
    assert.ok(result.aiDetection, 'expected aiDetection report');
    assert.equal(result.aiDetection.aiSignalsCount, 0);
    assert.equal(result.aiDetection.verdict, result.aiDetection.layers?.finalVerdict);
    assert.equal(result.aiDetection.metadataVerdict, 'camera_markers_found');
    assert.ok(
      result.aiDetection.summary.includes(NO_MARKERS_DISCLAIMER),
      `Expected camera summary to include disclaimer, got: ${result.aiDetection.summary}`
    );
    assert.doesNotMatch(result.aiDetection.verdictLabel, /\b(authentic|real|human-made|verified)\b/i);
    assert.doesNotMatch(result.aiDetection.summary, /\b(authentic|human-made|verified real)\b/i);
  } finally {
    await fs.rm(camPath, { force: true }).catch(() => undefined);
    await exiftool.end();
  }
});

