export interface EvalSamplePoint {
  y: 0 | 1;
  calibratedProb: number;
  band: 'likely_ai' | 'inconclusive' | 'no_ai_evidence';
  originalSourceId?: string;
}

export interface ConfidenceInterval {
  low: number;
  high: number;
}

export interface FullMetricBlock {
  count: number;
  realCount: number;
  aiCount: number;
  tpBand: number;
  fpBand: number;
  tnBand: number;
  fnBand: number;
  uncertainReal: number;
  uncertainAi: number;
  accuracyAtBand: number | null;
  accuracyAt05: number | null;
  precisionAtBand: number | null;
  recallAtBand: number | null;
  specificityAtBand: number | null;
  fprReal: number | null;
  fnrAi: number | null;
  f1AtBand: number | null;
  precisionAt05: number | null;
  recallAt05: number | null;
  specificityAt05: number | null;
  fprRealAt05: number | null;
  fnrAiAt05: number | null;
  f1At05: number | null;
  auroc: number | null;
  auprc: number | null;
  brier: number | null;
  ece: number | null;
  meanCalibratedProbReal: number | null;
  meanCalibratedProbAi: number | null;
  uncertainRate: number | null;
  ci95: {
    fprReal: ConfidenceInterval | null;
    fnrAi: ConfidenceInterval | null;
    precisionAtBand: ConfidenceInterval | null;
    recallAtBand: ConfidenceInterval | null;
    specificityAtBand: ConfidenceInterval | null;
    accuracyAt05: ConfidenceInterval | null;
  };
}

export interface ReliabilityBin {
  binIndex: number;
  lo: number;
  hi: number;
  count: number;
  meanConfidence: number | null;
  empiricalPositiveRate: number | null;
  calibrationGap: number | null;
}

export interface ScoreDistributionBin {
  lo: number;
  hi: number;
  realCount: number;
  aiCount: number;
}

export interface CalibrationFitResult {
  method: 'none' | 'temperature-scaling' | 'platt-scaling';
  temperature: number;
  plattA: number;
  plattB: number;
  nllBefore: number;
  nllAfter: number;
  sampleCount: number;
}

function round4(n: number | null): number | null {
  if (n === null || !Number.isFinite(n)) return null;
  return Number(n.toFixed(4));
}

function stableSigmoid(x: number): number {
  if (x >= 0) {
    const z = Math.exp(-x);
    return 1 / (1 + z);
  }
  const z = Math.exp(x);
  return z / (1 + z);
}

/**
 * Wilson score 95% confidence interval for a binomial proportion k / n.
 */
export function wilsonConfidenceInterval(k: number, n: number, z = 1.959964): ConfidenceInterval | null {
  if (n <= 0 || k < 0 || k > n) return null;
  const p = k / n;
  const z2 = z * z;
  const denom = 1 + z2 / n;
  const center = (p + z2 / (2 * n)) / denom;
  const margin = (z * Math.sqrt((p * (1 - p) + z2 / (4 * n)) / n)) / denom;
  return {
    low: Number(Math.max(0, center - margin).toFixed(4)),
    high: Number(Math.min(1, center + margin).toFixed(4)),
  };
}

export function computeAuroc(samples: EvalSamplePoint[]): number | null {
  const pos = samples.filter((s) => s.y === 1).map((s) => s.calibratedProb);
  const neg = samples.filter((s) => s.y === 0).map((s) => s.calibratedProb);
  if (pos.length === 0 || neg.length === 0) return null;
  let wins = 0;
  for (const p of pos) {
    for (const n of neg) {
      if (p > n) wins += 1;
      else if (p === n) wins += 0.5;
    }
  }
  return wins / (pos.length * neg.length);
}

/**
 * Area under the Precision-Recall curve (average precision, step-wise integration).
 */
export function computeAuprc(samples: EvalSamplePoint[]): number | null {
  const posTotal = samples.filter((s) => s.y === 1).length;
  if (posTotal === 0 || samples.length === 0) return null;
  const sorted = [...samples].sort((a, b) => b.calibratedProb - a.calibratedProb);
  let tp = 0;
  let fp = 0;
  let prevRecall = 0;
  let area = 0;
  for (const s of sorted) {
    if (s.y === 1) tp += 1;
    else fp += 1;
    const recall = tp / posTotal;
    const precision = tp / (tp + fp);
    area += (recall - prevRecall) * precision;
    prevRecall = recall;
  }
  return area;
}

