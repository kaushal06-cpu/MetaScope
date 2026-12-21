import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import type { IZipEntry } from 'adm-zip';
import { config } from '../config';
import {
  checkManifestConsistency,
  findCrossSplitNearDuplicates,
  hammingDistanceHex,
  sha256File,
  verifyManifest,
} from '../../scripts/build-eval-dataset';
import { verifyEvaluationReport } from '../../scripts/eval-ai-detector';
import {
  compareCalibrationMethods,
  computeFullMetrics,
  computeReliabilityDiagram,
  computeScoreDistribution,
  computeSourceClusteredCIs,
  evaluateAdvisoryDecision,
  fitPlattScaling,
  fitTemperatureScaling,
  wilsonConfidenceInterval,
  type EvalSamplePoint,
} from './evalMetrics';
import {
  MAX_CLASSIFIER_IMAGE_DIM,
  MAX_CLASSIFIER_IMAGE_PIXELS,
  validateModelPreprocessing,
  type ImageClassifierOutput,
  type VideoClassifierOutput,
} from './onnxClassifier';
import { createCapcheckClassifier } from './classifiers/capcheckAdapter';
import {
  DECORRELATION_MAE_THRESHOLD,
  MIN_VIDEO_FRAMES_FOR_AGGREGATION,
  MIN_VIDEO_SCENES_FOR_AGGREGATION,
  analyzeVideoCoverageAndDisagreement,
  analyzeVideoForensics,
} from './videoForensics';
import {
  buildLayerCForUnsupportedCategory,
  buildLayeredVerdict,
} from './verdictEngine';
import {
  getTrustListFreshness,
  verifyTrustListChecksums,
  type C2paVerificationResult,
} from './c2paVerifier';
import { assertInsideUploadDir } from './cleanup';
import { verifyZipSafety } from './documentMetadata';
import { scanCodeForAiStylometry } from '../../src/utils/aiSignatures';
import type {
  AiDetectionReport,
  VideoForensicsReport,
  VideoFrameForensicEntry,
} from '../../src/types/metadata';

