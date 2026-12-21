import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { promisify } from 'node:util';
import AdmZip from 'adm-zip';
import type {
  AiDetectionReport,
  AudioMetadata,
  DocumentMetadata,
  VideoMetadata,
} from '../../src/types/metadata';
import { scanCodeForAiStylometry, scoreAndBuildAiReport } from '../../src/utils/aiSignatures';
import { config } from '../config';
import { detectAiGeneratedContent } from './aiDetector';
import { analyzeAudioForensics } from './audioForensics';
import { detectFileTypeFromPath } from './fileType';
import {
  parseExifToolDurationSeconds,
  pickExifToolDeviceField,
  pickExifToolString,
  runInspectionPipeline,
} from './inspectPipeline';
import { extractVideoMetadata } from './videoMetadata';
import type { C2paVerificationResult } from './c2paVerifier';
import { analyzeCodeProvenance } from './codeProvenance';
import { analyzeDocumentForensics } from './documentForensics';
import {
  computeAuprc,
  computeAuroc,
  computeEce,
  computeFullMetrics,
  wilsonConfidenceInterval,
} from './evalMetrics';
import { type ImageClassifierOutput, verifyFileSha256 } from './onnxClassifier';
import { runPixelAnalysisFromPath, validateExternalDetectorUrl } from './pixelDetector';
import { REDACTED_LABEL, redactReportFully } from './privacy';
import { buildLayeredVerdict, FINAL_VERDICT_LABELS } from './verdictEngine';
import { analyzeVideoForensics } from './videoForensics';

const execFileAsync = promisify(execFile);

function makeBaseAiReport(overrides?: Partial<AiDetectionReport>): AiDetectionReport {
  return {
    verdict: 'no_provenance_data',
    verdictLabel: 'No provenance metadata present',
    confidence: 'none',
    score: null,
    scoreLabel: 'Metadata Evidence',
    scoreTooltip: 'Metadata only',
    detectedTool: null,
    detectedFamily: null,
    aiSignalsCount: 0,
    humanSignalsCount: 0,
    weakSignalsCount: 0,
    c2paStatus: 'none',
    signals: [],
    summary: 'No provenance signals found.',
    methodologyNote: 'Test baseline report.',
    checkedItems: ['EXIF', 'XMP'],
    notCheckedItems: [],
    failureReasons: [],
    analyzedScope: 'test',
    ...overrides,
  };
}

function makeC2pa(overrides?: Partial<C2paVerificationResult>): C2paVerificationResult {
  return {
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
    isAiEditDeclared: false,
    isCameraDeclared: false,
    failureCodes: [],
    successCodes: [],
    trustListDate: '2026-11-26T01:19:43Z',
    onlineChecksEnabled: false,
    note: 'No C2PA manifest found.',
    ...overrides,
  };
}

function makeClassifier(overrides?: Partial<ImageClassifierOutput>): ImageClassifierOutput {
  return {
    available: true,
    status: 'ok',
    modelName: 'TestViT',
    modelVersion: '1.0',
    modelSha256: 'abc',
    modelLicense: 'MIT',
    samplingMode: 'full-crop-384',
    rawLogit: 2.5,
    rawProbability: 0.94,
    calibratedProbability: 0.89,
    temperature: 1.5,
    calibrationMethod: 'temperature',
    uncertainBand: [0.35, 0.65],
    band: 'likely_ai',
    advisoryOnly: false,
    advisoryReason: null,
    tileResults: [],
    watermark: { status: 'not_detected', decoder: 'trustmark', payload: null, note: 'none' },
    evalSummary: null,
    limits: [],
    note: 'High calibrated probability.',
    ...overrides,
  };
}

async function createTempDirInUploads(prefix: string): Promise<string> {
  await fs.mkdir(config.uploadDir, { recursive: true });
  return fs.mkdtemp(path.join(config.uploadDir, prefix));
}