export function computeEce(samples: EvalSamplePoint[], bins = 10): number | null {
  if (samples.length === 0) return null;
  let ece = 0;
  for (let b = 0; b < bins; b += 1) {
    const lo = b / bins;
    const hi = (b + 1) / bins;
    const bucket = samples.filter((s) =>
      b === bins - 1 ? s.calibratedProb >= lo && s.calibratedProb <= hi : s.calibratedProb >= lo && s.calibratedProb < hi
    );
    if (bucket.length === 0) continue;
    const avgConf = bucket.reduce((acc, s) => acc + s.calibratedProb, 0) / bucket.length;
    const avgAcc = bucket.reduce((acc, s) => acc + s.y, 0) / bucket.length;
    ece += (bucket.length / samples.length) * Math.abs(avgAcc - avgConf);
  }
  return ece;
}

export function computeReliabilityDiagram(samples: EvalSamplePoint[], bins = 10): ReliabilityBin[] {
  const result: ReliabilityBin[] = [];
  for (let b = 0; b < bins; b += 1) {
    const lo = Number((b / bins).toFixed(2));
    const hi = Number(((b + 1) / bins).toFixed(2));
    const bucket = samples.filter((s) =>
      b === bins - 1 ? s.calibratedProb >= lo && s.calibratedProb <= hi : s.calibratedProb >= lo && s.calibratedProb < hi
    );
    if (bucket.length === 0) {
      result.push({
        binIndex: b,
        lo,
        hi,
        count: 0,
        meanConfidence: null,
        empiricalPositiveRate: null,
        calibrationGap: null,
      });
      continue;
    }
    const meanConf = bucket.reduce((acc, s) => acc + s.calibratedProb, 0) / bucket.length;
    const empPos = bucket.reduce((acc, s) => acc + s.y, 0) / bucket.length;
    result.push({
      binIndex: b,
      lo,
      hi,
      count: bucket.length,
      meanConfidence: round4(meanConf),
      empiricalPositiveRate: round4(empPos),
      calibrationGap: round4(empPos - meanConf),
    });
  }
  return result;
}

export function computeScoreDistribution(samples: EvalSamplePoint[], bins = 10): ScoreDistributionBin[] {
  const result: ScoreDistributionBin[] = [];
  for (let b = 0; b < bins; b += 1) {
    const lo = Number((b / bins).toFixed(2));
    const hi = Number(((b + 1) / bins).toFixed(2));
    const bucket = samples.filter((s) =>
      b === bins - 1 ? s.calibratedProb >= lo && s.calibratedProb <= hi : s.calibratedProb >= lo && s.calibratedProb < hi
    );
    result.push({
      lo,
      hi,
      realCount: bucket.filter((s) => s.y === 0).length,
      aiCount: bucket.filter((s) => s.y === 1).length,
    });
  }
  return result;
}

function nllFromParams(items: Array<{ y: 0 | 1; logit: number }>, a: number, b: number): number {
  let sum = 0;
  for (const item of items) {
    const p = Math.min(1 - 1e-6, Math.max(1e-6, stableSigmoid(a * item.logit + b)));
    sum += -(item.y * Math.log(p) + (1 - item.y) * Math.log(1 - p));
  }
  return sum / Math.max(1, items.length);
}

export function fitTemperatureScaling(items: Array<{ y: 0 | 1; logit: number }>): CalibrationFitResult {
  const nllBefore = nllFromParams(items, 1, 0);
  if (items.length < 4) {
    return {
      method: 'temperature-scaling',
      temperature: 1.0,
      plattA: 1.0,
      plattB: 0.0,
      nllBefore: round4(nllBefore) ?? 0,
      nllAfter: round4(nllBefore) ?? 0,
      sampleCount: items.length,
    };
  }
  let bestT = 1.0;
  let bestNll = nllBefore;
  for (let t = 0.25; t <= 4.0001; t += 0.05) {
    const val = nllFromParams(items, 1 / t, 0);
    if (val < bestNll) {
      bestNll = val;
      bestT = t;
    }
  }
  const roundedT = Number(bestT.toFixed(2));
  return {
    method: 'temperature-scaling',
    temperature: roundedT,
    plattA: Number((1 / roundedT).toFixed(4)),
    plattB: 0,
    nllBefore: round4(nllBefore) ?? 0,
    nllAfter: round4(bestNll) ?? 0,
    sampleCount: items.length,
  };
}