function makeBaseReport(overrides?: Partial<AiDetectionReport>): AiDetectionReport {
  return {
    verdict: 'no_ai_evidence',
    verdictLabel: 'No AI markers found',
    confidence: 'none',
    score: null,
    scoreLabel: 'No provenance evidence',
    scoreTooltip: 'Tooltip',
    detectedTool: null,
    detectedFamily: null,
    aiSignalsCount: 0,
    humanSignalsCount: 0,
    signals: [],
    summary: 'Summary',
    methodologyNote: 'Methodology',
    checkedItems: [],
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

function makeImageClassifier(overrides?: Partial<ImageClassifierOutput>): ImageClassifierOutput {
  return {
    available: true,
    status: 'ok',
    modelName: 'CommunityForensics-ViT-S',
    modelVersion: '1.0',
    modelSha256: 'deadbeef',
    modelLicense: 'MIT',
    samplingMode: 'full-crop-384',
    rawLogit: -2.0,
    rawProbability: 0.12,
    calibratedProbability: 0.15,
    temperature: 1.3,
    calibrationMethod: 'temperature-scaling',
    uncertainBand: [0.35, 0.65],
    band: 'no_ai_evidence',
    advisoryOnly: false,
    advisoryReason: null,
    tileResults: [],
    watermark: {
      status: 'not_checked',
      decoder: 'Adobe Trustmark (not checked)',
      payload: null,
      note: 'Not checked',
    },
    evalSummary: null,
    limits: ['Classifier limit'],
    note: 'OK',
    ...overrides,
  };
}

function makeVideoFrame(overrides: Partial<VideoFrameForensicEntry>): VideoFrameForensicEntry {
  return {
    frameIndex: 0,
    timestampSec: 0,
    reason: 'uniform',
    aiProbability: 0.1,
    rawProbability: 0.1,
    band: 'no_ai_evidence',
    meanLuma: 120,
    lumaDiffFromPrev: null,
    noiseResidualStd: 1.2,
    sharpnessScore: 100,
    samplingMode: 'full-crop-384',
    ...overrides,
  };
}

describe('Phase 1: Evaluation metrics, calibration & leakage prevention', () => {
  it('computes Wilson 95% CIs including fnrAi and precisionAtBand', () => {
    const samples: EvalSamplePoint[] = [
      { y: 0, calibratedProb: 0.05, band: 'no_ai_evidence' },
      { y: 0, calibratedProb: 0.12, band: 'no_ai_evidence' },
      { y: 0, calibratedProb: 0.82, band: 'likely_ai' },
      { y: 1, calibratedProb: 0.95, band: 'likely_ai' },
      { y: 1, calibratedProb: 0.88, band: 'likely_ai' },
      { y: 1, calibratedProb: 0.18, band: 'no_ai_evidence' },
    ];
    const m = computeFullMetrics(samples);
    assert.ok(m.ci95.fnrAi !== null);
    assert.ok(m.ci95.precisionAtBand !== null);
    const expectedFnrCi = wilsonConfidenceInterval(1, 3);
    assert.deepEqual(m.ci95.fnrAi, expectedFnrCi);
    const expectedPrecCi = wilsonConfidenceInterval(2, 3);
    assert.deepEqual(m.ci95.precisionAtBand, expectedPrecCi);
    assert.equal(m.fnrAi, Number((1 / 3).toFixed(4)));
    assert.equal(m.precisionAtBand, Number((2 / 3).toFixed(4)));
  });

  it('computes reliability diagram and score distribution bins accurately', () => {
    const samples: EvalSamplePoint[] = [
      { y: 0, calibratedProb: 0.05, band: 'no_ai_evidence' },
      { y: 1, calibratedProb: 0.95, band: 'likely_ai' },
      { y: 1, calibratedProb: 1.0, band: 'likely_ai' },
    ];
    const reliability = computeReliabilityDiagram(samples, 10);
    assert.equal(reliability.length, 10);
    assert.equal(reliability[0].count, 1);
    assert.equal(reliability[0].empiricalPositiveRate, 0);
    assert.equal(reliability[9].count, 2);
    assert.equal(reliability[9].empiricalPositiveRate, 1);

    const dist = computeScoreDistribution(samples, 10);
    assert.equal(dist.length, 10);
    assert.equal(dist[0].realCount, 1);
    assert.equal(dist[0].aiCount, 0);
    assert.equal(dist[9].realCount, 0);
    assert.equal(dist[9].aiCount, 2);
  });

  it('fits temperature scaling, Platt scaling, and compares methods honestly', () => {
    // Overconfident logits where temperature scaling reduces NLL
    const items: Array<{ y: 0 | 1; logit: number }> = [];
    for (let i = 0; i < 20; i += 1) {
      items.push({ y: 0, logit: i < 16 ? -6 : 5 });
      items.push({ y: 1, logit: i < 16 ? 6 : -5 });
    }
    const temp = fitTemperatureScaling(items);
    const platt = fitPlattScaling(items);
    const cmp = compareCalibrationMethods(items);
    assert.ok(temp.temperature > 1.0, `Expected T > 1 for overconfident logits, got ${temp.temperature}`);
    assert.ok(temp.nllAfter < temp.nllBefore, 'Temperature scaling should reduce NLL on overconfident data');
    assert.ok(platt.nllAfter < platt.nllBefore, 'Platt scaling should reduce NLL on overconfident data');
    assert.notEqual(cmp.best.method, 'none');
  });

  it('detects cross-split near-duplicates via dHash64 Hamming distance while ignoring same-split pairs', () => {
    assert.equal(hammingDistanceHex('0000000000000000', '000000000000000f'), 4);
    assert.equal(hammingDistanceHex('ffffffffffffffff', 'ffffffffffffffff'), 0);

    const leaks = findCrossSplitNearDuplicates([
      { id: 'img-a', split: 'calibration', dhash64: '1122334455667788' },
      { id: 'img-b', split: 'calibration', dhash64: '1122334455667789' }, // same split -> ignored
      { id: 'img-c', split: 'test', dhash64: '112233445566778b' }, // dist 2 cross-split -> leak!
      { id: 'img-d', split: 'validation', dhash64: 'eeeeddddccccbbbb' }, // distant -> clean
    ], 6);

    assert.equal(leaks.length, 2);
    assert.deepEqual(
      leaks.map((l) => `${l.aId}->${l.bId}:${l.hammingDistance}`),
      ['img-a->img-c:2', 'img-b->img-c:1']
    );
  });

  it('reports current 23-image eval/manifest.json honestly as NOT benchmark-eligible', () => {
    const manifestPath = path.resolve(process.cwd(), 'eval', 'manifest.json');
    const result = verifyManifest(manifestPath);
    assert.equal(result.benchmarkEligible, false);
    assert.equal(result.realTargetMet, false);
    assert.equal(result.aiTargetMet, false);
    assert.equal(result.generatorFamiliesMet, false);
  });
});

describe('Phase 2: Classifier preprocessing validation, OOM guards & capcheck role', () => {
  it('validates valid preprocessing configs and rejects invalid values', () => {
    assert.equal(
      validateModelPreprocessing({
        inputSize: 384,
        shortestEdgeResize: 440,
        imageMean: [0.485, 0.456, 0.406],
        imageStd: [0.229, 0.224, 0.225],
      }).valid,
      true
    );
    assert.equal(
      validateModelPreprocessing({
        inputSize: 224,
        imageMean: [0.5, 0.5, 0.5],
        imageStd: [0.5, 0.5, 0.5],
      }).valid,
      true
    );
    assert.equal(
      validateModelPreprocessing({
        inputSize: 384,
        imageMean: [0.5, 0.5, 0.5],
        imageStd: [0.5, 0, 0.5],
      }).valid,
      false
    );
    assert.equal(
      validateModelPreprocessing({
        inputSize: 384,
        imageMean: [Number.NaN, 0.5, 0.5],
        imageStd: [0.5, 0.5, 0.5],
      }).valid,
      false
    );
    assert.equal(
      validateModelPreprocessing({
        inputSize: 384,
        shortestEdgeResize: 224,
        imageMean: [0.5, 0.5, 0.5],
        imageStd: [0.5, 0.5, 0.5],
      }).valid,
      false
    );
    assert.equal(
      validateModelPreprocessing({
        inputSize: 16,
        imageMean: [0.5, 0.5, 0.5],
        imageStd: [0.5, 0.5, 0.5],
      }).valid,
      false
    );
  });

  it('exposes sane oversized-dimension OOM guard constants', () => {
    assert.equal(MAX_CLASSIFIER_IMAGE_DIM, 16_384);
    assert.equal(MAX_CLASSIFIER_IMAGE_PIXELS, 120_000_000);
  });

  it('keeps capcheck CIFAKE adapter strictly as comparative_benchmark', () => {
    const adapter = createCapcheckClassifier();
    assert.equal(adapter.descriptor.recommendedRole, 'comparative_benchmark');
  });
});

describe('Phase 3: Video decorrelation, coverage & scene-level disagreement', () => {
  it('collapses identical freeze frames into 1 effective independent frame', () => {
    const frames = [0, 1, 2, 3].map((idx) =>
      makeVideoFrame({ frameIndex: idx, timestampSec: idx, reason: 'uniform', band: 'likely_ai', aiProbability: 0.9 })
    );
    const cov = analyzeVideoCoverageAndDisagreement(
      frames,
      [],
      [0.2, DECORRELATION_MAE_THRESHOLD - 0.5, 0.0]
    );
    assert.equal(cov.framesExtracted, 4);
    assert.equal(cov.minFramesRequired, MIN_VIDEO_FRAMES_FOR_AGGREGATION);
    assert.equal(cov.minFramesMet, true);
    assert.equal(cov.distinctScenes, 1);
    assert.equal(cov.minScenesRequired, MIN_VIDEO_SCENES_FOR_AGGREGATION);
    assert.equal(cov.minScenesMet, false);
    assert.equal(cov.effectiveIndependentFrames, 1);
    assert.equal(cov.sceneDisagreementDetected, false);
  });

  it('detects opposing scene-level classifications across scene cuts', () => {
    const frames = [
      makeVideoFrame({ frameIndex: 0, timestampSec: 0, reason: 'uniform', band: 'likely_ai', aiProbability: 0.91 }),
      makeVideoFrame({ frameIndex: 1, timestampSec: 1, reason: 'uniform', band: 'likely_ai', aiProbability: 0.88 }),
      makeVideoFrame({ frameIndex: 2, timestampSec: 5, reason: 'scene_change', band: 'no_ai_evidence', aiProbability: 0.09 }),
      makeVideoFrame({ frameIndex: 3, timestampSec: 6, reason: 'uniform', band: 'no_ai_evidence', aiProbability: 0.11 }),
    ];
    const cov = analyzeVideoCoverageAndDisagreement(frames, [5], [12, 42, 8]);
    assert.equal(cov.distinctScenes, 2);
    assert.equal(cov.minScenesMet, true);
    assert.equal(cov.effectiveIndependentFrames, 4);
    assert.equal(cov.sceneDisagreementDetected, true);
    assert.equal(cov.sceneSummaries[0].likelyAiCount, 2);
    assert.equal(cov.sceneSummaries[1].noEvidenceCount, 2);
  });
});

describe('Phase 4 & 5: Unsupported modality honesty & neutral code stylometry', () => {
  it('marks audio and document Layer C as unsupported, never no_ai_evidence', () => {
    const audioLayer = buildLayerCForUnsupportedCategory('audio');
    assert.equal(audioLayer.status, 'unsupported');
    assert.equal(audioLayer.band, null);
    assert.equal(audioLayer.kind, 'audio_unsupported');

    const docLayer = buildLayerCForUnsupportedCategory('document');
    assert.equal(docLayer.status, 'unsupported');
    assert.equal(docLayer.band, null);
    assert.equal(docLayer.kind, 'text_unsupported');
  });

  it('keeps code stylometry signals strictly neutral with weight 0', () => {
    const sampleCode = `
// Sure! Here's a clean implementation:
// Step 1: Validate input
// Step 2: Process result
export function example(x: number): number {
  return x * 2;
}
`;
    const signals = scanCodeForAiStylometry(sampleCode);
    for (const sig of signals) {
      assert.equal(sig.direction, 'neutral', `Expected neutral direction for "${sig.label}"`);
      assert.equal(sig.weight, 0, `Expected weight 0 for "${sig.label}"`);
    }
  });
});

describe('Phase 6: Exhaustive 7-state verdict engine & safety guards', () => {
  it('produces ai_verified_provenance for verified C2PA AI generation', () => {
    const layers = buildLayeredVerdict({
      category: 'image',
      baseReport: makeBaseReport(),
      c2paVerification: makeC2pa({
        present: true,
        cryptoStatus: 'verified',
        validationState: 'Trusted',
        signatureValid: true,
        trustedIssuer: true,
        hashesMatch: true,
        isAiDeclared: true,
        claimGenerator: 'Test AI Generator',
        issuer: 'Trusted CA',
      }),
      imageClassifier: makeImageClassifier({ band: 'likely_ai', calibratedProbability: 0.92 }),
    });
    assert.equal(layers.finalVerdict, 'ai_verified_provenance');
  });

  it('produces ai_manipulated for verified C2PA AI edit/composite', () => {
    const layers = buildLayeredVerdict({
      category: 'image',
      baseReport: makeBaseReport(),
      c2paVerification: makeC2pa({
        present: true,
        cryptoStatus: 'verified',
        validationState: 'Trusted',
        signatureValid: true,
        trustedIssuer: true,
        hashesMatch: true,
        isAiDeclared: true,
        isAiEditDeclared: true,
        claimGenerator: 'Test AI Editor',
        issuer: 'Trusted CA',
      }),
      imageClassifier: makeImageClassifier({ band: 'no_ai_evidence', calibratedProbability: 0.2 }),
    });
    assert.equal(layers.finalVerdict, 'ai_manipulated');
  });

  it('produces likely_ai_classifier only when non-advisory classifier reports likely_ai', () => {
    const nonAdvisory = buildLayeredVerdict({
      category: 'image',
      baseReport: makeBaseReport(),
      c2paVerification: makeC2pa(),
      imageClassifier: makeImageClassifier({ band: 'likely_ai', calibratedProbability: 0.93, advisoryOnly: false }),
    });
    assert.equal(nonAdvisory.finalVerdict, 'likely_ai_classifier');

    const advisory = buildLayeredVerdict({
      category: 'image',
      baseReport: makeBaseReport(),
      c2paVerification: makeC2pa(),
      imageClassifier: makeImageClassifier({
        band: 'likely_ai',
        calibratedProbability: 0.93,
        advisoryOnly: true,
        advisoryReason: 'Small evaluation set',
      }),
    });
    assert.equal(advisory.finalVerdict, 'inconclusive');
  });

  it('produces human_origin_evidence for verified C2PA camera capture without conflict', () => {
    const layers = buildLayeredVerdict({
      category: 'image',
      baseReport: makeBaseReport({ humanSignalsCount: 1 }),
      c2paVerification: makeC2pa({
        present: true,
        cryptoStatus: 'verified',
        validationState: 'Trusted',
        signatureValid: true,
        trustedIssuer: true,
        hashesMatch: true,
        isCameraDeclared: true,
        claimGenerator: 'Test Camera',
        issuer: 'Camera CA',
      }),
      imageClassifier: makeImageClassifier({ band: 'no_ai_evidence', calibratedProbability: 0.08 }),
    });
    assert.equal(layers.finalVerdict, 'human_origin_evidence');
  });

  it('produces no_ai_evidence for clean image without AI signals', () => {
    const layers = buildLayeredVerdict({
      category: 'image',
      baseReport: makeBaseReport(),
      c2paVerification: makeC2pa(),
      imageClassifier: makeImageClassifier({ band: 'no_ai_evidence', calibratedProbability: 0.06 }),
    });
    assert.equal(layers.finalVerdict, 'no_ai_evidence');
    assert.match(layers.finalVerdictLabel, /NOT proof of authenticity/i);
  });

  it('produces inconclusive when video scenes disagree', () => {
    const videoClassifier: VideoClassifierOutput = {
      available: true,
      status: 'ok',
      modelName: 'CommunityForensics-ViT-S',
      modelVersion: '1.0',
      modelSha256: 'deadbeef',
      advisoryOnly: false,
      advisoryReason: null,
      uncertainBand: [0.35, 0.65],
      framesAnalyzed: 2,
      frames: [
        { frameIndex: 0, timestampSec: 0, rawProbability: 0.9, calibratedProbability: 0.9, band: 'likely_ai', samplingMode: 'full-crop-384' },
        { frameIndex: 1, timestampSec: 5, rawProbability: 0.9, calibratedProbability: 0.9, band: 'likely_ai', samplingMode: 'full-crop-384' },
      ],
      stats: { minProb: 0.9, medianProb: 0.9, maxProb: 0.9, likelyAiFrames: 2, inconclusiveFrames: 0, noEvidenceFrames: 0 },
      limits: [],
      note: 'Sample video',
    };
    const videoForensics = {
      status: 'ok',
      durationSeconds: 10,
      framesAnalyzed: 4,
      samplingStrategy: 'adaptive_scene_and_uniform',
      sceneChangesDetected: 1,
      sceneChangeTimestamps: [5],
      frames: [],
      temporalConsistency: {
        scoreVariance: null,
        maxAdjacentScoreJump: null,
        lumaFlickerStd: null,
        noiseStdAcrossFrames: null,
        assessment: 'consistent',
        note: 'OK',
      },
      avSync: { status: 'not_applicable', driftSeconds: null, note: 'No audio' },
      suspiciousIntervals: [],
      coverage: {
        framesExtracted: 4,
        minFramesRequired: 4,
        minFramesMet: true,
        distinctScenes: 2,
        minScenesRequired: 2,
        minScenesMet: true,
        effectiveIndependentFrames: 4,
        sceneDisagreementDetected: true,
        sceneSummaries: [],
      },
      isDedicatedVideoModel: false,
      note: 'OK',
    } as unknown as VideoForensicsReport;

    const layers = buildLayeredVerdict({
      category: 'video',
      baseReport: makeBaseReport(),
      c2paVerification: makeC2pa(),
      videoClassifier,
      videoForensics,
    });
    assert.equal(layers.finalVerdict, 'inconclusive');
    assert.equal(layers.hasConflict, true);
  });

  it('produces unsupported for audio, code, binary, and archive without AI provenance', () => {
    for (const category of ['audio', 'code', 'binary', 'archive'] as const) {
      const layers = buildLayeredVerdict({
        category,
        baseReport: makeBaseReport(),
        c2paVerification: makeC2pa(),
      });
      assert.equal(layers.finalVerdict, 'unsupported', `Expected unsupported for ${category}`);
    }
  });
});

describe('Phase 7: Trust-list freshness/checksums, path traversal, zip bomb & cleanup', () => {
  it('checks C2PA trust-list freshness across fresh, stale, missing, invalid, and future dates', () => {
    const nowMs = Date.parse('2026-12-20T00:00:00Z');
    const fresh = getTrustListFreshness({ trustListDate: '2026-11-26T00:00:00Z', nowMs, maxAgeDays: 90 });
    assert.equal(fresh.stale, false);
    assert.equal(fresh.ageDays, 24);
    assert.equal(fresh.warning, null);

    const stale = getTrustListFreshness({ trustListDate: '2026-01-01T00:00:00Z', nowMs, maxAgeDays: 90 });
    assert.equal(stale.stale, true);
    assert.ok(stale.warning && /exceeds 90-day/.test(stale.warning));

    assert.equal(getTrustListFreshness({ trustListDate: null, nowMs }).stale, true);
    assert.equal(getTrustListFreshness({ trustListDate: 'not-a-date', nowMs }).stale, true);
    assert.equal(getTrustListFreshness({ trustListDate: '2027-06-01T00:00:00Z', nowMs }).stale, true);
  });

  it('verifies bundled C2PA trust-list PEM SHA-256 checksums', () => {
    const check = verifyTrustListChecksums();
    assert.equal(check.ok, true);
    assert.ok(check.checked.length >= 2);
    for (const entry of check.checked) {
      assert.equal(entry.ok, true, `Checksum mismatch for ${entry.file}`);
    }
  });

  it('blocks path traversal outside upload dir', () => {
    assert.throws(
      () => assertInsideUploadDir(path.join(config.uploadDir, '..', 'etc', 'passwd')),
      /outside upload temp directory/
    );
    const valid = assertInsideUploadDir(path.join(config.uploadDir, 'safe-sample.jpg'));
    assert.ok(valid.startsWith(config.uploadDir + path.sep));
  });

  it('rejects zip-bomb compression ratios in verifyZipSafety', () => {
    const bombEntry = {
      entryName: 'word/document.xml',
      header: { size: 50_000_000, compressedSize: 1000 },
    } as unknown as IZipEntry;
    const res = verifyZipSafety([bombEntry]);
    assert.equal(res.safe, false);
    assert.ok(res.reason);
  });

  it('cleans up temporary directories when analyzeVideoForensics runs on a corrupt MP4', async () => {
    await fs.mkdir(config.uploadDir, { recursive: true, mode: 0o700 });
    const tmpDir = await fs.mkdtemp(path.join(config.uploadDir, 'metascope-corrupt-vid-'));
    const corruptPath = path.join(tmpDir, 'corrupt.mp4');
    await fs.writeFile(corruptPath, Buffer.from('not a valid mp4 container'));
    try {
      const before = new Set(await fs.readdir(os.tmpdir()));
      const { videoForensics: report } = await analyzeVideoForensics(corruptPath, null);
      assert.ok(report.status === 'error' || report.status === 'unavailable' || report.framesAnalyzed === 0);
      const after = await fs.readdir(os.tmpdir());
      const leaked = after.filter((name) => !before.has(name) && name.startsWith('metascope-vid-'));
      assert.deepEqual(leaked, []);
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });
});

describe('P0 Final Validation: CLI near-duplicates, dHash failures, source-clustered CIs & CI staleness gate', () => {
  it('executes --check-near-duplicates via build-eval-dataset CLI on eval/manifest.json', () => {
    const out = execFileSync(
      'npx',
      ['tsx', 'scripts/build-eval-dataset.ts', '--verify', 'eval/manifest.json', '--check-near-duplicates'],
      { encoding: 'utf8', timeout: 30_000 }
    );
    const parsed = JSON.parse(out) as Record<string, any>;
    assert.equal(parsed.ok, true);
    assert.equal(parsed.nearDuplicateCheckExecuted, true);
    assert.equal(parsed.nearDuplicateCheckedCount, 23);
    assert.deepEqual(parsed.dhashFailures, []);
    assert.deepEqual(parsed.crossSplitNearDuplicateLeaks, []);
    assert.equal(parsed.benchmarkEligible, false);
  });

  it('fails CLI --verify --check-near-duplicates when cross-split near-duplicate leakage exists', async () => {
    const tmpDir = await fs.mkdtemp(path.join(process.cwd(), 'tmp-neardup-test-'));
    try {
      const imgA = path.join(tmpDir, 'a.png');
      const imgB = path.join(tmpDir, 'b.png');
      execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc=s=64x64:d=1', '-frames:v', '1', imgA]);
      // Slightly recompressed JPEG copy of same visual content -> different SHA-256, identical/near-identical dHash
      const imgBJpg = path.join(tmpDir, 'b.jpg');
      execFileSync('ffmpeg', ['-v', 'error', '-y', '-i', imgA, '-q:v', '5', imgBJpg]);
      const hashA = sha256File(imgA);
      const hashB = sha256File(imgBJpg);
      assert.notEqual(hashA, hashB);

      const manifestFile = path.join(tmpDir, 'manifest.json');
      await fs.writeFile(
        manifestFile,
        JSON.stringify([
          {
            id: 'src-a',
            originalSourceId: 'src-a',
            path: path.relative(process.cwd(), imgA),
            label: 'real',
            generator: 'camera_pre2019',
            source: 'https://example.org/a',
            license: 'CC0-1.0',
            uploadDate: '2018-01-01',
            split: 'calibration',
            sha256: hashA,
          },
          {
            id: 'src-b',
            originalSourceId: 'src-b',
            path: path.relative(process.cwd(), imgBJpg),
            label: 'real',
            generator: 'camera_pre2019',
            source: 'https://example.org/b',
            license: 'CC0-1.0',
            uploadDate: '2018-01-02',
            split: 'test',
            sha256: hashB,
          },
        ])
      );

      const res = spawnSync(
        'npx',
        ['tsx', 'scripts/build-eval-dataset.ts', '--verify', manifestFile, '--check-near-duplicates'],
        { encoding: 'utf8', timeout: 30_000 }
      );
      assert.equal(res.status, 1, `Expected exit 1 on near-duplicate leak, got ${res.status}`);
      const parsed = JSON.parse(res.stdout) as Record<string, any>;
      assert.equal(parsed.ok, false);
      assert.equal(parsed.nearDuplicateCheckExecuted, true);
      assert.ok(parsed.crossSplitNearDuplicateLeaks.length >= 1);
      assert.ok(imgB); // suppress unused note if needed
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it('fails verification when an image is undecodable instead of skipping dHash silently', async () => {
    const tmpDir = await fs.mkdtemp(path.join(process.cwd(), 'tmp-dhash-fail-'));
    try {
      const badImg = path.join(tmpDir, 'corrupt.jpg');
      await fs.writeFile(badImg, Buffer.from('not a real jpeg image'));
      const hash = crypto.createHash('sha256').update(await fs.readFile(badImg)).digest('hex');
      const manifestFile = path.join(tmpDir, 'manifest.json');
      await fs.writeFile(
        manifestFile,
        JSON.stringify([
          {
            id: 'bad-1',
            originalSourceId: 'bad-1',
            path: path.relative(process.cwd(), badImg),
            label: 'real',
            generator: 'camera_pre2019',
            source: 'https://example.org/bad',
            license: 'CC0-1.0',
            uploadDate: '2018-01-01',
            split: 'test',
            sha256: hash,
          },
        ])
      );

      const res = verifyManifest(manifestFile, { checkNearDuplicates: true });
      assert.equal(res.ok, false);
      assert.equal(res.nearDuplicateCheckExecuted, true);
      assert.equal(res.dhashFailures.length, 1);
      assert.match(res.errors.join('\n'), /\[dhash\] bad-1/);
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it('computes deterministic source-clustered bootstrap CIs grouping transformed copies together', () => {
    const base: EvalSamplePoint[] = [
      { y: 0, calibratedProb: 0.1, band: 'no_ai_evidence', originalSourceId: 'r1' },
      { y: 0, calibratedProb: 0.2, band: 'no_ai_evidence', originalSourceId: 'r2' },
      { y: 0, calibratedProb: 0.8, band: 'likely_ai', originalSourceId: 'r3' },
      { y: 1, calibratedProb: 0.9, band: 'likely_ai', originalSourceId: 'a1' },
      { y: 1, calibratedProb: 0.85, band: 'likely_ai', originalSourceId: 'a2' },
      { y: 1, calibratedProb: 0.15, band: 'no_ai_evidence', originalSourceId: 'a3' },
    ];
    // Replicate each source 5x (identical transformed copies)
    const replicated: EvalSamplePoint[] = base.flatMap((s) => Array.from({ length: 5 }, () => ({ ...s })));
    const ciBase = computeSourceClusteredCIs(base, { iterations: 300, seed: 42 });
    const ciRep = computeSourceClusteredCIs(replicated, { iterations: 300, seed: 42 });
    assert.equal(ciBase.clusterCount, 6);
    assert.equal(ciRep.clusterCount, 6);
    assert.deepEqual(ciBase.ci95, ciRep.ci95);

    const tooSmall = computeSourceClusteredCIs(
      [
        { y: 0, calibratedProb: 0.1, band: 'no_ai_evidence', originalSourceId: 'only-real' },
        { y: 1, calibratedProb: 0.9, band: 'likely_ai', originalSourceId: 'only-ai' },
      ],
      { iterations: 200, seed: 1 }
    );
    assert.equal(tooSmall.ci95.fprReal, null);
  });

  it('rejects stale, non-advisory benchmark-ineligible, or fabricated-degradation reports in verifyEvaluationReport', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'metascope-verify-rep-'));
    try {
      const badReport = path.join(tmpDir, 'eval.json');
      await fs.writeFile(
        badReport,
        JSON.stringify({
          model: { id: 'community-forensics-vit-s-int8', sha256: 'wrong' },
          dataset: {
            manifestPath: 'eval/manifest-splits.json',
            benchmarkEligible: false,
            degradations: ['avif_q65'],
            degradationStatus: {
              avif_q65: { attempted: 23, succeeded: 0, failed: 23, executed: false, failureSamples: [] },
            },
          },
          traceability: {
            evalScriptSha256: 'stale',
            buildEvalScriptSha256: 'stale',
            evalMetricsSha256: 'stale',
            manifestSha256: 'stale',
            modelSha256: 'stale',
          },
          advisoryOnly: false,
        })
      );
      const check = verifyEvaluationReport(badReport);
      assert.equal(check.ok, false);
      const joined = check.errors.join('\n');
      assert.match(joined, /Stale report/);
      assert.match(joined, /advisoryOnly is not true/);
      assert.match(joined, /did not actually execute/);
      assert.match(joined, /sourceClusteredCi95/);
      assert.match(joined, /overallTransformed/);
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it('configures CI workflow with --check-near-duplicates, --verify-report, evaluation job, and commit traceability', async () => {
    const ci = await fs.readFile(path.resolve(process.cwd(), '.github/workflows/ci.yml'), 'utf8');
    assert.match(ci, /--check-near-duplicates/);
    assert.match(ci, /--check-consistency eval\/manifest\.json eval\/manifest-splits\.json/);
    assert.match(ci, /--verify eval\/manifest-splits\.json --check-near-duplicates/);
    assert.match(ci, /nearDuplicateCheckExecuted/);
    assert.match(ci, /dhashFailures/);
    assert.match(ci, /--verify-report=docs\/evaluation-results\.json/);
    assert.match(ci, /eval-ai-detector\.ts --manifest=eval\/manifest-splits\.json/);
    assert.match(ci, /GITHUB_SHA/);
    assert.match(ci, /npm audit --omit=dev --audit-level=high/);
    assert.match(ci, /needs: \[software-correctness, model-validation, security, evaluation\]/);
  });

  it('verifies eval/manifest.json and eval/manifest-splits.json consistency and rejects drift', async () => {
    const okRes = checkManifestConsistency(
      path.resolve('eval/manifest.json'),
      path.resolve('eval/manifest-splits.json')
    );
    assert.equal(okRes.ok, true);
    assert.equal(okRes.baseCount, 23);
    assert.equal(okRes.splitCount, 23);
    assert.deepEqual(okRes.mismatches, []);

    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'metascope-consist-'));
    try {
      const drifted = path.join(tmpDir, 'splits.json');
      const raw = JSON.parse(await fs.readFile(path.resolve('eval/manifest-splits.json'), 'utf8')) as {
        entries: Array<Record<string, unknown>>;
      };
      raw.entries[0] = { ...raw.entries[0], split: raw.entries[0].split === 'test' ? 'calibration' : 'test' };
      await fs.writeFile(drifted, JSON.stringify(raw));
      const badRes = checkManifestConsistency(path.resolve('eval/manifest.json'), drifted);
      assert.equal(badRes.ok, false);
      assert.ok(badRes.mismatches.some((m) => m.includes('split mismatch')));
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it('never trusts a tampered supplied dhash64 value and always recomputes from disk', async () => {
    const tmpDir = await fs.mkdtemp(path.join(process.cwd(), 'tmp-dhash-tamper-'));
    try {
      const img = path.join(tmpDir, 'valid.png');
      execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc=s=64x64:d=1', '-frames:v', '1', img]);
      const hash = sha256File(img);
      const manifestFile = path.join(tmpDir, 'manifest.json');
      await fs.writeFile(
        manifestFile,
        JSON.stringify([
          {
            id: 'tampered-1',
            originalSourceId: 'tampered-1',
            path: path.relative(process.cwd(), img),
            label: 'real',
            generator: 'camera_pre2019',
            source: 'https://example.org/tampered',
            license: 'CC0-1.0',
            uploadDate: '2018-01-01',
            split: 'test',
            sha256: hash,
            dhash64: '0000000000000000', // deliberately forged
          },
        ])
      );
      const res = verifyManifest(manifestFile, { checkNearDuplicates: true });
      assert.equal(res.ok, false);
      assert.equal(res.dhashFailures.length, 1);
      assert.match(res.errors.join('\n'), /\[dhash-mismatch\] tampered-1/);
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it('rejects mixed-label source clusters and verifies pure real/AI stratification', () => {
    const mixed = computeSourceClusteredCIs([
      { y: 0, calibratedProb: 0.1, band: 'no_ai_evidence', originalSourceId: 'shared' },
      { y: 1, calibratedProb: 0.9, band: 'likely_ai', originalSourceId: 'shared' },
      { y: 0, calibratedProb: 0.2, band: 'no_ai_evidence', originalSourceId: 'r2' },
      { y: 1, calibratedProb: 0.85, band: 'likely_ai', originalSourceId: 'a2' },
    ]);
    assert.equal(mixed.mixedLabelClusterCount, 1);
    assert.deepEqual(mixed.mixedLabelClusters, ['shared']);
    assert.ok(mixed.error && /Mixed-label/.test(mixed.error));
    assert.equal(mixed.ci95.fprReal, null);
    assert.equal(mixed.ci95.auroc, null);

    // Pure stratified clusters preserve exact real/AI cluster counts
    const pure = computeSourceClusteredCIs([
      { y: 0, calibratedProb: 0.05, band: 'no_ai_evidence', originalSourceId: 'r1' },
      { y: 0, calibratedProb: 0.08, band: 'no_ai_evidence', originalSourceId: 'r1' },
      { y: 0, calibratedProb: 0.12, band: 'no_ai_evidence', originalSourceId: 'r2' },
      { y: 1, calibratedProb: 0.92, band: 'likely_ai', originalSourceId: 'a1' },
      { y: 1, calibratedProb: 0.88, band: 'likely_ai', originalSourceId: 'a1' },
      { y: 1, calibratedProb: 0.95, band: 'likely_ai', originalSourceId: 'a2' },
    ], { iterations: 250, seed: 7 });
    assert.equal(pure.mixedLabelClusterCount, 0);
    assert.equal(pure.error, null);
    assert.equal(pure.realClusterCount, 2);
    assert.equal(pure.aiClusterCount, 2);
    assert.ok(pure.ci95.fprReal !== null);
  });

  it('enforces advisory-only strictly using source-clustered FPR CI (never falls back to naive CI)', () => {
    const missingCi = evaluateAdvisoryDecision({
      benchmarkEligible: true,
      baseCount: 1000,
      realBaseCount: 500,
      aiGeneratorFamiliesCount: 10,
      localFixtureCount: 0,
      measuredFpr: 0.0,
      sourceClusteredFprCi: null,
    });
    assert.equal(missingCi.advisoryOnly, true);
    assert.match(missingCi.advisoryReason, /source-clustered FPR 95% confidence interval is unavailable/i);

    const wideCi = evaluateAdvisoryDecision({
      benchmarkEligible: true,
      baseCount: 1000,
      realBaseCount: 500,
      aiGeneratorFamiliesCount: 10,
      localFixtureCount: 0,
      measuredFpr: 0.02,
      sourceClusteredFprCi: { low: 0.0, high: 0.12 },
    });
    assert.equal(wideCi.advisoryOnly, true);
    assert.match(wideCi.advisoryReason, /exceeds 10\.0%/i);

    const tightCi = evaluateAdvisoryDecision({
      benchmarkEligible: true,
      baseCount: 1000,
      realBaseCount: 500,
      aiGeneratorFamiliesCount: 10,
      localFixtureCount: 0,
      measuredFpr: 0.01,
      sourceClusteredFprCi: { low: 0.0, high: 0.04 },
    });
    assert.equal(tightCi.advisoryOnly, false);
  });
});