describe('Universal 7-state verdict & evidence fusion engine', () => {
  it('assigns ai_verified_provenance for verified C2PA declaring full AI generation', () => {
    const layers = buildLayeredVerdict({
      category: 'image',
      baseReport: makeBaseAiReport({ verdict: 'ai_markers_found', aiSignalsCount: 1 }),
      c2paVerification: makeC2pa({
        present: true,
        cryptoStatus: 'verified',
        validationState: 'Trusted',
        signatureValid: true,
        trustedIssuer: true,
        hashesMatch: true,
        claimGenerator: 'ExampleGen 1.0',
        issuer: 'Trusted CA',
        isAiDeclared: true,
        note: 'Verified AI manifest',
      }),
    });

    assert.equal(layers.finalVerdict, 'ai_verified_provenance');
    assert.equal(layers.evidenceFusion?.provenanceStatus, 'verified_ai');
    assert.equal(layers.evidenceFusion?.evidenceStrength, 'cryptographic');
    assert.equal(layers.evidenceFusion?.domains.length, 7);
  });

  it('assigns ai_manipulated for verified C2PA declaring AI-assisted edit', () => {
    const layers = buildLayeredVerdict({
      category: 'image',
      baseReport: makeBaseAiReport(),
      c2paVerification: makeC2pa({
        present: true,
        cryptoStatus: 'verified',
        validationState: 'Trusted',
        signatureValid: true,
        trustedIssuer: true,
        hashesMatch: true,
        claimGenerator: 'Editor AI Fill',
        issuer: 'Trusted CA',
        isAiDeclared: false,
        isAiEditDeclared: true,
        note: 'Verified AI edit manifest',
      }),
    });

    assert.equal(layers.finalVerdict, 'ai_manipulated');
    assert.equal(layers.evidenceFusion?.provenanceStatus, 'verified_ai_edit');
    assert.equal(layers.confidence, 'high');
  });

  it('assigns human_origin_evidence for verified camera C2PA with no conflicting AI signal', () => {
    const layers = buildLayeredVerdict({
      category: 'image',
      baseReport: makeBaseAiReport({ verdict: 'camera_markers_found', humanSignalsCount: 2 }),
      c2paVerification: makeC2pa({
        present: true,
        cryptoStatus: 'verified',
        validationState: 'Trusted',
        signatureValid: true,
        trustedIssuer: true,
        hashesMatch: true,
        claimGenerator: 'Camera Corp',
        issuer: 'Camera CA',
        isCameraDeclared: true,
        note: 'Verified camera capture',
      }),
    });

    assert.equal(layers.finalVerdict, 'human_origin_evidence');
    assert.equal(layers.evidenceFusion?.provenanceStatus, 'verified_camera');
    assert.equal(layers.hasConflict, false);
  });

  it('assigns likely_ai_classifier when calibrated non-advisory classifier exceeds threshold', () => {
    const layers = buildLayeredVerdict({
      category: 'image',
      baseReport: makeBaseAiReport(),
      c2paVerification: makeC2pa(),
      imageClassifier: makeClassifier({ calibratedProbability: 0.89, advisoryOnly: false }),
    });

    assert.equal(layers.finalVerdict, 'likely_ai_classifier');
    assert.equal(layers.evidenceFusion?.evidenceStrength, 'probabilistic');
    assert.equal(layers.evidenceFusion?.modelProbability, 0.89);
  });

  it('keeps advisory-only high classifier probability in inconclusive state', () => {
    const layers = buildLayeredVerdict({
      category: 'image',
      baseReport: makeBaseAiReport(),
      c2paVerification: makeC2pa(),
      imageClassifier: makeClassifier({
        calibratedProbability: 0.91,
        advisoryOnly: true,
        advisoryReason: 'Sample size below threshold',
      }),
    });

    assert.equal(layers.finalVerdict, 'inconclusive');
  });

  it('flags conflict when verified camera C2PA disagrees with high AI classifier score', () => {
    const layers = buildLayeredVerdict({
      category: 'image',
      baseReport: makeBaseAiReport(),
      c2paVerification: makeC2pa({
        present: true,
        cryptoStatus: 'verified',
        validationState: 'Trusted',
        signatureValid: true,
        trustedIssuer: true,
        hashesMatch: true,
        isCameraDeclared: true,
        claimGenerator: 'Camera Corp',
      }),
      imageClassifier: makeClassifier({
        calibratedProbability: 0.86,
        advisoryOnly: false,
      }),
    });

    assert.equal(layers.finalVerdict, 'inconclusive');
    assert.equal(layers.hasConflict, true);
    assert.ok((layers.evidenceFusion?.disagreements.length ?? 0) > 0);
  });

  it('preserves exact no_ai_evidence wording and assigns unsupported for audio/code', () => {
    const imgLayers = buildLayeredVerdict({
      category: 'image',
      baseReport: makeBaseAiReport(),
      c2paVerification: makeC2pa(),
    });
    assert.equal(imgLayers.finalVerdict, 'no_ai_evidence');
    assert.equal(
      FINAL_VERDICT_LABELS.no_ai_evidence,
      'No AI evidence found (this is NOT proof of authenticity)'
    );

    const audioLayers = buildLayeredVerdict({
      category: 'audio',
      baseReport: makeBaseAiReport(),
    });
    assert.equal(audioLayers.finalVerdict, 'unsupported');

    const codeLayers = buildLayeredVerdict({
      category: 'code',
      baseReport: makeBaseAiReport(),
    });
    assert.equal(codeLayers.finalVerdict, 'unsupported');
  });
});

describe('evalMetrics statistical math', () => {
  it('computes accurate Wilson 95% CI, AUROC, AUPRC, ECE, and confusion matrix', () => {
    const ciZero = wilsonConfidenceInterval(0, 10);
    assert.ok(ciZero);
    assert.equal(ciZero.low, 0);
    assert.ok(ciZero.high > 0.25 && ciZero.high < 0.35);

    const perfect = [
      { y: 0 as const, calibratedProb: 0.05, band: 'no_ai_evidence' as const },
      { y: 0 as const, calibratedProb: 0.1, band: 'no_ai_evidence' as const },
      { y: 1 as const, calibratedProb: 0.9, band: 'likely_ai' as const },
      { y: 1 as const, calibratedProb: 0.95, band: 'likely_ai' as const },
    ];
    assert.equal(computeAuroc(perfect), 1);
    assert.equal(computeAuprc(perfect), 1);
    assert.ok((computeEce(perfect) ?? 1) < 0.1);

    const metrics = computeFullMetrics([
      { y: 0, calibratedProb: 0.1, band: 'no_ai_evidence' }, // TN
      { y: 0, calibratedProb: 0.7, band: 'likely_ai' }, // FP
      { y: 1, calibratedProb: 0.2, band: 'no_ai_evidence' }, // FN
      { y: 1, calibratedProb: 0.9, band: 'likely_ai' }, // TP
    ]);
    assert.equal(metrics.tpBand, 1);
    assert.equal(metrics.tnBand, 1);
    assert.equal(metrics.fpBand, 1);
    assert.equal(metrics.fnBand, 1);
    assert.equal(metrics.precisionAtBand, 0.5);
    assert.equal(metrics.recallAtBand, 0.5);
    assert.equal(metrics.specificityAtBand, 0.5);
    assert.equal(metrics.fprReal, 0.5);
    assert.equal(metrics.fnrAi, 0.5);
    assert.equal(metrics.f1AtBand, 0.5);
    assert.equal(metrics.accuracyAtBand, 0.5);
  });
});