/**
 * Fits L2-regularized Platt scaling p = sigmoid(a * logit + b) via damped gradient descent.
 * Requires >= 8 samples with both classes represented; otherwise falls back to identity.
 */
export function fitPlattScaling(items: Array<{ y: 0 | 1; logit: number }>, l2 = 0.02): CalibrationFitResult {
  const nllBefore = nllFromParams(items, 1, 0);
  const pos = items.filter((i) => i.y === 1).length;
  const neg = items.length - pos;
  if (items.length < 8 || pos === 0 || neg === 0) {
    return {
      method: 'platt-scaling',
      temperature: 1.0,
      plattA: 1.0,
      plattB: 0.0,
      nllBefore: round4(nllBefore) ?? 0,
      nllAfter: round4(nllBefore) ?? 0,
      sampleCount: items.length,
    };
  }

  let a = 1.0;
  let b = 0.0;
  const lr = 0.05;
  const n = items.length;
  for (let iter = 0; iter < 400; iter += 1) {
    let gradA = l2 * (a - 1.0);
    let gradB = l2 * b;
    for (const item of items) {
      const p = stableSigmoid(a * item.logit + b);
      const err = p - item.y;
      gradA += (err * item.logit) / n;
      gradB += err / n;
    }
    a = Math.max(0.05, Math.min(8, a - lr * gradA));
    b = Math.max(-5, Math.min(5, b - lr * gradB));
  }
  const nllAfter = nllFromParams(items, a, b);
  return {
    method: 'platt-scaling',
    temperature: Number((1 / a).toFixed(4)),
    plattA: Number(a.toFixed(4)),
    plattB: Number(b.toFixed(4)),
    nllBefore: round4(nllBefore) ?? 0,
    nllAfter: round4(nllAfter) ?? 0,
    sampleCount: items.length,
  };
}

export function compareCalibrationMethods(items: Array<{ y: 0 | 1; logit: number }>): {
  none: CalibrationFitResult;
  temperatureScaling: CalibrationFitResult;
  plattScaling: CalibrationFitResult;
  best: CalibrationFitResult;
} {
  const nllNone = round4(nllFromParams(items, 1, 0)) ?? 0;
  const none: CalibrationFitResult = {
    method: 'none',
    temperature: 1.0,
    plattA: 1.0,
    plattB: 0.0,
    nllBefore: nllNone,
    nllAfter: nllNone,
    sampleCount: items.length,
  };
  const temperatureScaling = fitTemperatureScaling(items);
  const plattScaling = fitPlattScaling(items);
  // Require strict improvement (>0.002 NLL) to prefer a fitted calibrator over simpler baseline
  let best = none;
  if (temperatureScaling.nllAfter < best.nllAfter - 0.002) {
    best = temperatureScaling;
  }
  if (plattScaling.nllAfter < best.nllAfter - 0.002 && items.length >= 20) {
    best = plattScaling;
  }
  return { none, temperatureScaling, plattScaling, best };
}

function f1Score(precision: number | null, recall: number | null): number | null {
  if (precision === null || recall === null || precision + recall === 0) return null;
  return (2 * precision * recall) / (precision + recall);
}

