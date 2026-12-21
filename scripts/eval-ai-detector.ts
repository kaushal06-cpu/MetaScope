import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import fsPromises from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import {
  compareCalibrationMethods,
  computeFullMetrics,
  computeReliabilityDiagram,
  computeScoreDistribution,
  computeSourceClusteredCIs,
  evaluateAdvisoryDecision,
  fitTemperatureScaling,
  type FullMetricBlock,
  type ReliabilityBin,
  type ScoreDistributionBin,
  type SourceClusteredBootstrapResult,
} from '../server/lib/evalMetrics';
import {
  getImageClassifier,
  getPrimaryImageClassifier,
} from '../server/lib/classifiers/registry';
import {
  assignSourceSplit,
  normalizeOriginalSourceId,
  sha256File,
  verifyManifest,
  type DatasetSplit,
} from './build-eval-dataset';
import {
  DEFAULT_UNCERTAIN_HIGH,
  DEFAULT_UNCERTAIN_LOW,
  getOnnxModelHealthInfo,
  sigmoid,
} from '../server/lib/onnxClassifier';

const execFileAsync = promisify(execFile);

interface ManifestEntry {
  id: string;
  originalSourceId?: string;
  path: string;
  label: 'real' | 'ai' | 'ai_edited';
  generator: string;
  generatorFamily?: string;
  domain?: string;
  source: string;
  license: string;
  uploadDate: string;
  split?: DatasetSplit;
  sha256: string;
  bytes: number;
}

type DegradationName =
  | 'original'
  | 'jpeg_q90'
  | 'jpeg_q75'
  | 'jpeg_q50'
  | 'jpeg_q30'
  | 'webp_q75'
  | 'avif_q65'
  | 'resize_50pct'
  | 'center_crop_70pct'
  | 'screenshot_png'
  | 'whatsapp_style'
  | 'instagram_style'
  | 'color_adjust'
  | 'metadata_stripped';

const DEGRADATIONS: DegradationName[] = [
  'original',
  'jpeg_q90',
  'jpeg_q75',
  'jpeg_q50',
  'jpeg_q30',
  'webp_q75',
  'avif_q65',
  'resize_50pct',
  'center_crop_70pct',
  'screenshot_png',
  'whatsapp_style',
  'instagram_style',
  'color_adjust',
  'metadata_stripped',
];

interface SampleResult {
  id: string;
  originalSourceId: string;
  label: 'real' | 'ai';
  y: 0 | 1;
  generator: string;
  domain: string;
  split: DatasetSplit;
  degradation: DegradationName;
  rawLogit: number;
  rawProb: number;
  calibratedProb: number;
  band: 'likely_ai' | 'inconclusive' | 'no_ai_evidence';
  samplingMode: string | null;
}

export interface DegradationExecutionStatus {
  attempted: number;
  succeeded: number;
  failed: number;
  executed: boolean;
  failureSamples: Array<{ id: string; error: string }>;
}

export interface EvalTraceability {
  gitCommit: string | null;
  gitDirty: boolean | null;
  evalScriptSha256: string;
  buildEvalScriptSha256: string;
  evalMetricsSha256: string;
  manifestSha256: string;
  modelSha256: string | null;
}

function round4(n: number | null): number | null {
  if (n === null || !Number.isFinite(n)) return null;
  return Number(n.toFixed(4));
}

function computeNll(items: Array<{ y: 0 | 1; logit: number }>, temp: number): number {
  let sum = 0;
  for (const item of items) {
    const p = Math.min(1 - 1e-6, Math.max(1e-6, sigmoid(item.logit / temp)));
    sum += -(item.y * Math.log(p) + (1 - item.y) * Math.log(1 - p));
  }
  return sum / Math.max(1, items.length);
}

function fitTemperature(items: Array<{ y: 0 | 1; logit: number }>): {
  temperature: number;
  nllBefore: number;
  nllAfter: number;
} {
  const nllBefore = computeNll(items, 1.0);
  if (items.length < 4) {
    return { temperature: 1.0, nllBefore: round4(nllBefore) ?? 0, nllAfter: round4(nllBefore) ?? 0 };
  }
  let bestT = 1.0;
  let bestNll = nllBefore;
  for (let t = 0.25; t <= 4.0001; t += 0.05) {
    const val = computeNll(items, t);
    if (val < bestNll) {
      bestNll = val;
      bestT = t;
    }
  }
  return {
    temperature: Number(bestT.toFixed(2)),
    nllBefore: round4(nllBefore) ?? 0,
    nllAfter: round4(bestNll) ?? 0,
  };
}