describe('SSRF guard & extended image forensics', () => {
  it('blocks loopback, private, metadata, and userinfo URLs', () => {
    assert.equal(validateExternalDetectorUrl('http://127.0.0.1:8080/detect'), null);
    assert.equal(validateExternalDetectorUrl('http://localhost:3000/detect'), null);
    assert.equal(validateExternalDetectorUrl('http://169.254.169.254/latest/meta-data'), null);
    assert.equal(validateExternalDetectorUrl('http://10.0.0.5/detect'), null);
    assert.equal(validateExternalDetectorUrl('http://192.168.1.10/detect'), null);
    assert.equal(validateExternalDetectorUrl('https://user:pass@example.com/detect'), null);
    assert.equal(validateExternalDetectorUrl('file:///etc/passwd'), null);
    assert.ok(validateExternalDetectorUrl('https://detector.example.com/v1/analyze'));
  });

  it('computes extended FFT, resampling, chroma noise, and texture entropy indicators on PNG/JPEG/BMP', async () => {
    const tmp = await createTempDirInUploads('ext-img-');
    try {
      const jpgPath = path.join(tmp, 'sample.jpg');
      const pngPath = path.join(tmp, 'sample.png');
      const bmpPath = path.join(tmp, 'sample.bmp');
      await execFileAsync('ffmpeg', [
        '-y',
        '-f',
        'lavfi',
        '-i',
        'testsrc=size=160x160:rate=1',
        '-frames:v',
        '1',
        jpgPath,
      ]);
      await execFileAsync('ffmpeg', ['-y', '-i', jpgPath, pngPath]);
      await execFileAsync('ffmpeg', ['-y', '-i', jpgPath, bmpPath]);

      const jpgSize = (await fs.stat(jpgPath)).size;
      const pngSize = (await fs.stat(pngPath)).size;
      const bmpSize = (await fs.stat(bmpPath)).size;

      const jpgRes = await runPixelAnalysisFromPath(jpgPath, 'image/jpeg', jpgSize);
      assert.ok(jpgRes);
      assert.equal(jpgRes.status, 'ok');
      assert.equal(typeof jpgRes.indicators.radialSpectralSlope, 'number');
      assert.equal(typeof jpgRes.indicators.frequencyHighLowRatio, 'number');
      assert.equal(typeof jpgRes.indicators.resamplingPeriodicityScore, 'number');
      assert.equal(typeof jpgRes.indicators.chromaNoiseConsistency, 'number');
      assert.equal(typeof jpgRes.indicators.textureEntropyVariance, 'number');

      const pngRes = await runPixelAnalysisFromPath(pngPath, 'image/png', pngSize);
      assert.ok(pngRes);
      assert.equal(pngRes.status, 'ok');
      const bmpRes = await runPixelAnalysisFromPath(bmpPath, 'image/bmp', bmpSize);
      assert.ok(bmpRes);
      assert.equal(bmpRes.status, 'ok');
    } finally {
      await fs.rm(tmp, { recursive: true, force: true });
    }
  });
});

