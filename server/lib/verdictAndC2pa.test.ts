import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { promisify } from 'node:util';
import { Builder, LocalSigner, Trustmark } from '@contentauth/c2pa-node';
import { createApiApp } from '../app';
import { loadConfig } from '../config';
import { detectAiGeneratedContent } from './aiDetector';
import { verifyC2paFromBuffer, type C2paVerificationResult } from './c2paVerifier';
import {
  checkTrustmarkWatermark,
  isTrustmarkAvailable,
  type ImageClassifierOutput,
} from './onnxClassifier';
import { redactReportFully } from './privacy';
import { buildLayeredVerdict } from './verdictEngine';
import { buildCsvExportPayload, buildHtmlExportPayload, buildJsonExportPayload } from '../../src/utils/format';
import type { FileInfoMetadata, InspectionResult } from '../../src/types/metadata';

const execFileAsync = promisify(execFile);

function makeFileInfo(overrides?: Partial<FileInfoMetadata>): FileInfoMetadata {
  return {
    name: 'sample.jpg',
    sizeBytes: 12345,
    sizeFormatted: '12.1 KB',
    mimeType: 'image/jpeg',
    declaredMimeType: 'image/jpeg',
    declaredExtension: 'jpg',
    detectedExtension: 'jpg',
    signatureLabel: 'JPEG Image',
    extensionMismatch: false,
    category: 'image',
    createdAt: null,
    modifiedAt: null,
    accessedAt: null,
    crc32: '00000000',
    md5: 'd41d8cd98f00b204e9800998ecf8427e',
    sha1: 'da39a3ee5e6b4b0d3255bfef95601890afd80709',
    sha256: 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
    sha384: '0',
    sha512: '0',
    sha3_256: '0',
    sha3_512: '0',
    blake2b512: '0',
    blake3: '0',
    fuzzyHash: null,
    fuzzyHashAlgo: null,
    perceptualHash: null,
    aHash: null,
    pHash: null,
    analysisMode: 'full',
    ...overrides,
  };
}

function makeClassifier(overrides?: Partial<ImageClassifierOutput>): ImageClassifierOutput {
  return {
    available: true,
    status: 'ok',
    modelName: 'Test-ViT',
    modelVersion: '1.0',
    modelSha256: 'abc123',
    modelLicense: 'MIT',
    samplingMode: 'full-crop-384',
    rawLogit: -2,
    rawProbability: 0.12,
    calibratedProbability: 0.18,
    temperature: 1.5,
    calibrationMethod: 'temperature-scaling',
    uncertainBand: [0.35, 0.65],
    band: 'no_ai_evidence',
    advisoryOnly: false,
    advisoryReason: null,
    tileResults: [],
    watermark: {
      status: 'not_checked',
      decoder: 'Adobe Trustmark (not configured)',
      payload: null,
      note: 'Not configured',
    },
    evalSummary: null,
    limits: ['Classifier limit'],
    note: 'OK',
    ...overrides,
  };
}

function assertHonestLanguage(text: string): void {
  const scrubbed = text.replace(/this is NOT proof of authenticity/gi, '').replace(/cannot prove a file is real, authentic, or human-made/gi, '').replace(/never proves/gi, '').replace(/not proof/gi, '').replace(/prove a file is real/gi, '');
  assert.equal(/\b(?:is authentic|is real|human-made|100% real|definitely real|definitely ai)\b/i.test(scrubbed), false, `Disallowed certainty claim found in: ${text}`);
}