async function applyDegradation(inputPath: string, deg: DegradationName, tmpDir: string): Promise<Buffer> {
  if (deg === 'original') {
    return fsPromises.readFile(inputPath);
  }
  const id = crypto.randomUUID();
  const isPngInput = inputPath.toLowerCase().endsWith('.png');
  const outExt =
    deg === 'screenshot_png'
      ? 'png'
      : deg === 'webp_q75'
        ? 'webp'
        : deg === 'avif_q65'
          ? 'avif'
          : deg === 'metadata_stripped' && isPngInput
            ? 'png'
            : 'jpg';
  const outPath = path.join(tmpDir, `${id}.${outExt}`);
  let args: string[] = [];

  switch (deg) {
    case 'jpeg_q90': args = ['-v', 'error', '-y', '-i', inputPath, '-map_metadata', '-1', '-q:v', '3', outPath]; break;
    case 'jpeg_q75': args = ['-v', 'error', '-y', '-i', inputPath, '-map_metadata', '-1', '-q:v', '6', outPath]; break;
    case 'jpeg_q50': args = ['-v', 'error', '-y', '-i', inputPath, '-map_metadata', '-1', '-q:v', '11', outPath]; break;
    case 'jpeg_q30': args = ['-v', 'error', '-y', '-i', inputPath, '-map_metadata', '-1', '-q:v', '18', outPath]; break;
    case 'webp_q75': args = ['-v', 'error', '-y', '-i', inputPath, '-map_metadata', '-1', '-c:v', 'libwebp', '-q:v', '75', '-frames:v', '1', outPath]; break;
    case 'avif_q65': args = ['-v', 'error', '-y', '-i', inputPath, '-map_metadata', '-1', '-c:v', 'libaom-av1', '-cpu-used', '8', '-crf', '28', '-b:v', '0', '-pix_fmt', 'yuv420p', '-frames:v', '1', outPath]; break;
    case 'resize_50pct': args = ['-v', 'error', '-y', '-i', inputPath, '-map_metadata', '-1', '-vf', 'scale=trunc(iw/4)*2:trunc(ih/4)*2', '-q:v', '4', outPath]; break;
    case 'center_crop_70pct': args = ['-v', 'error', '-y', '-i', inputPath, '-map_metadata', '-1', '-vf', 'crop=trunc(iw*0.7/2)*2:trunc(ih*0.7/2)*2', '-q:v', '4', outPath]; break;
    case 'screenshot_png': args = ['-v', 'error', '-y', '-i', inputPath, '-map_metadata', '-1', '-frames:v', '1', outPath]; break;
    case 'whatsapp_style': args = ['-v', 'error', '-y', '-i', inputPath, '-map_metadata', '-1', '-vf', "scale='min(1280,iw)':-2", '-q:v', '8', outPath]; break;
    case 'instagram_style': args = ['-v', 'error', '-y', '-i', inputPath, '-map_metadata', '-1', '-vf', "scale='min(1080,iw)':-2", '-q:v', '7', outPath]; break;
    case 'color_adjust': args = ['-v', 'error', '-y', '-i', inputPath, '-map_metadata', '-1', '-vf', 'eq=brightness=0.04:contrast=1.08:saturation=1.18:gamma=1.05', '-q:v', '4', outPath]; break;
    case 'metadata_stripped':
      args = outExt === 'png'
        ? ['-v', 'error', '-y', '-i', inputPath, '-map_metadata', '-1', '-frames:v', '1', outPath]
        : ['-v', 'error', '-y', '-i', inputPath, '-map_metadata', '-1', '-c:v', 'copy', outPath];
      break;
  }

  try {
    await execFileAsync('ffmpeg', args, { timeout: 25_000 });
    const buf = await fsPromises.readFile(outPath);
    if (buf.length === 0) {
      throw new Error(`Degradation ${deg} produced empty output file`);
    }
    return buf;
  } finally {
    await fsPromises.rm(outPath, { force: true }).catch(() => undefined);
  }
}

function fmtPct(v: number | null): string {
  return v === null ? '—' : `${(v * 100).toFixed(1)}%`;
}
function fmtNum(v: number | null): string {
  return v === null ? '—' : v.toFixed(4);
}
function fmtCi(ci: { low: number; high: number } | null): string {
  return ci ? `[${(ci.low * 100).toFixed(1)}%, ${(ci.high * 100).toFixed(1)}%]` : '—';
}

function classifySample(logit: number, temp: number): { calibratedProb: number; band: SampleResult['band'] } {
  const calibratedProb = Number(sigmoid(logit / temp).toFixed(4));
  const band: SampleResult['band'] =
    calibratedProb > DEFAULT_UNCERTAIN_HIGH
      ? 'likely_ai'
      : calibratedProb < DEFAULT_UNCERTAIN_LOW
        ? 'no_ai_evidence'
        : 'inconclusive';
  return { calibratedProb, band };
}

async function getGitInfo(): Promise<{ gitCommit: string | null; gitDirty: boolean | null }> {
  try {
    const { stdout: sha } = await execFileAsync('git', ['rev-parse', 'HEAD'], { timeout: 3000 });
    const { stdout: st } = await execFileAsync('git', ['status', '--porcelain'], { timeout: 3000 });
    return { gitCommit: sha.trim() || null, gitDirty: st.trim().length > 0 };
  } catch {
    return { gitCommit: null, gitDirty: null };
  }
}

function computeCurrentCodeHashes(manifestPath: string, modelSha256: string | null) {
  return {
    evalScriptSha256: sha256File(path.resolve('scripts/eval-ai-detector.ts')),
    buildEvalScriptSha256: sha256File(path.resolve('scripts/build-eval-dataset.ts')),
    evalMetricsSha256: sha256File(path.resolve('server/lib/evalMetrics.ts')),
    manifestSha256: sha256File(manifestPath),
    modelSha256,
  };
}