describe('Video, Audio, Document, and Code Forensics', () => {
  it('analyzes multiple frames and A/V sync on a generated MP4', async () => {
    const tmp = await createTempDirInUploads('vid-test-');
    try {
      const mp4Path = path.join(tmp, 'clip.mp4');
      await execFileAsync('ffmpeg', [
        '-y',
        '-f',
        'lavfi',
        '-i',
        'testsrc=size=160x120:rate=10:duration=2',
        '-f',
        'lavfi',
        '-i',
        'sine=frequency=440:duration=2',
        '-c:v',
        'libx264',
        '-pix_fmt',
        'yuv420p',
        '-c:a',
        'aac',
        '-shortest',
        mp4Path,
      ]);

      const meta: VideoMetadata = {
        containerFormat: 'mp4',
        containerLongName: 'QuickTime / MOV',
        durationSeconds: 2,
        durationFormatted: '0:02',
        width: 160,
        height: 120,
        resolution: '160×120',
        aspectRatio: '4:3',
        frameRate: 10,
        frameRateFormatted: '10 fps',
        videoCodec: 'h264',
        videoCodecLong: 'H.264',
        videoProfile: 'High',
        pixelFormat: 'yuv420p',
        colorSpace: null,
        bitrateBps: null,
        bitrateFormatted: null,
        videoBitrateFormatted: null,
        audioCodec: 'aac',
        audioCodecLong: 'AAC',
        audioChannels: 1,
        audioChannelLayout: 'mono',
        audioSampleRateHz: 44100,
        audioSampleRateFormatted: '44.1 kHz',
        audioBitrateFormatted: null,
        streamCount: 2,
        creationDate: null,
        rotation: null,
        encoder: 'Lavf',
        deviceMake: null,
        deviceModel: null,
        locationRaw: null,
        tags: null,
      };
      const { videoForensics } = await analyzeVideoForensics(mp4Path, meta, {
        maxFrames: 4,
        runOnnx: false,
      });
      assert.equal(videoForensics.status, 'partial');
      assert.ok(videoForensics.framesAnalyzed >= 2);
      assert.equal(videoForensics.avSync.hasAudioStream, true);
      assert.equal(videoForensics.avSync.status, 'aligned');
    } finally {
      await fs.rm(tmp, { recursive: true, force: true });
    }
  });

  it('analyzes multi-segment audio FFT and reports neural speech/music as unsupported', async () => {
    const tmp = await createTempDirInUploads('aud-test-');
    try {
      const wavPath = path.join(tmp, 'tone.wav');
      await execFileAsync('ffmpeg', [
        '-y',
        '-f',
        'lavfi',
        '-i',
        'sine=frequency=1000:duration=3',
        '-ar',
        '16000',
        '-ac',
        '1',
        wavPath,
      ]);
      const meta: AudioMetadata = {
        container: 'wav',
        codec: 'pcm_s16le',
        codecProfile: null,
        lossless: true,
        durationSeconds: 3,
        durationFormatted: '0:03',
        bitrateBps: 256000,
        bitrateFormatted: '256 kbps',
        sampleRateHz: 16000,
        sampleRateFormatted: '16 kHz',
        bitsPerSample: 16,
        channels: 1,
        tagTypes: [],
        title: null,
        artist: null,
        album: null,
        albumArtist: null,
        year: null,
        track: null,
        genre: null,
        composer: null,
        comment: null,
        encoder: null,
        copyright: null,
        bpm: null,
        coverArtMime: null,
        coverArtSizeBytes: null,
        tags: null,
      };
      const report = await analyzeAudioForensics(wavPath, meta);
      assert.equal(report.status, 'ok');
      assert.ok(report.segmentsAnalyzed >= 2);
      assert.equal(report.neuralClassification.syntheticSpeechStatus, 'unsupported');
      assert.equal(report.neuralClassification.voiceCloningStatus, 'unsupported');
      assert.equal(report.neuralClassification.aiMusicStatus, 'unsupported');
      const firstSeg = report.segments[0];
      assert.ok(firstSeg.spectralCentroidHz > 800 && firstSeg.spectralCentroidHz < 1300);
    } finally {
      await fs.rm(tmp, { recursive: true, force: true });
    }
  });

  it('extracts and scans embedded JPEG inside a DOCX archive and reports honest OCR status', async () => {
    const tmp = await createTempDirInUploads('doc-test-');
    try {
      const jpgPath = path.join(tmp, 'embed.jpg');
      await execFileAsync('ffmpeg', [
        '-y',
        '-f',
        'lavfi',
        '-i',
        'testsrc=size=160x160:rate=1',
        '-frames:v',
        '1',
        jpgPath,
      ]);
      const jpgBuf = await fs.readFile(jpgPath);

      const zip = new AdmZip();
      zip.addFile('[Content_Types].xml', Buffer.from('<Types></Types>'));
      zip.addFile('word/media/image1.jpg', jpgBuf);
      zip.addFile(
        'word/comments.xml',
        Buffer.from('<w:comments><w:comment w:author="Alice Reviewer"/></w:comments>')
      );
      zip.addFile(
        'word/_rels/document.xml.rels',
        Buffer.from(
          '<Relationships><Relationship Target="https://example.org/ref" TargetMode="External"/></Relationships>'
        )
      );
      const docxPath = path.join(tmp, 'sample.docx');
      zip.writeZip(docxPath);

      const docMeta: DocumentMetadata = {
        docType: 'docx',
        title: 'Test Doc',
        author: null,
        subject: null,
        keywords: null,
        creator: null,
        producer: null,
        lastModifiedBy: null,
        company: null,
        template: null,
        revision: '1',
        totalEditTimeMinutes: null,
        creationDate: null,
        modificationDate: null,
        pageCount: 1,
        wordCount: 10,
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
        hasComments: true,
        commentCount: 1,
        hasMacros: false,
        properties: null,
      };
      const extended = await analyzeDocumentForensics(docxPath, docMeta, { runOnnx: false });
      assert.equal(extended.embeddedImagesFound, 1);
      assert.equal(extended.embeddedImagesScanned, 1);
      assert.equal(extended.embeddedImages[0].entryName, 'word/media/image1.jpg');
      assert.equal(extended.structure.commentAuthors.includes('Alice Reviewer'), true);
      assert.equal(extended.structure.externalLinksCount, 1);
      assert.equal(extended.textAiDetection.status, 'unsupported');
      assert.ok(extended.ocr.status === 'available_not_run' || extended.ocr.status === 'unsupported');
    } finally {
      await fs.rm(tmp, { recursive: true, force: true });
    }
  });

  it('keeps code stylometry strictly neutral while detecting explicit provenance markers', () => {
    const styleOnly = `
// 1. Initialize variables
// 2. Process data
// TODO: your code here
function greet(name: string) {
  return \`Hello, \${name}\`;
}
`;
    const styleSignals = scanCodeForAiStylometry(styleOnly);
    assert.ok(styleSignals.every((s) => s.direction === 'neutral' && s.weight === 0));

    const explicit = `// @generated by protoc-gen-ts
// Generated by OpenAI Codex
// Co-authored-by: Copilot <copilot@users.noreply.github.com>
export const x = 1;
`;
    const prov = analyzeCodeProvenance(explicit, '.cursorrules', null);
    assert.equal(prov.hasGeneratedMarkers, true);
    assert.equal(prov.hasExplicitAiAttribution, true);
    assert.ok(prov.findings.some((f) => f.kind === 'generated_marker'));
    assert.ok(prov.findings.some((f) => f.kind === 'ai_attribution'));
    assert.ok(prov.findings.some((f) => f.kind === 'git_trailer'));
    assert.ok(prov.findings.some((f) => f.kind === 'editor_config'));
  });
});

