import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import fsPromises from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import type {
  VideoForensicsReport,
  VideoFrameForensicEntry,
  VideoMetadata,
  VideoSuspiciousInterval,
} from '../../src/types/metadata';
import { config } from '../config';
import { assertInsideUploadDir } from './cleanup';
import {
  isTrustmarkAvailable,
  loadModelMeta,
  resolveModelPath,
  runOnnxImageClassifier,
  type VideoClassifierOutput,
  type VideoFrameClassifierResult,
} from './onnxClassifier';

const execFileAsync = promisify(execFile);

interface FrameMetrics {
  meanLuma: number;
  noiseResidualStd: number;
  sharpnessScore: number;
  lumaGrid: Float32Array;
  gridLen: number;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function round4(n: number): number {
  return Math.round(n * 10000) / 10000;
}

function median(values: number[]): number {
  const s = [...values].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 === 0 ? (s[m - 1] + s[m]) / 2 : s[m];
}

function stdDev(values: number[]): number {
  if (values.length < 2) return 0;
  const mean = values.reduce((a, b) => a + b, 0) / values.length;
  const variance = values.reduce((a, b) => a + (b - mean) ** 2, 0) / values.length;
  return Math.sqrt(variance);
}

function computeFrameMetricsFromRgb(rgb: Buffer, width: number, height: number): FrameMetrics | null {
  if (width < 8 || height < 8 || rgb.length < width * height * 3) return null;
  const count = width * height;
  const luma = new Float32Array(count);
  let sumLuma = 0;
  for (let i = 0; i < count; i += 1) {
    const p = i * 3;
    const y = 0.299 * rgb[p] + 0.587 * rgb[p + 1] + 0.114 * rgb[p + 2];
    luma[i] = y;
    sumLuma += y;
  }
  const meanLuma = sumLuma / count;

  let lapSum = 0;
  let lapSq = 0;
  let gradSq = 0;
  let n = 0;
  for (let y = 1; y < height - 1; y += 2) {
    const row = y * width;
    for (let x = 1; x < width - 1; x += 2) {
      const idx = row + x;
      const c = luma[idx];
      const lap = luma[idx - 1] + luma[idx + 1] + luma[idx - width] + luma[idx + width] - 4 * c;
      lapSum += lap;
      lapSq += lap * lap;
      const gx = luma[idx + 1] - luma[idx - 1];
      const gy = luma[idx + width] - luma[idx - width];
      gradSq += gx * gx + gy * gy;
      n += 1;
    }
  }
  // Compact 32x24 downsampled luminance signature for aligned inter-frame pixel MAE
  const gridLen = Math.min(256, count);
  const step = Math.max(1, Math.floor(count / gridLen));
  const lumaGrid = new Float32Array(gridLen);
  for (let i = 0; i < gridLen; i += 1) {
    lumaGrid[i] = luma[i * step] ?? 0;
  }

  if (n === 0) return { meanLuma: round2(meanLuma), noiseResidualStd: 0, sharpnessScore: 0, lumaGrid, gridLen };
  const lapMean = lapSum / n;
  const noiseVar = Math.max(0, lapSq / n - lapMean * lapMean);
  return {
    meanLuma: round2(meanLuma),
    noiseResidualStd: round2(Math.sqrt(noiseVar)),
    sharpnessScore: round2(Math.sqrt(gradSq / n)),
    lumaGrid,
    gridLen,
  };
}

async function detectAvSync(safePath: string, timeoutMs: number): Promise<VideoForensicsReport['avSync']> {
  try {
    const { stdout } = await execFileAsync(
      'ffprobe',
      [
        '-v', 'error',
        '-protocol_whitelist', 'file',
        '-print_format', 'json',
        '-show_streams',
        safePath,
      ],
      { timeout: timeoutMs, maxBuffer: 2 * 1024 * 1024 }
    );
    const parsed = JSON.parse(stdout) as {
      streams?: Array<{ codec_type?: string; duration?: string | number; start_time?: string | number; disposition?: { attached_pic?: number } }>;
    };
    const streams = parsed.streams ?? [];
    const vStream = streams.find((s) => s.codec_type === 'video' && s.disposition?.attached_pic !== 1);
    const aStream = streams.find((s) => s.codec_type === 'audio');

    const parseNum = (v: unknown): number | null => {
      const n = typeof v === 'number' ? v : typeof v === 'string' ? Number.parseFloat(v) : Number.NaN;
      return Number.isFinite(n) ? Math.round(n * 1000) / 1000 : null;
    };

    const videoDurationSec = parseNum(vStream?.duration);
    const videoStartSec = parseNum(vStream?.start_time);

    if (!aStream) {
      return {
        videoDurationSec,
        audioDurationSec: null,
        videoStartSec,
        audioStartSec: null,
        durationDriftSec: null,
        startTimeOffsetSec: null,
        hasAudioStream: false,
        status: 'no_audio',
        note: 'Container has no audio stream; audio-video sync check is not applicable.',
      };
    }

    const audioDurationSec = parseNum(aStream.duration);
    const audioStartSec = parseNum(aStream.start_time);
    const durationDriftSec =
      videoDurationSec !== null && audioDurationSec !== null
        ? Math.round(Math.abs(videoDurationSec - audioDurationSec) * 1000) / 1000
        : null;
    const startTimeOffsetSec =
      videoStartSec !== null && audioStartSec !== null
        ? Math.round(Math.abs(videoStartSec - audioStartSec) * 1000) / 1000
        : null;

    const hasDrift =
      (durationDriftSec !== null && durationDriftSec > 0.25) ||
      (startTimeOffsetSec !== null && startTimeOffsetSec > 0.15);

    if (durationDriftSec === null && startTimeOffsetSec === null) {
      return {
        videoDurationSec,
        audioDurationSec,
        videoStartSec,
        audioStartSec,
        durationDriftSec,
        startTimeOffsetSec,
        hasAudioStream: true,
        status: 'unknown',
        note: 'Stream-level timing metadata was absent; A/V sync could not be measured.',
      };
    }

    return {
      videoDurationSec,
      audioDurationSec,
      videoStartSec,
      audioStartSec,
      durationDriftSec,
      startTimeOffsetSec,
      hasAudioStream: true,
      status: hasDrift ? 'drift_detected' : 'aligned',
      note: hasDrift
        ? `Audio/video stream timing mismatch detected (duration drift ${durationDriftSec ?? 0}s, start offset ${startTimeOffsetSec ?? 0}s). May indicate muxing, trimming, or re-dubbing.`
        : `Audio and video streams align within normal tolerance (duration drift ${durationDriftSec ?? 0}s, start offset ${startTimeOffsetSec ?? 0}s).`,
    };
  } catch {
    return {
      videoDurationSec: null,
      audioDurationSec: null,
      videoStartSec: null,
      audioStartSec: null,
      durationDriftSec: null,
      startTimeOffsetSec: null,
      hasAudioStream: false,
      status: 'unknown',
      note: 'Could not probe stream timing for A/V sync analysis.',
    };
  }
}

async function detectSceneChanges(
  safePath: string,
  durationSec: number,
  timeoutMs: number
): Promise<number[]> {
  if (durationSec < 0.8) return [];
  // Skip expensive full-file scan for very long videos (>15 min) by inspecting first 180s
  const scanArgs = [
    '-v', 'info',
    '-protocol_whitelist', 'file',
    ...(durationSec > 900 ? ['-t', '180'] : []),
    '-i', safePath,
    '-vf', "scale=160:-2,select='gt(scene,0.32)',showinfo",
    '-f', 'null',
    '-',
  ];
  try {
    const res = await execFileAsync('ffmpeg', scanArgs, {
      timeout: Math.min(timeoutMs, 15_000),
      maxBuffer: 2 * 1024 * 1024,
    });
    const text = `${res.stderr ?? ''}\n${res.stdout ?? ''}`;
    const matches = text.matchAll(/pts_time:(\d+(?:\.\d+)?)/g);
    const cuts: number[] = [];
    for (const m of matches) {
      const ts = Number.parseFloat(m[1]);
      if (!Number.isFinite(ts) || ts <= 0.1 || ts >= durationSec - 0.1) continue;
      if (cuts.length === 0 || ts - cuts[cuts.length - 1] >= 0.4) {
        cuts.push(round2(ts));
      }
      if (cuts.length >= 24) break;
    }
    return cuts;
  } catch {
    return [];
  }
}

function buildAdaptiveTimestamps(
  durationSec: number,
  sceneChanges: number[],
  maxFrames: number
): Array<{ timestampSec: number; reason: 'scene_change' | 'uniform' }> {
  const dur = Math.max(0.5, durationSec);
  const picked: Array<{ timestampSec: number; reason: 'scene_change' | 'uniform' }> = [];

  // Prioritize scene-change frames (up to half the budget)
  const sceneBudget = Math.min(Math.floor(maxFrames / 2), sceneChanges.length);
  if (sceneBudget > 0) {
    const step = Math.max(1, Math.floor(sceneChanges.length / sceneBudget));
    for (let i = 0; i < sceneChanges.length && picked.length < sceneBudget; i += step) {
      picked.push({ timestampSec: sceneChanges[i], reason: 'scene_change' });
    }
  }

  // Fill remaining budget with evenly spaced frames avoiding duplicates within 0.35s
  const remaining = maxFrames - picked.length;
  for (let i = 0; i < remaining; i += 1) {
    const frac = (i + 0.5) / Math.max(1, remaining);
    const ts = round2(Math.min(dur - 0.05, Math.max(0.05, dur * frac)));
    if (!picked.some((p) => Math.abs(p.timestampSec - ts) < 0.35)) {
      picked.push({ timestampSec: ts, reason: 'uniform' });
    }
  }

  // Guarantee at least 2 timestamps when duration permits
  if (picked.length < 2 && dur >= 0.4 && maxFrames >= 2) {
    const extras = [round2(dur * 0.25), round2(dur * 0.75)];
    for (const ts of extras) {
      if (!picked.some((p) => Math.abs(p.timestampSec - ts) < 0.1)) {
        picked.push({ timestampSec: ts, reason: 'uniform' });
      }
      if (picked.length >= maxFrames) break;
    }
  }

  return picked.sort((a, b) => a.timestampSec - b.timestampSec).slice(0, maxFrames);
}

function buildSuspiciousIntervals(
  frames: VideoFrameForensicEntry[],
  uncertainHigh: number
): VideoSuspiciousInterval[] {
  const intervals: VideoSuspiciousInterval[] = [];
  let current: VideoFrameForensicEntry[] = [];

  const flush = () => {
    if (current.length === 0) return;
    const probs = current.map((f) => f.aiProbability ?? 0);
    intervals.push({
      startSec: current[0].timestampSec,
      endSec: current[current.length - 1].timestampSec,
      peakProbability: round4(Math.max(...probs)),
      frameCount: current.length,
      reason:
        current.length > 1
          ? `${current.length} consecutive sampled frames exceeded ${Math.round(uncertainHigh * 100)}% classifier threshold`
          : `Single sampled frame exceeded ${Math.round(uncertainHigh * 100)}% classifier threshold (requires corroboration)`,
    });
    current = [];
  };

  for (const frame of frames) {
    if (frame.aiProbability !== null && frame.aiProbability > uncertainHigh) {
      current.push(frame);
    } else {
      flush();
    }
  }
  flush();
  return intervals;
}

export const MIN_VIDEO_FRAMES_FOR_AGGREGATION = 4;
export const MIN_VIDEO_SCENES_FOR_AGGREGATION = 2;
export const DECORRELATION_MAE_THRESHOLD = 1.5;

export function analyzeVideoCoverageAndDisagreement(
  frames: VideoFrameForensicEntry[],
  sceneChangeTimestamps: number[],
  frameAbsDiffs: number[],
  options?: { minFrames?: number; minScenes?: number }
): NonNullable<VideoForensicsReport['coverage']> {
  const minFramesRequired = options?.minFrames ?? MIN_VIDEO_FRAMES_FOR_AGGREGATION;
  const minScenesRequired = options?.minScenes ?? MIN_VIDEO_SCENES_FOR_AGGREGATION;

  // Count decorrelated frames: first frame always independent, subsequent only if visual MAE >= threshold or scene cut
  let effectiveIndependentFrames = frames.length > 0 ? 1 : 0;
  for (let i = 1; i < frames.length; i += 1) {
    const mae = frameAbsDiffs[i - 1];
    if (frames[i].reason === 'scene_change' || (typeof mae === 'number' && mae >= DECORRELATION_MAE_THRESHOLD)) {
      effectiveIndependentFrames += 1;
    }
  }

  // Group frames into scene buckets separated by detected scene-change timestamps
  const sortedCuts = [...sceneChangeTimestamps].sort((a, b) => a - b);
  const sceneMap = new Map<number, VideoFrameForensicEntry[]>();
  for (const frame of frames) {
    let sceneIdx = 0;
    for (const cut of sortedCuts) {
      if (frame.timestampSec >= cut - 0.05) sceneIdx += 1;
    }
    const bucket = sceneMap.get(sceneIdx) ?? [];
    bucket.push(frame);
    sceneMap.set(sceneIdx, bucket);
  }

  const sceneSummaries = [...sceneMap.entries()]
    .sort(([a], [b]) => a - b)
    .map(([sceneIndex, bucket]) => {
      const scored = bucket.filter((f) => f.aiProbability !== null && f.band !== null);
      const meanProb =
        scored.length > 0
          ? round4(scored.reduce((acc, f) => acc + (f.aiProbability ?? 0), 0) / scored.length)
          : null;
      return {
        sceneIndex,
        startSec: bucket[0].timestampSec,
        endSec: bucket[bucket.length - 1].timestampSec,
        frameCount: bucket.length,
        scoredCount: scored.length,
        likelyAiCount: scored.filter((f) => f.band === 'likely_ai').length,
        noEvidenceCount: scored.filter((f) => f.band === 'no_ai_evidence').length,
        inconclusiveCount: scored.filter((f) => f.band === 'inconclusive').length,
        meanProbability: meanProb,
      };
    });

  // Scene-level disagreement: at least one scene predominantly likely_ai and another predominantly no_ai_evidence
  const aiScenes = sceneSummaries.filter((s) => s.scoredCount > 0 && s.likelyAiCount > s.noEvidenceCount);
  const cleanScenes = sceneSummaries.filter((s) => s.scoredCount > 0 && s.noEvidenceCount > s.likelyAiCount);
  const sceneDisagreementDetected = aiScenes.length > 0 && cleanScenes.length > 0;

  const distinctScenes = sceneSummaries.length;
  return {
    framesExtracted: frames.length,
    minFramesRequired,
    minFramesMet: frames.length >= minFramesRequired,
    distinctScenes,
    minScenesRequired,
    minScenesMet: distinctScenes >= minScenesRequired,
    effectiveIndependentFrames,
    sceneDisagreementDetected,
    sceneSummaries,
  };
}

export async function analyzeVideoForensics(
  videoPath: string,
  videoMeta: VideoMetadata | null,
  options?: { maxFrames?: number; timeoutMs?: number; runOnnx?: boolean }
): Promise<{
  videoForensics: VideoForensicsReport;
  videoClassifier: VideoClassifierOutput | null;
}> {
  const safePath = assertInsideUploadDir(videoPath);
  const timeoutMs = options?.timeoutMs ?? config.pixelDetectorTimeoutMs;
  const envMaxFrames = Number.parseInt(process.env.VIDEO_MAX_FRAMES ?? '', 10);
  const defaultBudget = Number.isFinite(envMaxFrames) && envMaxFrames >= 2 ? envMaxFrames : 8;
  const maxFrames = Math.max(2, Math.min(24, options?.maxFrames ?? defaultBudget));
  const durationSec = videoMeta?.durationSeconds && videoMeta.durationSeconds > 0 ? videoMeta.durationSeconds : 1;
  const meta = loadModelMeta();
  const modelAvailable = options?.runOnnx !== false && fs.existsSync(resolveModelPath());
  const uncertainLow = meta?.uncertainBand?.low ?? 0.35;
  const uncertainHigh = meta?.uncertainBand?.high ?? 0.65;

  const [avSync, sceneChangeTimestamps] = await Promise.all([
    detectAvSync(safePath, Math.min(timeoutMs, 10_000)),
    detectSceneChanges(safePath, durationSec, timeoutMs),
  ]);

  const targets = buildAdaptiveTimestamps(durationSec, sceneChangeTimestamps, maxFrames);
  const frames: VideoFrameForensicEntry[] = [];
  const clsFrames: VideoFrameClassifierResult[] = [];
  const tempFiles: string[] = [];
  let advisoryOnly = true;
  let advisoryReason: string | null = null;
  let prevLuma: number | null = null;
  let prevMetrics: FrameMetrics | null = null;
  const frameAbsDiffs: number[] = [];
  const noiseDeltas: number[] = [];
  let freezeFramePairs = 0;
  let flickerSpikeCount = 0;

  try {
    for (let i = 0; i < targets.length; i += 1) {
      const target = targets[i];
      const framePath = path.join(config.uploadDir, `vfor-${crypto.randomUUID()}.png`);
      tempFiles.push(framePath);

      try {
        await execFileAsync(
          'ffmpeg',
          [
            '-v', 'error', '-y',
            '-protocol_whitelist', 'file',
            '-ss', String(target.timestampSec),
            '-i', safePath,
            '-frames:v', '1',
            framePath,
          ],
          { timeout: Math.min(timeoutMs, 10_000), maxBuffer: 1024 * 1024 }
        );

        const pngBuf = await fsPromises.readFile(framePath);
        if (pngBuf.length === 0) continue;

        // Decode downsampled RGB for real per-frame luma/noise/sharpness metrics
        let metrics: FrameMetrics | null = null;
        try {
          const rgbOut = await new Promise<Buffer>((resolve, reject) => {
            const child = execFile(
              'ffmpeg',
              [
                '-v', 'error',
                '-i', 'pipe:0',
                '-frames:v', '1',
                '-vf', 'scale=160:120:force_original_aspect_ratio=decrease',
                '-f', 'rawvideo',
                '-pix_fmt', 'rgb24',
                'pipe:1',
              ],
              { encoding: 'buffer', timeout: 5000, maxBuffer: 256 * 1024 },
              (err, stdout) => {
                if (err) return reject(err);
                resolve(Buffer.isBuffer(stdout) ? stdout : Buffer.from(stdout));
              }
            );
            child.stdin?.on('error', () => undefined);
            child.stdin?.end(pngBuf);
          });
          // Infer exact height/width fallback for non-4:3 aspect ratios
          const pixels = Math.floor(rgbOut.length / 3);
          const estW = Math.min(160, Math.max(8, Math.round(Math.sqrt(pixels * ((videoMeta?.width ?? 160) / Math.max(1, videoMeta?.height ?? 120))))));
          const estH = Math.max(8, Math.floor(pixels / estW));
          metrics = computeFrameMetricsFromRgb(rgbOut, estW, estH);
        } catch {
          metrics = null;
        }

        let aiProbability: number | null = null;
        let rawProbability: number | null = null;
        let band: VideoFrameForensicEntry['band'] = null;
        let samplingMode: VideoFrameForensicEntry['samplingMode'] = null;

        if (modelAvailable) {
          const out = await runOnnxImageClassifier(pngBuf, {
            timeoutMs,
            checkWatermark: false,
          });
          advisoryOnly = out.advisoryOnly;
          advisoryReason = out.advisoryReason;
          if (out.status === 'ok' && out.calibratedProbability !== null && out.rawProbability !== null && out.band) {
            aiProbability = out.calibratedProbability;
            rawProbability = out.rawProbability;
            band = out.band;
            samplingMode = out.samplingMode;
            clsFrames.push({
              frameIndex: i,
              timestampSec: target.timestampSec,
              rawProbability: out.rawProbability,
              calibratedProbability: out.calibratedProbability,
              band: out.band,
              samplingMode: out.samplingMode,
            });
          }
        }

        const lumaDiffFromPrev =
          prevLuma !== null && metrics !== null ? round2(Math.abs(metrics.meanLuma - prevLuma)) : null;
        if (prevMetrics !== null && metrics !== null) {
          const len = Math.min(prevMetrics.gridLen, metrics.gridLen);
          let absSum = 0;
          for (let g = 0; g < len; g += 1) {
            absSum += Math.abs(metrics.lumaGrid[g] - prevMetrics.lumaGrid[g]);
          }
          const mae = len > 0 ? round2(absSum / len) : 0;
          frameAbsDiffs.push(mae);
          noiseDeltas.push(round2(Math.abs(metrics.noiseResidualStd - prevMetrics.noiseResidualStd)));
          if (mae < 0.5) freezeFramePairs += 1;
          if (
            lumaDiffFromPrev !== null &&
            lumaDiffFromPrev >= 18 &&
            target.reason !== 'scene_change'
          ) {
            flickerSpikeCount += 1;
          }
        }
        if (metrics !== null) {
          prevLuma = metrics.meanLuma;
          prevMetrics = metrics;
        }

        frames.push({
          frameIndex: i,
          timestampSec: target.timestampSec,
          reason: target.reason,
          aiProbability,
          rawProbability,
          band,
          meanLuma: metrics?.meanLuma ?? null,
          lumaDiffFromPrev,
          noiseResidualStd: metrics?.noiseResidualStd ?? null,
          sharpnessScore: metrics?.sharpnessScore ?? null,
          samplingMode,
        });
      } catch {
        // skip unreadable timestamp
      }
    }
  } finally {
    await Promise.all(tempFiles.map((p) => fsPromises.rm(p, { force: true }).catch(() => undefined)));
  }

  const probs = frames.map((f) => f.aiProbability).filter((p): p is number => p !== null);
  const lumas = frames.map((f) => f.meanLuma).filter((v): v is number => v !== null);
  const noises = frames.map((f) => f.noiseResidualStd).filter((v): v is number => v !== null);
  const sharpnesses = frames.map((f) => f.sharpnessScore).filter((v): v is number => v !== null);

  let maxAdjacentScoreJump: number | null = null;
  if (probs.length >= 2) {
    maxAdjacentScoreJump = 0;
    for (let i = 1; i < probs.length; i += 1) {
      maxAdjacentScoreJump = Math.max(maxAdjacentScoreJump, Math.abs(probs[i] - probs[i - 1]));
    }
    maxAdjacentScoreJump = round4(maxAdjacentScoreJump);
  }
  const scoreVariance = probs.length >= 2 ? round4(stdDev(probs) ** 2) : null;
  const lumaFlickerStd = lumas.length >= 2 ? round2(stdDev(lumas)) : null;
  const noiseStdAcrossFrames = noises.length >= 2 ? round2(stdDev(noises)) : null;
  const sharpnessStdAcrossFrames = sharpnesses.length >= 2 ? round2(stdDev(sharpnesses)) : null;
  const meanFrameAbsDiff =
    frameAbsDiffs.length > 0
      ? round2(frameAbsDiffs.reduce((a, b) => a + b, 0) / frameAbsDiffs.length)
      : null;
  const maxFrameAbsDiff = frameAbsDiffs.length > 0 ? round2(Math.max(...frameAbsDiffs)) : null;
  const highFreqTemporalDiffStd = noiseDeltas.length >= 2 ? round2(stdDev(noiseDeltas)) : null;

  const isVariable =
    (maxAdjacentScoreJump !== null && maxAdjacentScoreJump >= 0.35) ||
    (noiseStdAcrossFrames !== null && noiseStdAcrossFrames >= 8.5) ||
    flickerSpikeCount >= 1;
  const temporalAssessment: VideoForensicsReport['temporalConsistency']['assessment'] =
    frames.length < 2 ? 'insufficient_frames' : isVariable ? 'variable' : 'consistent';

  const suspiciousIntervals = buildSuspiciousIntervals(frames, uncertainHigh);
  const coverage = analyzeVideoCoverageAndDisagreement(frames, sceneChangeTimestamps, frameAbsDiffs);

  const likelyAiCount = frames.filter((f) => f.band === 'likely_ai').length;
  const aiRatio = probs.length > 0 ? likelyAiCount / probs.length : 0;
  const hasSufficientIndependentEvidence =
    probs.length >= 2 &&
    coverage.minFramesMet &&
    coverage.effectiveIndependentFrames >= 2 &&
    coverage.minScenesMet;
  const aiGeneratedVsEditedAssessment: NonNullable<VideoForensicsReport['aiGeneratedVsEditedAssessment']> =
    probs.length < 2
      ? {
          assessment: 'insufficient_evidence',
          rationale:
            'Fewer than 2 frames scored by the local image classifier; cannot distinguish whole-video generation from localized editing.',
        }
      : coverage.sceneDisagreementDetected
        ? {
            assessment: 'localized_anomaly_or_edit_cues',
            rationale: `Scene-level disagreement detected across ${coverage.distinctScenes} scene(s) (${likelyAiCount}/${probs.length} sampled frames flagged, ${suspiciousIntervals.length} suspicious interval(s)). May reflect spliced segments, mixed sources, or compression shifts rather than whole-video AI generation.`,
          }
        : aiRatio >= 0.7 && !isVariable && hasSufficientIndependentEvidence
          ? {
              assessment: 'consistent_ai_frame_cues',
              rationale: `${likelyAiCount}/${probs.length} sampled frames (${coverage.effectiveIndependentFrames} decorrelated across ${coverage.distinctScenes} scene(s)) exceeded the high-score threshold with consistent frame-to-frame metrics. Still advisory — this uses an image classifier per frame, NOT a dedicated spatio-temporal video deepfake model.`,
            }
          : likelyAiCount >= 1 || suspiciousIntervals.length > 0 || isVariable
            ? {
                assessment: 'localized_anomaly_or_edit_cues',
                rationale: `${likelyAiCount}/${probs.length} sampled frames flagged (${suspiciousIntervals.length} suspicious interval(s), ${coverage.effectiveIndependentFrames} decorrelated frame(s), ${coverage.distinctScenes} scene(s), temporal assessment: ${temporalAssessment}). Mixed, localized, or insufficient-scene cues may indicate scene cuts, compression shifts, or AI-edited segments rather than full AI generation.`,
              }
            : {
                assessment: 'insufficient_evidence',
                rationale: `0/${probs.length} sampled frames exceeded the high-score threshold (${coverage.effectiveIndependentFrames} decorrelated across ${coverage.distinctScenes} scene(s)). Low per-frame scores do NOT prove authentic camera capture.`,
              };

  const limits = [
    'Never classifies an entire video from a single sampled frame — per-frame scores and intervals are reported individually.',
    'Per-frame classification uses an image model (CommunityForensics-ViT), NOT a dedicated spatio-temporal video deepfake detector.',
    'Video codec compression (H.264/H.265/VP9/AV1) significantly degrades pixel-level neural classifier accuracy.',
    'Facial landmark/lip-sync neural models are not bundled locally; A/V sync checks container stream timing only.',
    'Proprietary video watermarks (e.g., Google SynthID Video) cannot be decoded locally.',
  ];

  const videoForensics: VideoForensicsReport = {
    status: frames.length > 0 ? (modelAvailable ? 'ok' : 'partial') : 'unavailable',
    durationSeconds: videoMeta?.durationSeconds ?? null,
    framesAnalyzed: frames.length,
    samplingStrategy: sceneChangeTimestamps.length > 0 ? 'adaptive_scene_and_uniform' : 'uniform_fallback',
    sceneChangesDetected: sceneChangeTimestamps.length,
    sceneChangeTimestamps,
    frames,
    temporalConsistency: {
      scoreVariance,
      maxAdjacentScoreJump,
      lumaFlickerStd,
      noiseStdAcrossFrames,
      sharpnessStdAcrossFrames,
      meanFrameAbsDiff,
      maxFrameAbsDiff,
      highFreqTemporalDiffStd,
      freezeFramePairs,
      flickerSpikeCount,
      assessment: temporalAssessment,
      note:
        frames.length < 2
          ? 'Fewer than 2 readable frames extracted; temporal consistency could not be assessed.'
          : isVariable
            ? `Notable frame-to-frame variation detected (max score jump ${maxAdjacentScoreJump ?? 'n/a'}, noise σ=${noiseStdAcrossFrames ?? 'n/a'}, flicker spikes=${flickerSpikeCount}, mean frame MAE=${meanFrameAbsDiff ?? 'n/a'}). Can reflect scene cuts, lighting changes, or spliced segments.`
            : `Sampled frames show consistent brightness/noise/score characteristics across ${frames.length} timestamps (mean frame MAE=${meanFrameAbsDiff ?? 'n/a'}, freeze pairs=${freezeFramePairs}).`,
    },
    avSync,
    suspiciousIntervals,
    watermarkStatus: {
      status: 'not_checked',
      decoder: isTrustmarkAvailable() ? 'Adobe Trustmark (image-only; skipped on compressed video frames)' : 'Adobe Trustmark (not configured)',
      payload: null,
      note: 'Public video-specific invisible watermark decoders and proprietary SynthID decoders are not available locally.',
    },
    encoderSummary: {
      encoder: videoMeta?.encoder ?? null,
      videoCodec: videoMeta?.videoCodec ?? null,
      audioCodec: videoMeta?.audioCodec ?? null,
      frameRate: videoMeta?.frameRate ?? null,
      resolution: videoMeta?.resolution ?? null,
    },
    modelAvailable,
    isDedicatedVideoModel: false,
    maxFrameBudget: maxFrames,
    aiGeneratedVsEditedAssessment,
    coverage,
    modelName: modelAvailable ? (meta?.modelName ?? 'CommunityForensics-DeepfakeDet-ViT (int8 ONNX)') : null,
    limits,
    note:
      frames.length === 0
        ? 'No video frames could be decoded safely for multi-frame forensic analysis.'
        : `Analyzed ${frames.length} adaptively sampled frame(s) (budget ${maxFrames}) across ${durationSec.toFixed(1)}s (${sceneChangeTimestamps.length} scene change(s) detected).${modelAvailable ? ' Image classifier applied per frame (not a dedicated video model).' : ' Local ONNX classifier unavailable — visual artifact metrics only.'}`,
  };

  let videoClassifier: VideoClassifierOutput | null = null;
  if (modelAvailable && clsFrames.length > 0) {
    const clsProbs = clsFrames.map((f) => f.calibratedProbability);
    videoClassifier = {
      available: true,
      status: 'ok',
      modelName: meta?.modelName ?? 'CommunityForensics-DeepfakeDet-ViT (int8 ONNX)',
      modelVersion: meta?.version ?? '1.1-int8',
      modelSha256: meta?.sha256 ?? null,
      advisoryOnly,
      advisoryReason,
      uncertainBand: [uncertainLow, uncertainHigh],
      framesAnalyzed: clsFrames.length,
      frames: clsFrames,
      stats: {
        minProb: round4(Math.min(...clsProbs)),
        medianProb: round4(median(clsProbs)),
        maxProb: round4(Math.max(...clsProbs)),
        likelyAiFrames: clsFrames.filter((f) => f.band === 'likely_ai').length,
        inconclusiveFrames: clsFrames.filter((f) => f.band === 'inconclusive').length,
        noEvidenceFrames: clsFrames.filter((f) => f.band === 'no_ai_evidence').length,
      },
      limits,
      note: `Adaptively sampled ${clsFrames.length} frame(s) across ${durationSec.toFixed(1)}s (${sceneChangeTimestamps.length} scene cut(s)). Per-frame probabilities: min=${Math.min(...clsProbs).toFixed(2)}, median=${median(clsProbs).toFixed(2)}, max=${Math.max(...clsProbs).toFixed(2)}.`,
    };
  }

  return { videoForensics, videoClassifier };
}