export function computeFullMetrics(samples: EvalSamplePoint[]): FullMetricBlock {
  const real = samples.filter((s) => s.y === 0);
  const ai = samples.filter((s) => s.y === 1);

  const tpBand = ai.filter((s) => s.band === 'likely_ai').length;
  const fpBand = real.filter((s) => s.band === 'likely_ai').length;
  const tnBand = real.filter((s) => s.band === 'no_ai_evidence').length;
  const fnBand = ai.filter((s) => s.band === 'no_ai_evidence').length;
  const uncertainReal = real.filter((s) => s.band === 'inconclusive').length;
  const uncertainAi = ai.filter((s) => s.band === 'inconclusive').length;
  const decidedCount = tpBand + fpBand + tnBand + fnBand;

  const tp05 = ai.filter((s) => s.calibratedProb >= 0.5).length;
  const fp05 = real.filter((s) => s.calibratedProb >= 0.5).length;
  const tn05 = real.filter((s) => s.calibratedProb < 0.5).length;
  const fn05 = ai.filter((s) => s.calibratedProb < 0.5).length;

  const precisionAtBandRaw = tpBand + fpBand > 0 ? tpBand / (tpBand + fpBand) : null;
  const recallAtBandRaw = ai.length > 0 ? tpBand / ai.length : null;
  const specificityAtBandRaw = real.length > 0 ? tnBand / real.length : null;
  const precisionAt05Raw = tp05 + fp05 > 0 ? tp05 / (tp05 + fp05) : null;
  const recallAt05Raw = ai.length > 0 ? tp05 / ai.length : null;
  const specificityAt05Raw = real.length > 0 ? tn05 / real.length : null;

  const brier =
    samples.length > 0
      ? samples.reduce((acc, s) => acc + (s.calibratedProb - s.y) ** 2, 0) / samples.length
      : null;

  return {
    count: samples.length,
    realCount: real.length,
    aiCount: ai.length,
    tpBand,
    fpBand,
    tnBand,
    fnBand,
    uncertainReal,
    uncertainAi,
    accuracyAtBand: round4(decidedCount > 0 ? (tpBand + tnBand) / decidedCount : null),
    accuracyAt05: round4(samples.length > 0 ? (tp05 + tn05) / samples.length : null),
    precisionAtBand: round4(precisionAtBandRaw),
    recallAtBand: round4(recallAtBandRaw),
    specificityAtBand: round4(specificityAtBandRaw),
    fprReal: round4(real.length > 0 ? fpBand / real.length : null),
    fnrAi: round4(ai.length > 0 ? fnBand / ai.length : null),
    f1AtBand: round4(f1Score(precisionAtBandRaw, recallAtBandRaw)),
    precisionAt05: round4(precisionAt05Raw),
    recallAt05: round4(recallAt05Raw),
    specificityAt05: round4(specificityAt05Raw),
    fprRealAt05: round4(real.length > 0 ? fp05 / real.length : null),
    fnrAiAt05: round4(ai.length > 0 ? fn05 / ai.length : null),
    f1At05: round4(f1Score(precisionAt05Raw, recallAt05Raw)),
    auroc: round4(computeAuroc(samples)),
    auprc: round4(computeAuprc(samples)),
    brier: round4(brier),
    ece: round4(computeEce(samples, 10)),
    meanCalibratedProbReal: round4(
      real.length > 0 ? real.reduce((a, s) => a + s.calibratedProb, 0) / real.length : null
    ),
    meanCalibratedProbAi: round4(
      ai.length > 0 ? ai.reduce((a, s) => a + s.calibratedProb, 0) / ai.length : null
    ),
    uncertainRate: round4(samples.length > 0 ? (uncertainReal + uncertainAi) / samples.length : null),
    ci95: {
      fprReal: real.length > 0 ? wilsonConfidenceInterval(fpBand, real.length) : null,
      fnrAi: ai.length > 0 ? wilsonConfidenceInterval(fnBand, ai.length) : null,
      precisionAtBand: tpBand + fpBand > 0 ? wilsonConfidenceInterval(tpBand, tpBand + fpBand) : null,
      recallAtBand: ai.length > 0 ? wilsonConfidenceInterval(tpBand, ai.length) : null,
      specificityAtBand: real.length > 0 ? wilsonConfidenceInterval(tnBand, real.length) : null,
      accuracyAt05: samples.length > 0 ? wilsonConfidenceInterval(tp05 + tn05, samples.length) : null,
    },
  };
}