export function verifyEvaluationReport(reportPath: string): { ok: boolean; errors: string[]; warnings: string[] } {
  const errors: string[] = [];
  const warnings: string[] = [];
  if (!fs.existsSync(reportPath)) {
    return { ok: false, errors: [`Report file not found: ${reportPath}`], warnings };
  }
  const report = JSON.parse(fs.readFileSync(reportPath, 'utf8')) as Record<string, any>;
  const manifestRel = String(report.dataset?.manifestPath ?? 'eval/manifest-splits.json');
  const manifestPath = path.resolve(manifestRel);
  if (!fs.existsSync(manifestPath)) {
    errors.push(`Referenced manifest not found: ${manifestRel}`);
  } else if (!report.traceability) {
    errors.push('Report is missing traceability hashes (regenerate via scripts/eval-ai-detector.ts).');
  } else {
    const modelHealth = getOnnxModelHealthInfo();
    const expectedModelSha =
      String(report.model?.id ?? '') === 'community-forensics-vit-s-int8'
        ? modelHealth.modelChecksum ?? report.model?.sha256 ?? null
        : report.model?.sha256 ?? null;
    const current = computeCurrentCodeHashes(manifestPath, expectedModelSha);
    if (report.traceability.evalScriptSha256 !== current.evalScriptSha256) {
      errors.push('Stale report: scripts/eval-ai-detector.ts has changed since report generation.');
    }
    if (report.traceability.buildEvalScriptSha256 !== current.buildEvalScriptSha256) {
      errors.push('Stale report: scripts/build-eval-dataset.ts has changed since report generation.');
    }
    if (report.traceability.evalMetricsSha256 !== current.evalMetricsSha256) {
      errors.push('Stale report: server/lib/evalMetrics.ts has changed since report generation.');
    }
    if (report.traceability.manifestSha256 !== current.manifestSha256) {
      errors.push(`Stale report: ${manifestRel} has changed since report generation.`);
    }
    if (current.modelSha256 && report.traceability.modelSha256 !== current.modelSha256) {
      errors.push('Stale report: model SHA-256 does not match pinned/loaded model checksum.');
    }
  }

  if (report.dataset?.benchmarkEligible === false && report.advisoryOnly !== true) {
    errors.push('Policy violation: benchmarkEligible is false, yet advisoryOnly is not true.');
  }

  const degStatus = report.dataset?.degradationStatus as Record<string, DegradationExecutionStatus> | undefined;
  const reportedDegs = (report.dataset?.degradations ?? []) as string[];
  if (!degStatus) {
    errors.push('Report is missing dataset.degradationStatus execution log.');
  } else {
    for (const deg of reportedDegs) {
      if (!degStatus[deg] || degStatus[deg].succeeded <= 0) {
        errors.push(`Reported degradation "${deg}" did not actually execute with succeeded > 0.`);
      }
    }
    for (const [deg, st] of Object.entries(degStatus)) {
      if (st.failed > 0 && st.succeeded === 0) {
        warnings.push(`Degradation "${deg}" failed/unsupported (${st.failed}/${st.attempted} failed) and is excluded from executed degradations.`);
      }
    }
  }

  if (report.dataset?.nearDuplicateCheckExecuted !== true) {
    errors.push('Report did not confirm perceptual near-duplicate check execution.');
  }
  if ((report.dataset?.dhashFailures ?? 0) > 0) {
    errors.push(`Report contains ${report.dataset.dhashFailures} dHash computation failure(s).`);
  }
  if ((report.dataset?.crossSplitNearDuplicateLeaks ?? 0) > 0) {
    errors.push(`Report contains ${report.dataset.crossSplitNearDuplicateLeaks} cross-split near-duplicate leak(s).`);
  }
  if (!report.sourceClusteredCi95?.test || !report.sourceClusteredCi95?.overall) {
    errors.push('Report is missing sourceClusteredCi95 bootstrap confidence intervals.');
  } else {
    for (const [slice, ci] of Object.entries(report.sourceClusteredCi95 as Record<string, any>)) {
      if ((ci?.mixedLabelClusterCount ?? 0) > 0) {
        errors.push(`Source-clustered bootstrap slice "${slice}" contains ${ci.mixedLabelClusterCount} mixed-label source cluster(s).`);
      }
    }
  }
  if (!report.overallTransformed || !report.overallTransformedTest) {
    errors.push('Report is missing separate transformed-image-only metrics (overallTransformed / overallTransformedTest).');
  }

  return { ok: errors.length === 0, errors, warnings };
}