describe('ONNX checksum verification & privacy redaction', () => {
  it('detects missing model files and checksum mismatches cleanly', async () => {
    await assert.rejects(
      verifyFileSha256(path.join(os.tmpdir(), 'does-not-exist-metascope.onnx'), 'abc')
    );

    const tmpFile = path.join(os.tmpdir(), `ms-sha-test-${Date.now()}.bin`);
    await fs.writeFile(tmpFile, 'hello world');
    try {
      const mismatch = await verifyFileSha256(
        tmpFile,
        '0000000000000000000000000000000000000000000000000000000000000000'
      );
      assert.equal(mismatch.ok, false);
      assert.match(mismatch.actualSha256, /^[a-f0-9]{64}$/);
    } finally {
      await fs.rm(tmpFile, { force: true });
    }
  });

  it('redacts sensitive fields in new evidenceFusion and multimodal forensics objects', () => {
    const layers = buildLayeredVerdict({
      category: 'document',
      baseReport: makeBaseAiReport(),
      c2paVerification: makeC2pa({
        present: true,
        cryptoStatus: 'verified',
        validationState: 'Trusted',
        signatureValid: true,
        trustedIssuer: true,
        hashesMatch: true,
        issuer: 'Secret Issuer CA',
        claimGenerator: 'Private Generator Tool',
        isAiDeclared: true,
      }),
    });

    const report: any = {
      id: 'rep-1',
      file: {
        name: 'doc.docx',
        mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        sizeBytes: 100,
        sizeFormatted: '100 B',
        sha256: 'abc',
      },
      category: 'document',
      sections: [],
      gps: null,
      timeline: [],
      conflicts: [],
      insights: [],
      tools: [],
      integrity: { level: 'clean', label: 'Clean', score: 100, notes: [] },
      privacy: { hasSensitiveData: false, riskLevel: 'none', findings: [] },
      structure: { hexPreview: '', asciiPreview: '', printableStrings: [], sizeBytes: 100 },
      assets: {
        thumbnailDataUrl: null,
        embeddedThumbDataUrl: null,
        previewDataUrl: null,
        coverArtDataUrl: null,
        xmpPacketXml: null,
        makerNotePresent: false,
      },
      rawExifTool: null,
      rawExifToolInterpreted: null,
      aiDetection: { ...makeBaseAiReport(), layers },
      videoForensics: {
        status: 'ok',
        durationSeconds: 2,
        framesAnalyzed: 2,
        samplingStrategy: 'uniform_fallback',
        sceneChangesDetected: 0,
        sceneChangeTimestamps: [],
        frames: [],
        temporalConsistency: {
          scoreVariance: null,
          maxAdjacentScoreJump: null,
          lumaFlickerStd: null,
          noiseStdAcrossFrames: null,
          assessment: 'consistent',
          note: '',
        },
        avSync: {
          videoDurationSec: 2,
          audioDurationSec: null,
          videoStartSec: 0,
          audioStartSec: null,
          durationDriftSec: null,
          startTimeOffsetSec: null,
          hasAudioStream: false,
          status: 'no_audio',
          note: '',
        },
        suspiciousIntervals: [],
        watermarkStatus: { status: 'not_checked', decoder: 'none', note: '' },
        encoderSummary: {
          encoder: 'SecretCamEncoder 2.1',
          videoCodec: 'h264',
          audioCodec: null,
          frameRate: 30,
          resolution: '1920x1080',
        },
        modelAvailable: false,
        modelName: null,
        limits: [],
        note: '',
      },
      documentForensics: {
        docType: 'docx',
        embeddedImagesFound: 1,
        embeddedImagesScanned: 1,
        embeddedImages: [
          {
            entryName: 'word/media/secret_photo.jpg',
            sizeBytes: 1000,
            mimeType: 'image/jpeg',
            c2paStatus: 'verified',
            c2paClaimGenerator: 'Private Tool',
            c2paIsAiDeclared: true,
            classifierStatus: 'unavailable',
            calibratedProbability: null,
            band: null,
            pixelAnomalyScore: null,
            watermarkStatus: 'not_checked',
            note: '',
          },
        ],
        structure: {
          fontCount: 1,
          fontsSample: ['Arial'],
          externalLinksCount: 1,
          externalLinksSample: ['https://internal.corp/secret'],
          revisionCount: 2,
          commentAuthors: ['Jane Secret'],
          hasTrackedChanges: false,
          hasMacros: false,
          xmlAnomalies: [],
        },
        ocr: { available: false, engine: null, status: 'unsupported', note: '' },
        textAiDetection: { status: 'unsupported', note: '' },
        limits: [],
        note: '',
      },
      codeProvenance: {
        hasGeneratedMarkers: true,
        hasExplicitAiAttribution: false,
        findings: [
          {
            id: '1',
            kind: 'generated_marker',
            label: 'Generated',
            line: 1,
            detail: 'marker',
            evidence: '// @generated by internal-secret-gen',
          },
        ],
        styleNotice: 'Style neutral.',
        limits: [],
      },
    };

    const redacted = redactReportFully(report, true);
    assert.equal(redacted.videoForensics?.encoderSummary.encoder, REDACTED_LABEL);
    assert.equal(redacted.documentForensics?.structure.commentAuthors[0], REDACTED_LABEL);
    assert.equal(redacted.documentForensics?.structure.externalLinksSample[0], REDACTED_LABEL);
    assert.equal(redacted.documentForensics?.embeddedImages[0].entryName, 'embedded-image-1');
    assert.equal(redacted.documentForensics?.embeddedImages[0].c2paClaimGenerator, REDACTED_LABEL);
    assert.equal(redacted.codeProvenance?.findings[0].evidence, REDACTED_LABEL);
  });
});