export interface SourceClusteredBootstrapResult {
  method: 'stratified-source-cluster-bootstrap';
  iterations: number;
  seed: number;
  clusterCount: number;
  realClusterCount: number;
  aiClusterCount: number;
  mixedLabelClusterCount: number;
  mixedLabelClusters: string[];
  error: string | null;
  ci95: {
    fprReal: ConfidenceInterval | null;
    fnrAi: ConfidenceInterval | null;
    precisionAtBand: ConfidenceInterval | null;
    recallAtBand: ConfidenceInterval | null;
    specificityAtBand: ConfidenceInterval | null;
    accuracyAt05: ConfidenceInterval | null;
    auroc: ConfidenceInterval | null;
  };
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function percentileCi(values: number[]): ConfidenceInterval | null {
  if (values.length < 20) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const loIdx = Math.max(0, Math.floor(0.025 * (sorted.length - 1)));
  const hiIdx = Math.min(sorted.length - 1, Math.ceil(0.975 * (sorted.length - 1)));
  return {
    low: Number(sorted[loIdx].toFixed(4)),
    high: Number(sorted[hiIdx].toFixed(4)),
  };
}

const NULL_CLUSTERED_CI = {
  fprReal: null,
  fnrAi: null,
  precisionAtBand: null,
  recallAtBand: null,
  specificityAtBand: null,
  accuracyAt05: null,
  auroc: null,
};

/**
 * Computes stratified source-clustered bootstrap 95% confidence intervals.
 * All transformed variants sharing the same `originalSourceId` are resampled together
 * as a single cluster so degraded copies are never treated as independent originals.
 * Rejects mixed-label source clusters explicitly (returns null CIs and error).
 */
export function computeSourceClusteredCIs(
  samples: EvalSamplePoint[],
  options?: { iterations?: number; seed?: number }
): SourceClusteredBootstrapResult {
  const iterations = Math.max(100, options?.iterations ?? 1000);
  const seed = options?.seed ?? 20261220;

  const clusterMap = new Map<string, EvalSamplePoint[]>();
  samples.forEach((s, idx) => {
    const key = s.originalSourceId?.trim() || `__singleton_${idx}`;
    const arr = clusterMap.get(key) ?? [];
    arr.push(s);
    clusterMap.set(key, arr);
  });

  const realClusters: EvalSamplePoint[][] = [];
  const aiClusters: EvalSamplePoint[][] = [];
  const mixedLabelClusters: string[] = [];

  for (const [key, cluster] of clusterMap.entries()) {
    const hasAi = cluster.some((s) => s.y === 1);
    const hasReal = cluster.some((s) => s.y === 0);
    if (hasAi && hasReal) {
      mixedLabelClusters.push(key);
    } else if (hasAi) {
      aiClusters.push(cluster);
    } else {
      realClusters.push(cluster);
    }
  }

  if (mixedLabelClusters.length > 0) {
    return {
      method: 'stratified-source-cluster-bootstrap',
      iterations,
      seed,
      clusterCount: clusterMap.size,
      realClusterCount: realClusters.length,
      aiClusterCount: aiClusters.length,
      mixedLabelClusterCount: mixedLabelClusters.length,
      mixedLabelClusters,
      error: `Mixed-label source cluster(s) detected (${mixedLabelClusters.length}): ${mixedLabelClusters.slice(0, 5).join(', ')}. Every originalSourceId must map to a single ground-truth label.`,
      ci95: { ...NULL_CLUSTERED_CI },
    };
  }

  if (realClusters.length < 2 || aiClusters.length < 2) {
    return {
      method: 'stratified-source-cluster-bootstrap',
      iterations,
      seed,
      clusterCount: clusterMap.size,
      realClusterCount: realClusters.length,
      aiClusterCount: aiClusters.length,
      mixedLabelClusterCount: 0,
      mixedLabelClusters: [],
      error: null,
      ci95: { ...NULL_CLUSTERED_CI },
    };
  }

  const rng = mulberry32(seed);
  const fprs: number[] = [];
  const fnrs: number[] = [];
  const precs: number[] = [];
  const recalls: number[] = [];
  const specs: number[] = [];
  const accs05: number[] = [];
  const aurocs: number[] = [];

  for (let i = 0; i < iterations; i += 1) {
    const boot: EvalSamplePoint[] = [];
    for (let r = 0; r < realClusters.length; r += 1) {
      const pick = realClusters[Math.floor(rng() * realClusters.length)];
      for (const s of pick) boot.push(s);
    }
    for (let a = 0; a < aiClusters.length; a += 1) {
      const pick = aiClusters[Math.floor(rng() * aiClusters.length)];
      for (const s of pick) boot.push(s);
    }

    let tpBand = 0;
    let fpBand = 0;
    let tnBand = 0;
    let fnBand = 0;
    let tp05 = 0;
    let tn05 = 0;
    let realTotal = 0;
    let aiTotal = 0;

    for (const s of boot) {
      if (s.y === 1) {
        aiTotal += 1;
        if (s.band === 'likely_ai') tpBand += 1;
        else if (s.band === 'no_ai_evidence') fnBand += 1;
        if (s.calibratedProb >= 0.5) tp05 += 1;
      } else {
        realTotal += 1;
        if (s.band === 'likely_ai') fpBand += 1;
        else if (s.band === 'no_ai_evidence') tnBand += 1;
        if (s.calibratedProb < 0.5) tn05 += 1;
      }
    }

    if (realTotal > 0) {
      fprs.push(fpBand / realTotal);
      specs.push(tnBand / realTotal);
    }
    if (aiTotal > 0) {
      fnrs.push(fnBand / aiTotal);
      recalls.push(tpBand / aiTotal);
    }
    if (tpBand + fpBand > 0) precs.push(tpBand / (tpBand + fpBand));
    if (boot.length > 0) accs05.push((tp05 + tn05) / boot.length);
    const auc = computeAuroc(boot);
    if (auc !== null) aurocs.push(auc);
  }

  return {
    method: 'stratified-source-cluster-bootstrap',
    iterations,
    seed,
    clusterCount: clusterMap.size,
    realClusterCount: realClusters.length,
    aiClusterCount: aiClusters.length,
    mixedLabelClusterCount: 0,
    mixedLabelClusters: [],
    error: null,
    ci95: {
      fprReal: percentileCi(fprs),
      fnrAi: percentileCi(fnrs),
      precisionAtBand: percentileCi(precs),
      recallAtBand: percentileCi(recalls),
      specificityAtBand: percentileCi(specs),
      accuracyAt05: percentileCi(accs05),
      auroc: percentileCi(aurocs),
    },
  };
}

/**
 * Pure advisory-only promotion gate driven strictly by benchmark eligibility,
 * minimum independent real base images, measured FPR, and the source-clustered
 * bootstrap FPR 95% CI upper bound (never falls back to naive per-variant Wilson CIs).
 */
export function evaluateAdvisoryDecision(params: {
  benchmarkEligible: boolean;
  baseCount: number;
  realBaseCount: number;
  aiGeneratorFamiliesCount: number;
  localFixtureCount: number;
  measuredFpr: number;
  sourceClusteredFprCi: ConfidenceInterval | null;
  minRealForPromotion?: number;
  maxFpr?: number;
  maxFprCiHigh?: number;
}): { advisoryOnly: boolean; advisoryReason: string } {
  const minReal = params.minRealForPromotion ?? 30;
  const maxFpr = params.maxFpr ?? 0.05;
  const maxFprCiHigh = params.maxFprCiHigh ?? 0.10;
  const pct = (v: number) => `${(v * 100).toFixed(1)}%`;

  if (!params.benchmarkEligible) {
    return {
      advisoryOnly: true,
      advisoryReason: `Display-only advisory mode: dataset is not benchmark-eligible (${params.baseCount}/1000 base images, ${params.realBaseCount} real, ${params.aiGeneratorFamiliesCount} generator families, ${params.localFixtureCount} local fixtures).`,
    };
  }
  if (params.realBaseCount < minReal) {
    return {
      advisoryOnly: true,
      advisoryReason: `Display-only advisory mode: only ${params.realBaseCount} real base photo(s) in eval set (minimum ${minReal} required before disabling advisory guard).`,
    };
  }
  if (params.measuredFpr > maxFpr) {
    return {
      advisoryOnly: true,
      advisoryReason: `Display-only advisory mode: measured false-positive rate on held-out real photos is ${pct(params.measuredFpr)} (>${pct(maxFpr)}).`,
    };
  }
  if (!params.sourceClusteredFprCi) {
    return {
      advisoryOnly: true,
      advisoryReason: 'Display-only advisory mode: source-clustered FPR 95% confidence interval is unavailable (insufficient independent source clusters or mixed-label cluster).',
    };
  }
  if (params.sourceClusteredFprCi.high > maxFprCiHigh) {
    return {
      advisoryOnly: true,
      advisoryReason: `Display-only advisory mode: source-clustered 95% CI upper bound for FPR (${pct(params.sourceClusteredFprCi.high)}) exceeds ${pct(maxFprCiHigh)}.`,
    };
  }
  return {
    advisoryOnly: false,
    advisoryReason: `Active probabilistic band: held-out real FPR ${pct(params.measuredFpr)} (source-clustered 95% CI [${pct(params.sourceClusteredFprCi.low)}, ${pct(params.sourceClusteredFprCi.high)}]).`,
  };
}