async function main() {
  const verifyReportArg = process.argv.find((a) => a.startsWith('--verify-report='));
  if (verifyReportArg) {
    const reportPath = path.resolve(verifyReportArg.slice('--verify-report='.length).trim());
    const check = verifyEvaluationReport(reportPath);
    console.log(JSON.stringify(check, null, 2));
    process.exit(check.ok ? 0 : 1);
  }

  const manifestArg = process.argv.find((a) => a.startsWith('--manifest='));
  const outputDirArg = process.argv.find((a) => a.startsWith('--output-dir='));
  const outputDir = outputDirArg ? path.resolve(outputDirArg.slice('--output-dir='.length).trim()) : null;
  const defaultManifest = fs.existsSync(path.resolve('eval/manifest-splits.json'))
    ? 'eval/manifest-splits.json'
    : 'eval/manifest.json';
  const manifestRelPath = manifestArg ? manifestArg.slice('--manifest='.length).trim() : defaultManifest;
  const manifestPath = path.resolve(manifestRelPath);
  if (!fs.existsSync(manifestPath)) {
    throw new Error(`${manifestRelPath} not found. Run build-eval-dataset.ts first.`);
  }

  const verification = verifyManifest(manifestPath, { targetCount: 1000, checkNearDuplicates: true });
  if (!verification.ok) {
    throw new Error(`Manifest failed integrity/leakage/near-duplicate checks:\n- ${verification.errors.join('\n- ')}`);
  }

  const rawManifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  const manifestAll: ManifestEntry[] = Array.isArray(rawManifest)
    ? rawManifest
    : (rawManifest.entries ?? rawManifest.images ?? []);
  // Binary evaluation uses strictly 'real' and 'ai' (keep 'ai_edited' separate when present)
  const manifest = manifestAll.filter((m) => m.label === 'real' || m.label === 'ai') as Array<
    ManifestEntry & { label: 'real' | 'ai' }
  >;

  const modelArg = process.argv.find((a) => a.startsWith('--model='));
  const requestedModelId = modelArg ? modelArg.slice('--model='.length).trim() : '';
  const classifier = requestedModelId
    ? getImageClassifier(requestedModelId)
    : getPrimaryImageClassifier();
  if (!classifier) {
    throw new Error(`Unknown or unregistered classifier id: "${requestedModelId}"`);
  }
  if (!classifier.isAvailable()) {
    throw new Error(
      `Classifier "${classifier.descriptor.id}" weights are missing. Run scripts/fetch-models.ts${classifier.descriptor.recommendedRole === 'comparative_benchmark' ? ' --include-comparative' : ''}.`
    );
  }
  const isPrimaryModel = classifier.descriptor.id === 'community-forensics-vit-s-int8';
  const modelHealth = getOnnxModelHealthInfo();

  // Shared source-level split directly from manifest (strictly BEFORE generating degradations)
  const byGenerator = new Map<string, Array<ManifestEntry & { label: 'real' | 'ai' }>>();
  const splitMap = new Map<string, DatasetSplit>();
  for (const entry of manifest) {
    const arr = byGenerator.get(entry.generator) ?? [];
    arr.push(entry);
    byGenerator.set(entry.generator, arr);
    const origId = normalizeOriginalSourceId(entry as unknown as Record<string, unknown>);
    splitMap.set(entry.id, entry.split ?? assignSourceSplit(origId));
  }

  const tmpDir = await fsPromises.mkdtemp(path.join(os.tmpdir(), 'metascope-eval-'));
  const rawRecords: Array<Omit<SampleResult, 'calibratedProb' | 'band'>> = [];
  const degradationStatus = DEGRADATIONS.reduce((acc, d) => {
    acc[d] = { attempted: 0, succeeded: 0, failed: 0, executed: false, failureSamples: [] };
    return acc;
  }, {} as Record<DegradationName, DegradationExecutionStatus>);

  try {
    console.log(
      `Evaluating ${classifier.descriptor.displayName} (${classifier.descriptor.id}) on ${manifest.length} base images (${manifestRelPath}) × ${DEGRADATIONS.length} attempted variants = ${manifest.length * DEGRADATIONS.length} max runs...`
    );
    for (const entry of manifest) {
      const absPath = path.resolve(entry.path);
      const split = splitMap.get(entry.id) ?? 'test';
      const originalSourceId = normalizeOriginalSourceId(entry as unknown as Record<string, unknown>);
      for (const deg of DEGRADATIONS) {
        const st = degradationStatus[deg];
        st.attempted += 1;
        try {
          const buf = await applyDegradation(absPath, deg, tmpDir);
          const out = await classifier.classify(buf, { checkWatermark: false, timeoutMs: 25_000 });
          if (out.status === 'ok' && out.rawLogit !== null && out.rawProbability !== null) {
            st.succeeded += 1;
            st.executed = true;
            rawRecords.push({
              id: entry.id,
              originalSourceId,
              label: entry.label,
              y: entry.label === 'ai' ? 1 : 0,
              generator: entry.generator,
              domain: entry.domain ?? 'unspecified',
              split,
              degradation: deg,
              rawLogit: out.rawLogit,
              rawProb: out.rawProbability,
              samplingMode: out.samplingMode,
            });
          } else {
            st.failed += 1;
            if (st.failureSamples.length < 3) {
              st.failureSamples.push({ id: entry.id, error: `${out.status}: ${out.note}` });
            }
            console.warn(`  [skip] ${entry.id} (${deg}): ${out.status} ${out.note}`);
          }
        } catch (err) {
          const msg = (err instanceof Error ? err.message : String(err)).split('\n').filter(Boolean).slice(-2).join(' | ');
          st.failed += 1;
          if (st.failureSamples.length < 3) {
            st.failureSamples.push({ id: entry.id, error: msg.slice(0, 240) });
          }
          if (st.failed <= 2) {
            console.warn(`  [err] ${entry.id} (${deg}):`, msg.slice(0, 200));
          }
        }
      }
      process.stdout.write('.');
    }
    console.log('\nInference complete.');
  } finally {
    await fsPromises.rm(tmpDir, { recursive: true, force: true }).catch(() => undefined);
  }

  const executedDegradations = DEGRADATIONS.filter((d) => degradationStatus[d].succeeded > 0);
  const failedDegradations = DEGRADATIONS.filter((d) => degradationStatus[d].failed > 0 || degradationStatus[d].succeeded === 0);

  // Compare calibration methods strictly on the calibration split (source-disjoint from test split)
  const calItems = rawRecords
    .filter((r) => r.split === 'calibration' && (r.degradation === 'original' || r.degradation === 'jpeg_q75'))
    .map((r) => ({ y: r.y, logit: r.rawLogit }));
  const calComparison = compareCalibrationMethods(calItems);
  const calFit = calComparison.temperatureScaling;

  const allSamples: SampleResult[] = rawRecords.map((r) => {
    const { calibratedProb, band } = classifySample(r.rawLogit, calFit.temperature);
    return { ...r, calibratedProb, band };
  });

  const originalSamples = allSamples.filter((s) => s.degradation === 'original');
  const transformedSamples = allSamples.filter((s) => s.degradation !== 'original');
  const testSamples = allSamples.filter((s) => s.split === 'test');
  const originalTestSamples = allSamples.filter((s) => s.degradation === 'original' && s.split === 'test');
  const transformedTestSamples = allSamples.filter((s) => s.degradation !== 'original' && s.split === 'test');

  const overall = computeFullMetrics(allSamples);
  const overallOriginal = computeFullMetrics(originalSamples);
  const overallTransformed = computeFullMetrics(transformedSamples);
  const overallValidation = computeFullMetrics(allSamples.filter((s) => s.split === 'validation'));
  const overallTest = computeFullMetrics(testSamples);
  const overallOriginalTest = computeFullMetrics(originalTestSamples);
  const overallTransformedTest = computeFullMetrics(transformedTestSamples);

  const sourceClusteredCi95: Record<string, SourceClusteredBootstrapResult> = {
    overall: computeSourceClusteredCIs(allSamples),
    transformed: computeSourceClusteredCIs(transformedSamples),
    test: computeSourceClusteredCIs(testSamples),
    transformedTest: computeSourceClusteredCIs(transformedTestSamples),
    originalTest: computeSourceClusteredCIs(originalTestSamples),
  };

  const reliabilityDiagram: ReliabilityBin[] = computeReliabilityDiagram(testSamples, 10);
  const scoreDistribution: ScoreDistributionBin[] = computeScoreDistribution(testSamples, 10);
  const perDomain: Record<string, FullMetricBlock> = {};
  for (const dom of new Set(allSamples.map((s) => s.domain))) {
    perDomain[dom] = computeFullMetrics(allSamples.filter((s) => s.domain === dom));
  }

  const perGenerator: Record<string, FullMetricBlock> = {};
  for (const gen of byGenerator.keys()) {
    perGenerator[gen] = gen === 'camera_pre2019'
      ? computeFullMetrics(allSamples.filter((s) => s.generator === gen))
      : computeFullMetrics(allSamples.filter((s) => s.generator === gen || s.label === 'real'));
  }

  // Leave-one-generator-out CV (calibration sees only OTHER generators + calibration real photos)
  const aiGenerators = [...byGenerator.keys()].filter((g) => byGenerator.get(g)![0]?.label === 'ai');
  const heldOutGenerators: Record<string, { temperature: number; metrics: FullMetricBlock }> = {};
  for (const heldGen of aiGenerators) {
    const logoCal = rawRecords
      .filter(
        (r) =>
          (r.label === 'real' && r.split === 'calibration') ||
          (r.label === 'ai' && r.generator !== heldGen && (r.degradation === 'original' || r.degradation === 'jpeg_q75'))
      )
      .filter((r) => r.degradation === 'original' || r.degradation === 'jpeg_q75')
      .map((r) => ({ y: r.y, logit: r.rawLogit }));
    const fit = fitTemperatureScaling(logoCal);
    const logoTest = rawRecords
      .filter((r) => (r.generator === heldGen) || (r.label === 'real' && r.split === 'test'))
      .map((r) => {
        const { calibratedProb, band } = classifySample(r.rawLogit, fit.temperature);
        return { y: r.y, calibratedProb, band, originalSourceId: r.originalSourceId };
      });
    heldOutGenerators[heldGen] = {
      temperature: fit.temperature,
      metrics: computeFullMetrics(logoTest),
    };
  }

  const perDegradation: Record<string, FullMetricBlock> = {};
  for (const deg of executedDegradations) {
    perDegradation[deg] = computeFullMetrics(allSamples.filter((s) => s.degradation === deg));
  }

  const realBaseCount = manifest.filter((m) => m.label === 'real').length;
  const measuredFpr = overallTest.fprReal ?? overall.fprReal ?? 1;
  const { advisoryOnly, advisoryReason } = evaluateAdvisoryDecision({
    benchmarkEligible: verification.benchmarkEligible,
    baseCount: manifest.length,
    realBaseCount,
    aiGeneratorFamiliesCount: aiGenerators.length,
    localFixtureCount: verification.localFixtureCount,
    measuredFpr,
    sourceClusteredFprCi: sourceClusteredCi95.test.ci95.fprReal,
  });
  const evaluatedAt = new Date().toISOString().slice(0, 10);

  const modelMetaOut = {
    id: classifier.descriptor.id,
    name: classifier.descriptor.displayName,
    repoId: classifier.descriptor.repoId,
    revision: classifier.descriptor.revision,
    version: isPrimaryModel ? modelHealth.modelVersion : '1.0-int8',
    sha256: classifier.descriptor.expectedSha256 ?? modelHealth.modelChecksum,
    license: classifier.descriptor.license,
    role: classifier.descriptor.recommendedRole,
  };

  const gitInfo = await getGitInfo();
  const traceability: EvalTraceability = {
    gitCommit: gitInfo.gitCommit,
    gitDirty: gitInfo.gitDirty,
    ...computeCurrentCodeHashes(manifestPath, modelMetaOut.sha256 ?? null),
  };

  const results = {
    schemaVersion: 4,
    evaluatedAt,
    traceability,
    model: modelMetaOut,
    uncertainBand: [DEFAULT_UNCERTAIN_LOW, DEFAULT_UNCERTAIN_HIGH],
    dataset: {
      manifestPath: manifestRelPath,
      targetCount: verification.targetCount,
      targetMet: verification.targetMet,
      benchmarkEligible: verification.benchmarkEligible,
      nearDuplicateCheckExecuted: verification.nearDuplicateCheckExecuted,
      nearDuplicateCheckedCount: verification.nearDuplicateCheckedCount,
      crossSplitNearDuplicateLeaks: verification.crossSplitNearDuplicateLeaks.length,
      dhashFailures: verification.dhashFailures.length,
      baseCount: manifest.length,
      realBaseCount,
      aiBaseCount: manifest.filter((m) => m.label === 'ai').length,
      localFixtureCount: verification.localFixtureCount,
      splitCounts: verification.splitCounts,
      totalEvaluatedVariants: allSamples.length,
      attemptedDegradations: DEGRADATIONS,
      degradations: executedDegradations,
      failedDegradations,
      degradationStatus,
      generators: Object.fromEntries([...byGenerator.entries()].map(([k, v]) => [k, v.length])),
      realPhotoDateRange: {
        earliest: manifest.filter((m) => m.label === 'real').map((m) => m.uploadDate.slice(0, 10)).sort()[0] ?? null,
        latest: manifest.filter((m) => m.label === 'real').map((m) => m.uploadDate.slice(0, 10)).sort().slice(-1)[0] ?? null,
      },
      leakagePrevention: 'Shared deterministic sha256(originalSourceId) split from build-eval-dataset.ts BEFORE generating degraded variants; verified zero cross-split source/hash/near-duplicate (dHash64) leaks; plus leave-one-generator-out CV.',
      caveat: `Small reproducible regression evaluation set (${manifest.length} base images, ${allSamples.length} evaluated variants across ${executedDegradations.length}/${DEGRADATIONS.length} executed degradations; target 1,000 NOT met). NOT a substitute for large-scale benchmark validation.`,
    },
    calibration: {
      method: 'temperature-scaling',
      fitSplit: 'calibration (original + jpeg_q75, source-disjoint from validation and test)',
      calibrationSamples: calItems.length,
      temperature: calFit.temperature,
      nllBefore: calFit.nllBefore,
      nllAfter: calFit.nllAfter,
      comparison: calComparison,
    },
    advisoryOnly,
    advisoryReason,
    overall,
    overallOriginal,
    overallTransformed,
    overallValidation,
    overallTest,
    overallOriginalTest,
    overallTransformedTest,
    sourceClusteredCi95,
    reliabilityDiagram,
    scoreDistribution,
    perDomain,
    perGenerator,
    heldOutGenerators,
    perDegradation,
  };

  const outBaseDir = outputDir ?? process.cwd();
  fs.mkdirSync(outBaseDir, { recursive: true });
  const jsonOutPath = outputDir
    ? path.join(outBaseDir, isPrimaryModel ? 'evaluation-results.json' : `evaluation-results-${classifier.descriptor.id}.json`)
    : isPrimaryModel
      ? 'docs/evaluation-results.json'
      : `docs/evaluation-results-${classifier.descriptor.id}.json`;
  const mdOutPath = outputDir
    ? path.join(outBaseDir, isPrimaryModel ? 'EVALUATION.md' : `EVALUATION-${classifier.descriptor.id}.md`)
    : isPrimaryModel
      ? 'docs/EVALUATION.md'
      : `docs/EVALUATION-${classifier.descriptor.id}.md`;

  // Preserve historical snapshot before overwriting an existing repo report
  if (!outputDir && fs.existsSync(jsonOutPath)) {
    fs.mkdirSync('docs/evaluation-history', { recursive: true });
    const prev = JSON.parse(fs.readFileSync(jsonOutPath, 'utf8')) as { evaluatedAt?: string; schemaVersion?: number; model?: { id?: string } };
    const stamp = `${prev.evaluatedAt ?? 'prev'}-v${prev.schemaVersion ?? 2}-${prev.model?.id ?? classifier.descriptor.id}`;
    const histPath = `docs/evaluation-history/${stamp}.json`;
    if (!fs.existsSync(histPath)) {
      fs.copyFileSync(jsonOutPath, histPath);
      console.log(`Preserved historical evaluation snapshot at ${histPath}`);
    }
  }
  fs.writeFileSync(jsonOutPath, JSON.stringify(results, null, 2));

  const md: string[] = [
    '# MetaScope AI Classifier Evaluation Report',
    '',
    `- **Evaluated Date:** ${evaluatedAt}`,
    `- **Model:** \`${modelMetaOut.name}\` (\`${modelMetaOut.id}\`) v${modelMetaOut.version} (${modelMetaOut.license})`,
    `- **SHA-256:** \`${modelMetaOut.sha256}\``,
    `- **Manifest:** \`${manifestRelPath}\` (shared splits: \`${JSON.stringify(verification.splitCounts)}\`)`,
    `- **Base Dataset:** ${results.dataset.baseCount} images (${realBaseCount} pre-2019 real Wikimedia Commons photos [${results.dataset.realPhotoDateRange.earliest} to ${results.dataset.realPhotoDateRange.latest}], ${results.dataset.aiBaseCount} AI-generated images across ${aiGenerators.length} generators; target 1,000 NOT met)`,
    `- **Total Evaluated Variants:** ${allSamples.length} (${executedDegradations.length}/${DEGRADATIONS.length} degradations executed; source-level split & dHash64 near-duplicate check performed BEFORE degradations)`,
    `- **Failed / Unsupported Degradations:** ${failedDegradations.length > 0 ? failedDegradations.map((d) => `\`${d}\` (${degradationStatus[d].failed}/${degradationStatus[d].attempted} failed)`).join(', ') : 'None'}`,
    `- **Uncertain Band:** \`[${DEFAULT_UNCERTAIN_LOW}, ${DEFAULT_UNCERTAIN_HIGH}]\` → mapped to \`Inconclusive\``,
    `- **Calibration:** Temperature scaling \`T = ${calFit.temperature}\` (NLL \`${calFit.nllBefore}\` → \`${calFit.nllAfter}\` on ${calItems.length} calibration samples)`,
    `- **Traceability:** commit=\`${traceability.gitCommit ?? 'unavailable'}\` · manifest=\`${traceability.manifestSha256.slice(0, 12)}…\` · evalScript=\`${traceability.evalScriptSha256.slice(0, 12)}…\``,
    `- **Default Mode:** \`${advisoryOnly ? 'ADVISORY ONLY' : 'Active probabilistic band'}\` — ${advisoryReason}`,
    '',
    '> **Honesty & sample-size warning:** Every number below was measured directly by running `npx tsx scripts/eval-ai-detector.ts` on `' + manifestRelPath + '`. With only ' + results.dataset.baseCount + ' base images (' + realBaseCount + ' real), transformed copies share source correlation and the classifier **remains in advisory-only mode** until a benchmark-eligible dataset (≥500 real, ≥500 AI, ≥10 generator families, external verified sources) passes.',
    '',
    '## Overall Summary (Originals vs. Transformed Variants Separated)',
    '',
    '| Slice | N (real/ai) | Acc (≥0.50) | Prec (>0.65) | Recall (>0.65) | Spec (<0.35) | FPR (>0.65) | FNR (<0.35) | F1 (>0.65) | AUROC | AUPRC | Brier | ECE | Uncertain |',
    '| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |',
  ];

  const row = (name: string, m: FullMetricBlock) =>
    `| ${name} | ${m.count} (${m.realCount}/${m.aiCount}) | ${fmtPct(m.accuracyAt05)} | ${fmtPct(m.precisionAtBand)} | ${fmtPct(m.recallAtBand)} | ${fmtPct(m.specificityAtBand)} | ${fmtPct(m.fprReal)} | ${fmtPct(m.fnrAi)} | ${fmtNum(m.f1AtBand)} | ${fmtNum(m.auroc)} | ${fmtNum(m.auprc)} | ${fmtNum(m.brier)} | ${fmtNum(m.ece)} | ${fmtPct(m.uncertainRate)} |`;

  const scTest = sourceClusteredCi95.test;
  const scOrigTest = sourceClusteredCi95.originalTest;

  md.push(
    row('All variants (cal + val + test)', overall),
    row('Originals only (cal + val + test)', overallOriginal),
    row('Transformed only (cal + val + test)', overallTransformed),
    row('Validation split (all variants)', overallValidation),
    row('Held-out test (all variants)', overallTest),
    row('Held-out test (originals only)', overallOriginalTest),
    row('Held-out test (transformed only)', overallTransformedTest),
    '',
    '## Confusion Matrix & Confidence Intervals (Held-out Test)',
    '',
    `- **TP (>0.65):** ${overallTest.tpBand} · **FP (>0.65):** ${overallTest.fpBand} · **TN (<0.35):** ${overallTest.tnBand} · **FN (<0.35):** ${overallTest.fnBand}`,
    `- **Inconclusive [0.35, 0.65]:** ${overallTest.uncertainReal} real, ${overallTest.uncertainAi} AI`,
    `- **Source-Clustered Bootstrap 95% CIs (all test variants, ${scTest.clusterCount} source clusters = ${scTest.realClusterCount} real / ${scTest.aiClusterCount} AI, ${scTest.iterations} iterations, seed ${scTest.seed}):** FPR ${fmtCi(scTest.ci95.fprReal)} · FNR ${fmtCi(scTest.ci95.fnrAi)} · Recall ${fmtCi(scTest.ci95.recallAtBand)} · Specificity ${fmtCi(scTest.ci95.specificityAtBand)} · Precision ${fmtCi(scTest.ci95.precisionAtBand)} · Acc@0.50 ${fmtCi(scTest.ci95.accuracyAt05)} · AUROC ${fmtCi(scTest.ci95.auroc)}`,
    `- **Source-Clustered Bootstrap 95% CIs (test originals only, ${scOrigTest.clusterCount} clusters):** FPR ${fmtCi(scOrigTest.ci95.fprReal)} · Recall ${fmtCi(scOrigTest.ci95.recallAtBand)} · Specificity ${fmtCi(scOrigTest.ci95.specificityAtBand)} · AUROC ${fmtCi(scOrigTest.ci95.auroc)}`,
    `- **Naive per-variant Wilson 95% CIs (upper-bound optimism caveat):** FPR ${fmtCi(overallTest.ci95.fprReal)} · Recall ${fmtCi(overallTest.ci95.recallAtBand)} · Specificity ${fmtCi(overallTest.ci95.specificityAtBand)} · Acc@0.50 ${fmtCi(overallTest.ci95.accuracyAt05)}`,
    '',
    '## Leave-One-Generator-Out (Unseen Generator Cross-Validation)',
    '',
    '| Held-out Generator | Fitted T | N (real/ai) | Recall (>0.65) | FPR (>0.65) | FNR (<0.35) | AUROC | AUPRC | Brier | Uncertain |',
    '| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |'
  );
  for (const [gen, item] of Object.entries(heldOutGenerators)) {
    const m = item.metrics;
    md.push(
      `| \`${gen}\` | ${item.temperature} | ${m.count} (${m.realCount}/${m.aiCount}) | ${fmtPct(m.recallAtBand)} | ${fmtPct(m.fprReal)} | ${fmtPct(m.fnrAi)} | ${fmtNum(m.auroc)} | ${fmtNum(m.auprc)} | ${fmtNum(m.brier)} | ${fmtPct(m.uncertainRate)} |`
    );
  }

  md.push(
    '',
    '## Per-Generator Breakdown (paired vs. all pre-2019 real photos)',
    '',
    '| Generator | N (real/ai) | Precision (>0.65) | Recall (>0.65) | FPR (>0.65) | AUROC | AUPRC | Mean p(AI) | Uncertain |',
    '| --- | --- | --- | --- | --- | --- | --- | --- | --- |'
  );
  for (const [gen, m] of Object.entries(perGenerator)) {
    md.push(
      `| \`${gen}\` | ${m.count} (${m.realCount}/${m.aiCount}) | ${fmtPct(m.precisionAtBand)} | ${fmtPct(m.recallAtBand)} | ${fmtPct(m.fprReal)} | ${fmtNum(m.auroc)} | ${fmtNum(m.auprc)} | ${fmtPct(gen === 'camera_pre2019' ? m.meanCalibratedProbReal : m.meanCalibratedProbAi)} | ${fmtPct(m.uncertainRate)} |`
    );
  }

  md.push(
    '',
    '## Robustness by Degradation (Executed vs. Failed/Unsupported)',
    '',
    '| Degradation | Status | Succeeded/Attempted | Recall (>0.65) | Spec (<0.35) | FPR (>0.65) | AUROC | AUPRC | Brier | ECE | Uncertain |',
    '| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |'
  );
  for (const deg of DEGRADATIONS) {
    const st = degradationStatus[deg];
    const m = perDegradation[deg];
    if (!m || st.succeeded === 0) {
      const errNote = st.failureSamples[0]?.error?.replace(/\|/g, '/') ?? 'Failed or unsupported codec';
      md.push(`| \`${deg}\` | FAILED / UNSUPPORTED | ${st.succeeded}/${st.attempted} | — | — | — | — | — | — | — | ${errNote.slice(0, 80)} |`);
    } else {
      const statusLabel = st.failed > 0 ? 'PARTIAL' : 'OK';
      md.push(
        `| \`${deg}\` | ${statusLabel} | ${st.succeeded}/${st.attempted} | ${fmtPct(m.recallAtBand)} | ${fmtPct(m.specificityAtBand)} | ${fmtPct(m.fprReal)} | ${fmtNum(m.auroc)} | ${fmtNum(m.auprc)} | ${fmtNum(m.brier)} | ${fmtNum(m.ece)} | ${fmtPct(m.uncertainRate)} |`
      );
    }
  }

  md.push(
    '',
    '## Reliability Diagram (Held-out Test)',
    '',
    '| Bin | Count | Mean Confidence | Empirical AI Rate | Gap |',
    '| --- | --- | --- | --- | --- |',
    ...reliabilityDiagram.map(
      (b) => `| [${b.lo.toFixed(1)}, ${b.hi.toFixed(1)}] | ${b.count} | ${fmtPct(b.meanConfidence)} | ${fmtPct(b.empiricalPositiveRate)} | ${b.calibrationGap === null ? '—' : b.calibrationGap.toFixed(4)} |`
    ),
    '',
    '## Score Distribution (Held-out Test)',
    '',
    '| Bin | Real | AI |',
    '| --- | --- | --- |',
    ...scoreDistribution.map(
      (b) => `| [${b.lo.toFixed(1)}, ${b.hi.toFixed(1)}] | ${b.realCount} | ${b.aiCount} |`
    ),
    '',
    '## Dataset Provenance & Methodology',
    '',
    `- Source URLs, licenses, upload dates, shared splits, and SHA-256 checksums are recorded in \`${manifestRelPath}\`.`,
    '- Calibration, validation, and test splits are partitioned strictly by `originalSourceId` **before** generating transformations and verified with `--check-near-duplicates` (64-bit perceptual dHash).',
    '- Failed or unsupported codec transformations (such as AVIF when the ffmpeg AVIF muxer is absent) are explicitly logged and excluded from `dataset.degradations` — never silently substituted.',
    '- Stratified source-clustered bootstrap resamples entire `originalSourceId` clusters so transformed copies are never treated as independent originals.',
    '- Calibration comparison reports identity, temperature scaling, and Platt scaling NLL on the calibration split.',
    '- Leave-one-generator-out CV fits temperature scaling without seeing any sample from the held-out AI generator.',
    ''
  );

  fs.writeFileSync(mdOutPath, md.join('\n'));
  console.log(`\nSaved ${jsonOutPath} and ${mdOutPath}`);
  console.log(JSON.stringify({
    evaluatedAt,
    modelId: modelMetaOut.id,
    executedDegradations: executedDegradations.length,
    failedDegradations,
    temperature: calFit.temperature,
    advisoryOnly,
    advisoryReason,
    overallOriginalTest: { count: overallOriginalTest.count, fprReal: overallOriginalTest.fprReal, recallAtBand: overallOriginalTest.recallAtBand, auroc: overallOriginalTest.auroc },
    overallTransformedTest: { count: overallTransformedTest.count, fprReal: overallTransformedTest.fprReal, recallAtBand: overallTransformedTest.recallAtBand, auroc: overallTransformedTest.auroc },
  }, null, 2));
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