describe('Modular classifier registry, Git repo provenance, and video/doc upgrades', () => {
  it('registers CommunityForensics as primary installed classifier and catalogs comparative options', async () => {
    const { getPrimaryImageClassifier, listRegisteredImageClassifiers } = await import(
      './classifiers/registry'
    );
    const primary = getPrimaryImageClassifier();
    assert.equal(primary.descriptor.id, 'community-forensics-vit-s-int8');
    assert.equal(primary.isAvailable(), true);
    const list = listRegisteredImageClassifiers();
    assert.ok(list.some((d) => d.id === 'community-forensics-vit-s-int8' && d.status === 'installed'));
    assert.ok(list.some((d) => d.id === 'capcheck-vit-cifake-int8' && d.recommendedRole === 'comparative_benchmark'));
  });

  it('ingests bounded Git commit history and AI attribution trailers from a real temp repo', async () => {
    const { analyzeGitRepositoryProvenance } = await import('./codeProvenance');
    const repoDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ms-git-prov-'));
    try {
      await execFileAsync('git', ['init', repoDir]);
      await execFileAsync('git', ['-C', repoDir, 'config', 'user.name', 'Test Dev']);
      await execFileAsync('git', ['-C', repoDir, 'config', 'user.email', 'dev@example.com']);
      await fs.writeFile(path.join(repoDir, '.cursorrules'), 'use strict ts\n');
      await fs.writeFile(path.join(repoDir, 'index.ts'), 'export const a = 1;\n');
      await execFileAsync('git', ['-C', repoDir, 'add', '.']);
      await execFileAsync('git', [
        '-C',
        repoDir,
        'commit',
        '-m',
        'Add index\n\nCo-authored-by: Copilot <copilot@users.noreply.github.com>',
      ]);

      const report = await analyzeGitRepositoryProvenance(repoDir, { maxCommits: 10 });
      assert.equal(report.available, true);
      assert.equal(report.commitsInspected, 1);
      assert.equal(report.aiTrailerCommits, 1);
      assert.equal(report.aiConfigFilesPresent.includes('.cursorrules'), true);
      assert.equal(report.commits[0].trailers[0].isAiRelated, true);
    } finally {
      await fs.rm(repoDir, { recursive: true, force: true });
    }
  });

  it('reports isDedicatedVideoModel=false and aiGeneratedVsEditedAssessment on video analysis', async () => {
    const tmp = await createTempDirInUploads('vid-meta-');
    try {
      const mp4Path = path.join(tmp, 'clip.mp4');
      await execFileAsync('ffmpeg', [
        '-y', '-f', 'lavfi', '-i', 'testsrc=size=128x128:rate=5:duration=1',
        '-c:v', 'libx264', '-pix_fmt', 'yuv420p', mp4Path,
      ]);
      const { videoForensics } = await analyzeVideoForensics(mp4Path, null, {
        maxFrames: 12,
        runOnnx: false,
      });
      assert.equal(videoForensics.isDedicatedVideoModel, false);
      assert.equal(videoForensics.maxFrameBudget, 12);
      assert.ok(videoForensics.aiGeneratedVsEditedAssessment);
      assert.equal(videoForensics.aiGeneratedVsEditedAssessment.assessment, 'insufficient_evidence');
    } finally {
      await fs.rm(tmp, { recursive: true, force: true });
    }
  });

  it('runs real capcheck ONNX comparative inference and enforces SHA-256 verification', async (t) => {
    const { getImageClassifier } = await import('./classifiers/registry');
    const adapter = getImageClassifier('capcheck-vit-cifake-int8');
    assert.ok(adapter);
    if (!adapter.isAvailable()) {
      t.skip('capcheck-vit-cifake-int8.onnx not installed — run `npx tsx scripts/fetch-models.ts --include-comparative`.');
      return;
    }
    const sampleBuf = await fs.readFile(path.resolve('eval/dataset/real/1_2909_vallon_moy_res.jpg'));
    const okOut = await adapter.classify(sampleBuf, { checkWatermark: false, timeoutMs: 25_000 });
    assert.equal(okOut.status, 'ok');
    assert.ok(okOut.rawProbability !== null && okOut.rawProbability >= 0 && okOut.rawProbability <= 1);
    assert.equal(okOut.modelSha256, '08b349f1b535f2f0cc2a8610bbf57c27593a0364e78b6c91205c0ff2bf29d714');

    const badOut = await adapter.classify(sampleBuf, {
      expectedSha256: '0000000000000000000000000000000000000000000000000000000000000000',
    });
    assert.equal(badOut.status, 'checksum_mismatch');
  });

  it('rejects unknown labels, unverified licenses, non-URL sources, and cross-split leakage in dataset builder', async () => {
    const { verifyManifest } = await import('../../scripts/build-eval-dataset');
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'ms-manifest-'));
    try {
      const sampleFile = path.resolve('eval/dataset/real/1_2909_vallon_moy_res.jpg');
      const badManifest = path.join(tmp, 'bad.json');
      await fs.writeFile(
        badManifest,
        JSON.stringify([
          {
            id: 'a',
            originalSourceId: 'same-src',
            path: path.relative(process.cwd(), sampleFile),
            label: 'maybe',
            generator: 'cam',
            source: 'not-a-url',
            license: 'UNVERIFIED_LOCAL',
            split: 'calibration',
            sha256: '686d2ebf17a30ad95e67986044911ad89507cc850954427320ba63f1865d9b64',
          },
          {
            id: 'b',
            originalSourceId: 'same-src',
            path: path.relative(process.cwd(), sampleFile),
            label: 'real',
            generator: 'cam',
            source: 'https://example.com/photo.jpg',
            license: 'CC BY 4.0',
            split: 'test',
            sha256: '686d2ebf17a30ad95e67986044911ad89507cc850954427320ba63f1865d9b64',
          },
        ])
      );
      const res = verifyManifest(badManifest, { targetCount: 1000 });
      assert.equal(res.ok, false);
      assert.equal(res.targetMet, false);
      assert.equal(res.unknownLabelCount, 1);
      assert.equal(res.unverifiedLicenseCount, 1);
      assert.equal(res.unverifiedSourceCount, 1);
      assert.equal(res.crossSplitSourceLeaks.length, 1);
      assert.equal(res.crossSplitHashLeaks.length, 1);
    } finally {
      await fs.rm(tmp, { recursive: true, force: true });
    }
  });

  it('distinguishes static vs flickering videos via video-level temporal metrics separate from image classifier', async () => {
    const tmp = await createTempDirInUploads('vid-temp-');
    try {
      const staticPath = path.join(tmp, 'static.mp4');
      const flickerPath = path.join(tmp, 'flicker.mp4');
      await execFileAsync('ffmpeg', [
        '-y', '-f', 'lavfi', '-i', 'color=c=gray:size=128x128:rate=10:duration=2',
        '-c:v', 'libx264', '-pix_fmt', 'yuv420p', staticPath,
      ]);
      // Alternating black/white frames at 0.5s intervals (distinct from image classifier scores)
      await execFileAsync('ffmpeg', [
        '-y', '-f', 'lavfi',
        '-i', "color=c=black:size=128x128:rate=10:duration=2",
        '-vf', "eq=brightness=0.8:enable='lt(mod(t,1.0),0.5)'",
        '-c:v', 'libx264', '-pix_fmt', 'yuv420p', flickerPath,
      ]);

      const staticRes = await analyzeVideoForensics(staticPath, { durationSeconds: 2 } as any, {
        maxFrames: 6,
        runOnnx: false,
      });
      assert.equal(staticRes.videoForensics.modelAvailable, false);
      assert.ok((staticRes.videoForensics.temporalConsistency.freezeFramePairs ?? 0) >= 1);
      assert.ok((staticRes.videoForensics.temporalConsistency.meanFrameAbsDiff ?? 99) < 0.5);
      assert.equal(staticRes.videoForensics.temporalConsistency.assessment, 'consistent');

      const flickerRes = await analyzeVideoForensics(flickerPath, { durationSeconds: 2 } as any, {
        maxFrames: 6,
        runOnnx: false,
      });
      assert.ok((flickerRes.videoForensics.temporalConsistency.lumaFlickerStd ?? 0) > 10);
      assert.ok((flickerRes.videoForensics.temporalConsistency.meanFrameAbsDiff ?? 0) > 10);
    } finally {
      await fs.rm(tmp, { recursive: true, force: true });
    }
  });
});