describe('3-layer AI verdict model, real C2PA verification, and informational scans', () => {
  let tmpDir: string;
  let caCertPemPath: string;
  let signedJpegBuf: Buffer;
  let tamperedJpegBuf: Buffer;

  before(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'metascope-c2pa-test-'));

    // Generate a real 2-cert EC P-256 CA -> leaf chain (c2pa-node rejects bare self-signed certs)
    const caKey = path.join(tmpDir, 'ca.key');
    const caCert = path.join(tmpDir, 'ca.pem');
    const leafKey = path.join(tmpDir, 'leaf.key');
    const leafCsr = path.join(tmpDir, 'leaf.csr');
    const leafExt = path.join(tmpDir, 'leaf.ext');
    const leafCert = path.join(tmpDir, 'leaf.pem');
    const rawJpg = path.join(tmpDir, 'base.jpg');
    caCertPemPath = caCert;

    await execFileAsync('openssl', ['ecparam', '-name', 'prime256v1', '-genkey', '-noout', '-out', caKey]);
    await execFileAsync('openssl', [
      'req', '-x509', '-new', '-key', caKey, '-sha256', '-days', '30',
      '-subj', '/CN=MetaScope Test Root CA/O=MetaScope Test',
      '-addext', 'basicConstraints=critical,CA:TRUE',
      '-addext', 'keyUsage=critical,keyCertSign,cRLSign',
      '-out', caCert,
    ]);
    const leafKeySec1 = path.join(tmpDir, 'leaf-sec1.key');
    await execFileAsync('openssl', ['ecparam', '-name', 'prime256v1', '-genkey', '-noout', '-out', leafKeySec1]);
    await execFileAsync('openssl', ['pkcs8', '-topk8', '-nocrypt', '-in', leafKeySec1, '-out', leafKey]);
    await execFileAsync('openssl', [
      'req', '-new', '-key', leafKey, '-subj', '/CN=MetaScope Test Signer/O=Test AI Org', '-out', leafCsr,
    ]);
    await fs.writeFile(
      leafExt,
      'basicConstraints=critical,CA:FALSE\nkeyUsage=critical,digitalSignature\nextendedKeyUsage=emailProtection\n'
    );
    await execFileAsync('openssl', [
      'x509', '-req', '-in', leafCsr, '-CA', caCert, '-CAkey', caKey, '-CAcreateserial',
      '-out', leafCert, '-days', '30', '-sha256', '-extfile', leafExt,
    ]);

    // Generate real JPEG image via ffmpeg
    await execFileAsync('ffmpeg', [
      '-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=steelblue:s=256x256:d=1', '-frames:v', '1', rawJpg,
    ]);
    const baseJpgBuf = await fs.readFile(rawJpg);

    // Sign real C2PA AI-generated manifest using @contentauth/c2pa-node
    const certChain = `${await fs.readFile(leafCert, 'utf8')}\n${await fs.readFile(caCert, 'utf8')}`;
    const privateKey = await fs.readFile(leafKey, 'utf8');
    const builder = await Builder.withJsonAsync({
      claim_generator_info: [{ name: 'MetaScopeTestGen', version: '1.0' }],
      assertions: [
        {
          label: 'c2pa.actions',
          data: {
            actions: [
              {
                action: 'c2pa.created',
                digitalSourceType: 'http://cv.iptc.org/newscodes/digitalsourcetype/trainedAlgorithmicMedia',
                softwareAgent: { name: 'MetaScopeTestGen', version: '1.0' },
              },
            ],
          },
        },
      ],
    });
    const signer = LocalSigner.newSigner(
      Buffer.from(certChain),
      Buffer.from(privateKey),
      'es256'
    );
    const dest: { buffer: Buffer | null } = { buffer: null };
    const signedBytes = await builder.sign(
      signer,
      { buffer: baseJpgBuf, mimeType: 'image/jpeg' },
      dest
    );
    const outBuf = dest.buffer ?? (Buffer.isBuffer(signedBytes) ? signedBytes : null);
    assert.ok(outBuf && outBuf.length > baseJpgBuf.length, 'C2PA signing failed');
    signedJpegBuf = outBuf;

    // Create tampered copy by flipping a pixel byte near the end of the file
    tamperedJpegBuf = Buffer.from(signedJpegBuf);
    const flipIdx = Math.max(0, tamperedJpegBuf.length - 40);
    tamperedJpegBuf[flipIdx] ^= 0xff;
  });

  after(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => undefined);
  });

  it('returns Layer B absent and honest no_ai_evidence for a stripped file', () => {
    const report = detectAiGeneratedContent({
      file: makeFileInfo(),
      image: null,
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
      imageClassifier: makeClassifier({ calibratedProbability: 0.1, band: 'no_ai_evidence' }),
    });

    assert.equal(report.layers?.provenance.status, 'none_found');
    assert.equal(report.layers?.cryptoProvenance.status, 'absent');
    assert.equal(report.layers?.finalVerdict, 'no_ai_evidence');
    assert.equal(report.layers?.finalVerdictLabel, 'No AI evidence found (this is NOT proof of authenticity)');
    assertHonestLanguage(report.layers?.finalVerdictLabel ?? '');
    assertHonestLanguage(report.layers?.limitsNote ?? '');
  });

  it('treats camera JPEG EXIF as unverified advisory only and never claims authentic', () => {
    const report = detectAiGeneratedContent({
      file: makeFileInfo({ name: 'dslr.jpg' }),
      image: {
        width: 4000,
        height: 3000,
        megapixels: '12.0 MP',
        aspectRatio: '4:3',
        colorSpace: 'sRGB',
        bitDepth: '8',
        dpiX: 72,
        dpiY: 72,
        orientation: '1',
        hasAlpha: false,
        frameCount: 1,
        exif: {
          make: 'Canon',
          model: 'EOS R6',
          lensMake: 'Canon',
          lensModel: 'RF 50mm',
          software: null,
          artist: null,
          copyright: null,
          dateTimeOriginal: '2023:05:10 12:00:00',
          createDate: null,
          modifyDate: null,
          offsetTimeOriginal: null,
          shutterSpeed: '1/200',
          aperture: 'f/2.8',
          iso: '100',
          focalLength: '50mm',
          focalLength35mm: '50mm',
          flash: 'Off',
          whiteBalance: 'Auto',
          exposureMode: 'Manual',
          meteringMode: 'Evaluative',
          bodySerialNumber: null,
          lensSerialNumber: null,
        },
        iptc: null,
        xmp: null,
        iccProfile: null,
      },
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
      imageClassifier: makeClassifier({ calibratedProbability: 0.12, band: 'no_ai_evidence' }),
    });

    assert.equal(report.metadataVerdict, 'camera_markers_found');
    assert.equal(report.metadataConfidence, 'low');
    assert.equal(report.verdict, 'no_ai_evidence');
    assert.equal(report.verdict, report.layers?.finalVerdict);
    assert.equal(report.verdictLabel, report.layers?.finalVerdictLabel);
    assertHonestLanguage(report.verdictLabel);
    assertHonestLanguage(report.metadataVerdictLabel ?? '');
    assertHonestLanguage(report.summary);
  });

  it('detects A1111 PNG parameters in Layer A as ai_markers_found', () => {
    const report = detectAiGeneratedContent({
      file: makeFileInfo({ name: 'gen.png', mimeType: 'image/png', detectedExtension: 'png' }),
      image: {
        width: 1024,
        height: 1024,
        megapixels: '1.0 MP',
        aspectRatio: '1:1',
        colorSpace: 'sRGB',
        bitDepth: '8',
        dpiX: 72,
        dpiY: 72,
        orientation: null,
        hasAlpha: false,
        frameCount: 1,
        exif: null,
        iptc: null,
        xmp: null,
        iccProfile: null,
      },
      video: null,
      audio: null,
      document: null,
      gps: null,
      rawExifTool: {
        'PNG:Parameters': 'portrait of a cat\nNegative prompt: blurry\nSteps: 28, Sampler: Euler a, CFG scale: 7, Seed: 42, Size: 1024x1024',
      },
      xmpPacketXml: null,
      forensics: null,
      integrityReport: null,
      codeReport: null,
      binaryReport: null,
      archiveReport: null,
      extendedFormat: null,
      imageClassifier: makeClassifier({ calibratedProbability: 0.88, band: 'likely_ai' }),
    });

    assert.equal(report.layers?.provenance.status, 'ai_markers_found');
    assert.equal(report.layers?.finalVerdict, 'likely_ai_classifier');
  });

  it('verifies a real C2PA signed manifest against its trusted root CA', async () => {
    const res = await verifyC2paFromBuffer(signedJpegBuf, 'image/jpeg', { trustAnchorsPath: caCertPemPath });
    assert.equal(res.present, true);
    assert.equal(res.cryptoStatus, 'verified');
    assert.equal(res.validationState, 'Trusted');
    assert.equal(res.signatureValid, true);
    assert.equal(res.trustedIssuer, true);
    assert.equal(res.hashesMatch, true);
    assert.equal(res.isAiDeclared, true);

    const report = detectAiGeneratedContent({
      file: makeFileInfo({ name: 'c2pa_ai.jpg' }),
      image: null,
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
      c2paVerification: res,
    });
    assert.equal(report.layers?.cryptoProvenance.status, 'verified');
    assert.equal(report.layers?.finalVerdict, 'ai_verified_provenance');
  });

  it('flags an untrusted C2PA signer under the official bundled trust list', async () => {
    const res = await verifyC2paFromBuffer(signedJpegBuf, 'image/jpeg');
    assert.equal(res.present, true);
    assert.equal(res.cryptoStatus, 'present_invalid_or_untrusted');
    assert.equal(res.trustedIssuer, false);
    assert.ok(res.failureCodes.some((c) => c.includes('untrusted')));
  });

  it('flags a tampered C2PA-signed asset as invalid with hash mismatch', async () => {
    const res = await verifyC2paFromBuffer(tamperedJpegBuf, 'image/jpeg', { trustAnchorsPath: caCertPemPath });
    assert.equal(res.present, true);
    assert.equal(res.cryptoStatus, 'present_invalid_or_untrusted');
    assert.equal(res.validationState, 'Invalid');
    assert.equal(res.hashesMatch, false);
    assert.ok(res.failureCodes.some((c) => c.toLowerCase().includes('hash')));
  });

  it('reports Conflicting signals and Inconclusive when layers disagree', () => {
    const verifiedCameraC2pa: C2paVerificationResult = {
      present: true,
      cryptoStatus: 'verified',
      validationState: 'Trusted',
      signatureValid: true,
      trustedIssuer: true,
      hashesMatch: true,
      claimGenerator: 'Leica M11-P',
      issuer: 'Leica Camera AG',
      signingTime: '2025-01-01T00:00:00Z',
      signingAlgorithm: 'es256',
      manifestCount: 1,
      activeManifestLabel: 'manifest',
      actionsDetected: ['c2pa.created'],
      digitalSourceTypes: ['digitalCapture'],
      softwareAgents: [],
      isAiDeclared: false,
      isCameraDeclared: true,
      failureCodes: [],
      successCodes: [],
      trustListDate: '2026-11-26',
      onlineChecksEnabled: false,
      note: 'Verified camera C2PA.',
    };

    const report = detectAiGeneratedContent({
      file: makeFileInfo({ name: 'hybrid.jpg' }),
      image: null,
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
      c2paVerification: verifiedCameraC2pa,
      imageClassifier: makeClassifier({ calibratedProbability: 0.9, band: 'likely_ai', advisoryOnly: false }),
    });

    assert.equal(report.layers?.hasConflict, true);
    assert.equal(report.layers?.conflictLabel, 'Conflicting signals');
    assert.equal(report.layers?.finalVerdict, 'inconclusive');
    assert.ok((report.layers?.conflictDetails.length ?? 0) >= 1);
  });

  it('maps classifier uncertain band (0.35–0.65) to Inconclusive', () => {
    const layers = buildLayeredVerdict({
      category: 'image',
      baseReport: detectAiGeneratedContent({
        file: makeFileInfo(),
        image: null,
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
      }),
      imageClassifier: makeClassifier({ calibratedProbability: 0.51, band: 'inconclusive', advisoryOnly: false }),
    });
    assert.equal(layers.finalVerdict, 'inconclusive');
    assert.equal(layers.contentAnalysis.status, 'inconclusive');
  });

  it('handles a recompressed stripped JPEG derived from an A1111 PNG honestly', async () => {
    const pngPath = path.join(tmpDir, 'a1111.png');
    const jpgPath = path.join(tmpDir, 'recompressed.jpg');
    await execFileAsync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=gray:s=256x256:d=1', '-frames:v', '1', pngPath]);
    await execFileAsync('ffmpeg', ['-v', 'error', '-y', '-i', pngPath, '-map_metadata', '-1', '-q:v', '11', jpgPath]);
    const strippedBuf = await fs.readFile(jpgPath);
    const c2pa = await verifyC2paFromBuffer(strippedBuf, 'image/jpeg');
    const report = detectAiGeneratedContent({
      file: makeFileInfo({ name: 'recompressed.jpg' }),
      image: null,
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
      c2paVerification: c2pa,
    });
    assert.equal(report.layers?.provenance.status, 'none_found');
    assert.equal(report.layers?.cryptoProvenance.status, 'absent');
    assert.equal(report.layers?.finalVerdict, 'no_ai_evidence');
  });

  it('scans captions, document body text, and raw bytes as informational-only (neutral, weight 0)', () => {
    const report = detectAiGeneratedContent({
      file: makeFileInfo({ name: 'article-photo.jpg' }),
      image: {
        width: 800,
        height: 600,
        megapixels: '0.5 MP',
        aspectRatio: '4:3',
        colorSpace: 'sRGB',
        bitDepth: '8',
        dpiX: 72,
        dpiY: 72,
        orientation: null,
        hasAlpha: false,
        frameCount: 1,
        exif: null,
        iptc: { Caption: 'Conference demo showing Midjourney and ChatGPT slides' },
        xmp: null,
        iccProfile: null,
      },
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
      sampleBuffer: Buffer.from('...random bytes containing Stable Diffusion string...'),
    });

    assert.equal(report.aiSignalsCount, 0);
    assert.equal(report.metadataVerdict, 'no_provenance_data');
    assert.equal(report.verdict, report.layers?.finalVerdict);
    const freeTextSig = report.signals.find((s) => s.id === 'info-free-text-mention');
    const rawByteSig = report.signals.find((s) => s.id === 'info-raw-byte-mention');
    assert.ok(freeTextSig && freeTextSig.direction === 'neutral' && freeTextSig.weight === 0);
    assert.ok(rawByteSig && rawByteSig.direction === 'neutral' && rawByteSig.weight === 0);
  });

  it('reports unsupported content analysis honestly for audio and source code', () => {
    const audioRep = detectAiGeneratedContent({
      file: makeFileInfo({ name: 'song.mp3', category: 'audio', mimeType: 'audio/mpeg' }),
      image: null, video: null, audio: null, document: null, gps: null,
      rawExifTool: null, xmpPacketXml: null, forensics: null, integrityReport: null,
      codeReport: null, binaryReport: null, archiveReport: null, extendedFormat: null,
    });
    assert.equal(audioRep.layers?.contentAnalysis.status, 'unsupported');
    assert.match(audioRep.layers?.contentAnalysis.label ?? '', /audio content analysis not supported/i);

    const codeRep = detectAiGeneratedContent({
      file: makeFileInfo({ name: 'app.ts', category: 'code', mimeType: 'text/plain' }),
      image: null, video: null, audio: null, document: null, gps: null,
      rawExifTool: null, xmpPacketXml: null, forensics: null, integrityReport: null,
      codeReport: null, binaryReport: null, archiveReport: null, extendedFormat: null,
    });
    assert.equal(codeRep.layers?.contentAnalysis.status, 'unsupported');
    assert.match(codeRep.layers?.contentAnalysis.label ?? '', /not performed/i);
  });

  it('redacts sensitive 3-layer fields across server/client JSON, CSV, and HTML exports', () => {
    const aiRep = detectAiGeneratedContent({
      file: makeFileInfo({ name: 'secret.jpg' }),
      image: null, video: null, audio: null, document: null, gps: null,
      rawExifTool: null, xmpPacketXml: null, forensics: null, integrityReport: null,
      codeReport: null, binaryReport: null, archiveReport: null, extendedFormat: null,
      c2paVerification: {
        present: true,
        cryptoStatus: 'verified',
        validationState: 'Trusted',
        signatureValid: true,
        trustedIssuer: true,
        hashesMatch: true,
        claimGenerator: 'SecretGenTool',
        issuer: 'SecretIssuerCA',
        signingTime: null,
        signingAlgorithm: 'es256',
        manifestCount: 1,
        activeManifestLabel: 'm',
        actionsDetected: ['c2pa.created'],
        digitalSourceTypes: ['trainedAlgorithmicMedia'],
        softwareAgents: [],
        isAiDeclared: true,
        isCameraDeclared: false,
        failureCodes: [],
        successCodes: [],
        trustListDate: '2026-11-26',
        onlineChecksEnabled: false,
        note: 'Verified AI',
      },
    });
    const fakeResult = {
      id: 'MS-TEST',
      inspectedAt: new Date().toISOString(),
      processingMs: 10,
      category: 'image',
      file: makeFileInfo({ name: 'secret.jpg' }),
      image: null, video: null, audio: null, document: null, gps: null,
      privacy: { hasSensitiveData: false, riskLevel: 'none', findings: [] },
      insights: [],
      integrity: { level: 'clean', label: 'ok', summary: 'ok' },
      conflicts: [],
      timeline: [],
      structure: { hexPreview: '', asciiPreview: '', printableStrings: [], byteEntropy: 0, fileHeaderHex: '', magicSignature: '' },
      sections: [],
      rawExifTool: null,
      rawExifToolInterpreted: null,
      tools: [],
      assets: { thumbnailDataUrl: null, embeddedThumbDataUrl: null, embeddedThumbDimensions: null, previewDataUrl: null, coverArtDataUrl: null, xmpPacketXml: null, makerNotePresent: false },
      thumbnailDataUrl: null,
      serverDeletedFile: true,
      analysisMode: 'full',
      aiDetection: aiRep,
    } as unknown as InspectionResult;

    const srvRedacted = JSON.stringify(redactReportFully(fakeResult, true));
    assert.equal(srvRedacted.includes('SecretIssuerCA'), false);
    assert.equal(srvRedacted.includes('SecretGenTool'), false);

    const cliRedacted = buildJsonExportPayload(fakeResult, true);
    assert.equal(cliRedacted.includes('SecretIssuerCA'), false);
    assert.equal(cliRedacted.includes('SecretGenTool'), false);

    const csv = buildCsvExportPayload(fakeResult, true, 'interpreted');
    assert.match(csv, /AI Detection \(3-Layer\)/);
    assert.equal(csv.includes('SecretIssuerCA'), false);

    const html = buildHtmlExportPayload(fakeResult, true, 'interpreted');
    assert.match(html, /3-Layer Model/);
    assert.equal(html.includes('SecretIssuerCA'), false);
  });

  it('exposes detectorMode, model metadata, c2paLibraryVersion, and trustListDate on /api/health', async () => {
    const app = createApiApp();
    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const addr = server.address();
    assert.ok(addr && typeof addr === 'object');
    try {
      const res = await fetch(`http://127.0.0.1:${addr.port}/api/health`);
      assert.equal(res.status, 200);
      const body = (await res.json()) as Record<string, unknown>;
      assert.ok(typeof body.detectorMode === 'string');
      assert.ok(typeof body.modelName === 'string' && body.modelName.length > 0);
      assert.ok(typeof body.modelVersion === 'string' && body.modelVersion.length > 0);
      assert.ok(typeof body.modelChecksum === 'string' && /^[a-f0-9]{64}$/.test(body.modelChecksum));
      assert.ok(typeof body.c2paLibraryVersion === 'string' && body.c2paLibraryVersion.length > 0);
      assert.ok(typeof body.trustListDate === 'string' && body.trustListDate.length > 0);
      // Honest health: must report "onnx" only when model file exists, otherwise "unavailable"
      assert.equal(body.detectorMode, body.modelFileExists ? 'onnx' : 'unavailable');
      if (body.trustmarkAvailable) {
        assert.ok(typeof body.trustmarkChecksum === 'string' && /^[a-f0-9]{64}$/.test(body.trustmarkChecksum));
      } else {
        assert.equal(body.trustmarkChecksum, null);
      }
      assert.equal(body.c2paOnlineVerifyDefault, false);
      assert.equal(body.synthIdLocalDecoder, false);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('defaults PIXEL_DETECTOR to onnx and C2PA_ONLINE_VERIFY to false while preserving overrides', () => {
    const def = loadConfig({});
    assert.equal(def.pixelDetector, 'onnx');
    assert.equal(def.c2paOnlineVerify, false);

    const disabled = loadConfig({ PIXEL_DETECTOR: 'none', C2PA_ONLINE_VERIFY: 'true' });
    assert.equal(disabled.pixelDetector, 'none');
    assert.equal(disabled.c2paOnlineVerify, true);
  });

  it('detects bundled Adobe Trustmark Q/BCH_5 watermark round-trip and rejects unwatermarked image', async (t) => {
    const modelDir = path.resolve(process.cwd(), 'server', 'assets', 'models', 'trustmark');
    const decoderExists = isTrustmarkAvailable();
    const encoderExists = fsSync.existsSync(path.join(modelDir, 'encoder_Q.onnx'));
    if (!decoderExists || !encoderExists) {
      t.skip('Trustmark decoder_Q.onnx/encoder_Q.onnx not present — run `npx tsx scripts/fetch-models.ts`.');
      return;
    }
    const cleanPng = path.join(tmpDir, 'tm_clean.png');
    const markedPng = path.join(tmpDir, 'tm_marked.png');
    const rawRgb = path.join(tmpDir, 'tm_marked.rgb');

    await execFileAsync('ffmpeg', [
      '-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=s=256x256:d=1', '-frames:v', '1', cleanPng,
    ]);
    const cleanBuf = await fs.readFile(cleanPng);
    const unwatermarkedRes = await checkTrustmarkWatermark(cleanBuf);
    assert.equal(unwatermarkedRes.status, 'not_detected');
    assert.match(unwatermarkedRes.decoder, /Trustmark/i);

    const tm = await Trustmark.newTrustmark({
      variant: 'Q',
      version: 'BCH_5',
      modelPath: modelDir,
      loadRemover: false,
    });
    const payload = '0010101011101100010110101010111011000101101010101110110001011';
    const encodedRaw = await tm.encode(cleanBuf, 0.95, payload);
    await fs.writeFile(rawRgb, encodedRaw);
    await execFileAsync('ffmpeg', [
      '-v', 'error', '-y', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-s', '256x256', '-i', rawRgb, markedPng,
    ]);
    const markedBuf = await fs.readFile(markedPng);
    const detectedRes = await checkTrustmarkWatermark(markedBuf);
    assert.equal(detectedRes.status, 'detected');
    assert.equal(detectedRes.payload, payload);
  });

  it('refuses to load Trustmark decoder when expected SHA-256 checksum mismatches', async () => {
    let modelDir: string | undefined;
    if (!isTrustmarkAvailable()) {
      modelDir = path.join(tmpDir, 'fake-trustmark');
      await fs.mkdir(modelDir, { recursive: true });
      await fs.writeFile(path.join(modelDir, 'decoder_Q.onnx'), Buffer.from('tampered-decoder'));
    }
    const res = await checkTrustmarkWatermark(Buffer.from('not-an-image'), {
      modelDir,
      expectedDecoderSha256: '0000000000000000000000000000000000000000000000000000000000000000',
    });
    assert.equal(res.status, 'not_checked');
    assert.match(res.note, /checksum mismatch/i);
  });

  it('moves online C2PA and Trustmark into checkedItems when enabled and keeps SynthID honestly in notCheckedItems', () => {
    const onlineC2pa: C2paVerificationResult = {
      present: false,
      cryptoStatus: 'absent',
      validationState: null,
      signatureValid: false,
      trustedIssuer: false,
      hashesMatch: false,
      claimGenerator: null,
      issuer: null,
      signingTime: null,
      signingAlgorithm: null,
      manifestCount: 0,
      activeManifestLabel: null,
      actionsDetected: [],
      digitalSourceTypes: [],
      softwareAgents: [],
      isAiDeclared: false,
      isCameraDeclared: false,
      failureCodes: [],
      successCodes: [],
      trustListDate: '2026-11-26',
      onlineChecksEnabled: true,
      note: 'No manifest.',
    };

    const report = detectAiGeneratedContent({
      file: makeFileInfo(),
      image: null, video: null, audio: null, document: null, gps: null,
      rawExifTool: null, xmpPacketXml: null, forensics: null, integrityReport: null,
      codeReport: null, binaryReport: null, archiveReport: null, extendedFormat: null,
      c2paVerification: onlineC2pa,
      imageClassifier: makeClassifier({
        watermark: {
          status: 'not_detected',
          decoder: 'Adobe Trustmark (Q / BCH_5)',
          payload: null,
          note: 'Not detected.',
        },
      }),
    });

    assert.ok(report.checkedItems.some((i) => /online OCSP/i.test(i)));
    assert.ok(report.checkedItems.some((i) => /Adobe Trustmark/i.test(i)));
    assert.ok(report.checkedItems.some((i) => /Local ONNX visual classifier/i.test(i)));
    assert.equal(report.notCheckedItems.some((i) => /online C2PA OCSP/i.test(i)), false);
    assert.equal(report.notCheckedItems.some((i) => /Adobe Trustmark/i.test(i)), false);
    assert.ok(report.notCheckedItems.some((i) => /SynthID/i.test(i)));
  });
});