describe('Targeted operational, policy UX, WebM duration & verdict consistency regressions', () => {
  it('returns a specific ALLOWED_CATEGORIES message when a disabled archive upload is blocked', async () => {
    const tmp = await createTempDirInUploads('policy-zip-');
    const prevAllowed = config.allowedCategories;
    const prevPolicy = config.uploadPolicy;
    try {
      const zipPath = path.join(tmp, 'sample.zip');
      const zip = new AdmZip();
      zip.addFile('hello.txt', Buffer.from('hello world'));
      zip.writeZip(zipPath);

      config.uploadPolicy = 'strict';
      config.allowedCategories = ['image', 'video', 'audio', 'document'];

      await assert.rejects(
        () =>
          runInspectionPipeline({
            tempPath: zipPath,
            originalName: 'sample.zip',
            declaredMimeType: 'application/zip',
          }),
        (err: unknown) => {
          assert.ok(err instanceof Error);
          assert.match(err.message, /ZIP\/archive uploads are disabled/i);
          assert.match(err.message, /ALLOWED_CATEGORIES/);
          assert.match(err.message, /archive/);
          return true;
        }
      );
    } finally {
      config.allowedCategories = prevAllowed;
      config.uploadPolicy = prevPolicy;
      await fs.rm(tmp, { recursive: true, force: true });
    }
  });

  it('accepts SVG as code/image (image/svg+xml) when either code or image is enabled', async () => {
    const tmp = await createTempDirInUploads('svg-type-');
    try {
      const svgPath = path.join(tmp, 'icon.svg');
      await fs.writeFile(
        svgPath,
        '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"><rect width="16" height="16"/></svg>',
        'utf8'
      );

      const whenImageOnly = await detectFileTypeFromPath(svgPath, {
        allowGeneric: false,
        allowCategories: new Set(['image']),
        originalName: 'icon.svg',
      });
      assert.ok(whenImageOnly);
      assert.equal(whenImageOnly.extension, 'svg');
      assert.equal(whenImageOnly.mimeType, 'image/svg+xml');
      assert.equal(whenImageOnly.category, 'code');

      const whenCodeOnly = await detectFileTypeFromPath(svgPath, {
        allowGeneric: false,
        allowCategories: new Set(['code']),
        originalName: 'icon.svg',
      });
      assert.ok(whenCodeOnly);
      assert.equal(whenCodeOnly.mimeType, 'image/svg+xml');
    } finally {
      await fs.rm(tmp, { recursive: true, force: true });
    }
  });

  it('parses ExifTool duration fallbacks and extracts ~115s duration from a generated WebM', async () => {
    assert.equal(parseExifToolDurationSeconds({ Duration: 'N/A' }), null);
    assert.equal(parseExifToolDurationSeconds({ 'Matroska:Duration': '115.42 s' }), 115.42);
    assert.equal(parseExifToolDurationSeconds({ 'QuickTime:Duration': '0:01:55' }), 115);
    assert.equal(parseExifToolDurationSeconds({ Duration: 115.1 }), 115.1);

    const tmp = await createTempDirInUploads('webm-dur-');
    try {
      const webmPath = path.join(tmp, 'synthetic-115s.webm');
      await execFileAsync('ffmpeg', [
        '-y',
        '-f', 'lavfi', '-i', 'color=c=black:size=16x16:rate=1:duration=115',
        '-c:v', 'libvpx', '-b:v', '10k', '-g', '120',
        webmPath,
      ]);
      const extracted = await extractVideoMetadata(webmPath);
      assert.ok(extracted.video.durationSeconds !== null);
      assert.ok(
        extracted.video.durationSeconds >= 113 && extracted.video.durationSeconds <= 117,
        `expected ~115s, got ${extracted.video.durationSeconds}`
      );
    } finally {
      await fs.rm(tmp, { recursive: true, force: true });
    }
  });

  it('never emits camera_markers_found for audio, document, or video categories', () => {
    const humanSig = [
      {
        id: 'aud-release-tags',
        label: 'Release metadata tags present (unverified)',
        direction: 'human' as const,
        category: 'metadata' as const,
        strength: 'weak' as const,
        weight: 8,
        detail: 'Advisory tag',
        source: 'ID3',
      },
    ];
    for (const category of ['audio', 'document', 'video'] as const) {
      const report = scoreAndBuildAiReport({
        signals: humanSig,
        detectedTool: null,
        detectedFamily: null,
        analyzedScope: category,
        category,
      });
      assert.equal(report.verdict, 'no_provenance_data');
      assert.match(report.verdictLabel, /No AI provenance markers found/i);
      assert.doesNotMatch(report.verdictLabel, /camera markers/i);
      assert.equal(report.layers, undefined);
    }
  });

  it('parses PNG decoder tEXt "parameters" chunk consistently across baseReport and layers', () => {
    const res = detectAiGeneratedContent({
      file: {
        name: 'sd.png',
        sizeBytes: 1024,
        sizeFormatted: '1 KB',
        mimeType: 'image/png',
        declaredMimeType: 'image/png',
        declaredExtension: 'png',
        detectedExtension: 'png',
        signatureLabel: 'PNG Image',
        extensionMismatch: false,
        category: 'image',
        createdAt: null,
        modifiedAt: null,
        accessedAt: null,
        crc32: '',
        md5: '',
        sha1: '',
        sha256: '',
        sha384: '',
        sha512: '',
        sha3_256: '',
        sha3_512: '',
        blake2b512: '',
        blake3: '',
        fuzzyHash: null,
        fuzzyHashAlgo: null,
        perceptualHash: null,
        aHash: null,
        pHash: null,
        analysisMode: 'full',
      },
      image: null,
      video: null,
      audio: null,
      document: null,
      gps: null,
      rawExifTool: null,
      xmpPacketXml: null,
      forensics: {
        format: 'png',
        summary: 'PNG',
        png: {
          chunkCount: 1,
          invalidCrcCount: 0,
          missingIend: false,
          trailingBytes: 0,
          dpiX: null,
          dpiY: null,
          gamma: null,
          iccProfileName: null,
          hasEmbeddedThumbnail: false,
          isAnimated: false,
          animationFrames: 0,
          ancillaryChunks: [
            {
              type: 'tEXt',
              offset: 33,
              length: 120,
              summary:
                'tEXt "parameters": a cat\nNegative prompt: blurry\nSteps: 20, Sampler: Euler a, CFG scale: 7, Seed: 42',
            },
          ],
          chunks: [],
          neighborCorrelation: null,
          chiSquare: null,
          bitPlaneStats: null,
          lsbEntropy: null,
        },
      } as any,
      integrityReport: null,
      codeReport: null,
      binaryReport: null,
      archiveReport: null,
      extendedFormat: null,
    });

    assert.equal(res.metadataVerdict, 'ai_markers_found');
    assert.equal(res.verdict, res.layers?.finalVerdict);
    assert.equal(res.verdictLabel, res.layers?.finalVerdictLabel);
    assert.ok(res.aiSignalsCount >= 1);
    assert.equal(res.layers?.provenance.status, 'ai_markers_found');
    assert.match(res.layers?.finalVerdictLabel ?? '', /AI markers found/i);
    assert.match(res.layers?.finalVerdictLabel ?? '', /A1111|Stable Diffusion/i);
  });

  it('extracts NEF/MOV Make and Model fallbacks via pickExifToolString', () => {
    assert.equal(
      pickExifToolString({ 'IFD0:Make': 'NIKON CORPORATION', 'IFD0:Model': 'NIKON Z 8' }, [
        'IFD0:Make',
        'EXIF:Make',
        'Make',
      ]),
      'NIKON CORPORATION'
    );
    assert.equal(
      pickExifToolString({ 'QuickTime:Make': 'Apple', 'Keys:Model': 'iPhone 15 Pro' }, [
        'QuickTime:Model',
        'Keys:Model',
        'UserData:Model',
        'Model',
      ]),
      'iPhone 15 Pro'
    );
    assert.equal(
      pickExifToolDeviceField({ 'Pentax:Make': 'PENTAX DIGITAL CAMERA' }, 'Make', [
        'QuickTime:Make',
        'Keys:Make',
        'UserData:Make',
        'ItemList:Make',
        'IFD0:Make',
        'EXIF:Make',
        'Make',
      ]),
      'PENTAX DIGITAL CAMERA'
    );
  });
});
