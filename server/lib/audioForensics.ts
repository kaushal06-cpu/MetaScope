import { execFile } from 'node:child_process';
import type { AudioForensicsReport, AudioMetadata, AudioSegmentForensic } from '../../src/types/metadata';
import { config } from '../config';
import { assertInsideUploadDir } from './cleanup';

const ANALYSIS_SAMPLE_RATE = 16_000;
const FFT_SIZE = 1024;
const SEGMENT_DURATION_SEC = 2.0;
const MAX_SEGMENTS = 6;

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function round4(n: number): number {
  return Math.round(n * 10000) / 10000;
}

/**
 * Pure-TS in-place iterative radix-2 Cooley-Tukey FFT.
 */
function fftRadix2(re: Float64Array, im: Float64Array): void {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i += 1) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      const tr = re[i];
      re[i] = re[j];
      re[j] = tr;
      const ti = im[i];
      im[i] = im[j];
      im[j] = ti;
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const half = len >> 1;
    const ang = (-2 * Math.PI) / len;
    const wLenRe = Math.cos(ang);
    const wLenIm = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let wRe = 1;
      let wIm = 0;
      for (let j = 0; j < half; j += 1) {
        const uRe = re[i + j];
        const uIm = im[i + j];
        const vRe = re[i + j + half] * wRe - im[i + j + half] * wIm;
        const vIm = re[i + j + half] * wIm + im[i + j + half] * wRe;
        re[i + j] = uRe + vRe;
        im[i + j] = uIm + vIm;
        re[i + j + half] = uRe - vRe;
        im[i + j + half] = uIm - vIm;
        const nextRe = wRe * wLenRe - wIm * wLenIm;
        wIm = wRe * wLenIm + wIm * wLenRe;
        wRe = nextRe;
      }
    }
  }
}

const HANN_WINDOW = (() => {
  const w = new Float64Array(FFT_SIZE);
  for (let i = 0; i < FFT_SIZE; i += 1) {
    w[i] = 0.5 * (1 - Math.cos((2 * Math.PI * i) / (FFT_SIZE - 1)));
  }
  return w;
})();

function decodePcmSegment(
  safePath: string,
  startSec: number,
  durationSec: number,
  timeoutMs: number
): Promise<Float32Array> {
  return new Promise((resolve, reject) => {
    execFile(
      'ffmpeg',
      [
        '-v', 'error',
        '-protocol_whitelist', 'file',
        '-ss', String(startSec),
        '-t', String(durationSec),
        '-i', safePath,
        '-ac', '1',
        '-ar', String(ANALYSIS_SAMPLE_RATE),
        '-f', 'f32le',
        'pipe:1',
      ],
      {
        encoding: 'buffer',
        timeout: timeoutMs,
        maxBuffer: Math.ceil(ANALYSIS_SAMPLE_RATE * durationSec * 4) + 65_536,
      },
      (err, stdout) => {
        if (err) return reject(err);
        const buf = Buffer.isBuffer(stdout) ? stdout : Buffer.from(stdout);
        const sampleCount = Math.floor(buf.length / 4);
        const samples = new Float32Array(sampleCount);
        for (let i = 0; i < sampleCount; i += 1) {
          samples[i] = buf.readFloatLE(i * 4);
        }
        resolve(samples);
      }
    );
  });
}

function analyzePcmSegment(
  samples: Float32Array,
  segmentIndex: number,
  startSec: number,
  endSec: number
): AudioSegmentForensic | null {
  if (samples.length < FFT_SIZE) return null;

  let sumSq = 0;
  let peak = 0;
  let clipped = 0;
  let zcrCount = 0;

  for (let i = 0; i < samples.length; i += 1) {
    const s = samples[i];
    const abs = Math.abs(s);
    sumSq += s * s;
    if (abs > peak) peak = abs;
    if (abs >= 0.995) clipped += 1;
    if (i > 0 && ((samples[i - 1] >= 0 && s < 0) || (samples[i - 1] < 0 && s >= 0))) {
      zcrCount += 1;
    }
  }

  const rms = Math.sqrt(sumSq / samples.length);
  const rmsDb = rms > 1e-8 ? 20 * Math.log10(rms) : -96;
  const peakDb = peak > 1e-8 ? 20 * Math.log10(peak) : -96;
  const clippingRatio = clipped / samples.length;
  const zeroCrossingRate = zcrCount / Math.max(1, samples.length - 1);

  // Compute frame-level RMS for noise floor estimate (10th percentile)
  const frameRmsDbs: number[] = [];
  const halfBins = FFT_SIZE >> 1;
  const avgPower = new Float64Array(halfBins);
  let frameCount = 0;
  const re = new Float64Array(FFT_SIZE);
  const im = new Float64Array(FFT_SIZE);

  const hop = FFT_SIZE;
  for (let offset = 0; offset + FFT_SIZE <= samples.length && frameCount < 40; offset += hop) {
    let fSq = 0;
    for (let i = 0; i < FFT_SIZE; i += 1) {
      const v = samples[offset + i];
      fSq += v * v;
      re[i] = v * HANN_WINDOW[i];
      im[i] = 0;
    }
    const fRms = Math.sqrt(fSq / FFT_SIZE);
    frameRmsDbs.push(fRms > 1e-8 ? 20 * Math.log10(fRms) : -96);
    fftRadix2(re, im);
    for (let b = 0; b < halfBins; b += 1) {
      avgPower[b] += re[b] * re[b] + im[b] * im[b];
    }
    frameCount += 1;
  }

  if (frameCount === 0) return null;
  for (let b = 0; b < halfBins; b += 1) avgPower[b] /= frameCount;

  frameRmsDbs.sort((a, b) => a - b);
  const noiseFloorDb = frameRmsDbs[Math.min(frameRmsDbs.length - 1, Math.floor(frameRmsDbs.length * 0.1))];

  const binHz = ANALYSIS_SAMPLE_RATE / FFT_SIZE;
  let totalPower = 0;
  let weightedFreq = 0;
  let logSum = 0;
  let power4kTo8k = 0;
  let powerAbove8k = 0;

  for (let b = 1; b < halfBins; b += 1) {
    const p = avgPower[b];
    const freq = b * binHz;
    totalPower += p;
    weightedFreq += freq * p;
    logSum += Math.log(p + 1e-18);
    if (freq >= 4000 && freq < 8000) power4kTo8k += p;
    if (freq >= 8000) powerAbove8k += p;
  }

  const spectralCentroidHz = totalPower > 1e-15 ? weightedFreq / totalPower : 0;
  const geomMean = Math.exp(logSum / Math.max(1, halfBins - 1));
  const arithMean = totalPower / Math.max(1, halfBins - 1);
  const spectralFlatness = arithMean > 1e-15 ? Math.min(1, geomMean / arithMean) : 0;

  // 85% spectral rolloff & effective 98% cutoff
  let cum = 0;
  let spectralRolloffHz = 0;
  let highFreqCutoffHz = 0;
  const target85 = totalPower * 0.85;
  const target98 = totalPower * 0.985;
  for (let b = 1; b < halfBins; b += 1) {
    cum += avgPower[b];
    if (spectralRolloffHz === 0 && cum >= target85) spectralRolloffHz = b * binHz;
    if (highFreqCutoffHz === 0 && cum >= target98) highFreqCutoffHz = b * binHz;
  }

  return {
    segmentIndex,
    startSec: round2(startSec),
    endSec: round2(endSec),
    rmsDb: round2(rmsDb),
    peakDb: round2(peakDb),
    clippingRatio: round4(clippingRatio),
    zeroCrossingRate: round4(zeroCrossingRate),
    spectralCentroidHz: round2(spectralCentroidHz),
    spectralRolloffHz: round2(spectralRolloffHz),
    spectralFlatness: round4(spectralFlatness),
    highFreqCutoffHz: round2(highFreqCutoffHz),
    noiseFloorDb: round2(noiseFloorDb),
    bandRatioAbove8k: round4(totalPower > 1e-15 ? powerAbove8k / totalPower : 0),
    bandRatio4kTo8k: round4(totalPower > 1e-15 ? power4kTo8k / totalPower : 0),
  };
}

export async function analyzeAudioForensics(
  filePath: string,
  audioMeta: AudioMetadata | null,
  options?: { timeoutMs?: number }
): Promise<AudioForensicsReport> {
  const safePath = assertInsideUploadDir(filePath);
  const timeoutMs = Math.min(options?.timeoutMs ?? 12_000, 12_000);
  const durationSec = audioMeta?.durationSeconds && audioMeta.durationSeconds > 0 ? audioMeta.durationSeconds : null;

  const baseUnsupported = {
    syntheticSpeechStatus: 'unsupported' as const,
    voiceCloningStatus: 'unsupported' as const,
    aiMusicStatus: 'unsupported' as const,
    note: 'No validated pretrained local neural model for synthetic speech, voice cloning, or AI music detection is bundled. Spectral and codec forensics are reported strictly as descriptive signal measurements.',
  };

  const baseLimits = [
    'Multi-segment spectral measurements describe bandwidth, compression, and dynamics — they do NOT prove synthetic speech or AI music.',
    'Lossy codecs (MP3, AAC, Opus, OGG) naturally attenuate high frequencies and can resemble vocoder rolloff.',
    'Proprietary audio watermarks (e.g., Google SynthID Audio) cannot be decoded locally.',
  ];

  const watermarkStatus = {
    status: 'not_checked' as const,
    decoder: 'No local audio watermark decoder bundled',
    payload: null,
    note: 'Public local invisible audio watermark decoders (and proprietary SynthID Audio) are unavailable in this runtime.',
  };

  try {
    const segCount = durationSec
      ? Math.max(1, Math.min(MAX_SEGMENTS, Math.ceil(durationSec / SEGMENT_DURATION_SEC)))
      : 1;
    const segments: AudioSegmentForensic[] = [];

    for (let i = 0; i < segCount; i += 1) {
      const startSec = durationSec
        ? segCount === 1
          ? 0
          : round2(Math.max(0, ((durationSec - Math.min(SEGMENT_DURATION_SEC, durationSec)) * i) / (segCount - 1)))
        : 0;
      const segDur = durationSec ? Math.min(SEGMENT_DURATION_SEC, Math.max(0.25, durationSec - startSec)) : SEGMENT_DURATION_SEC;

      try {
        const samples = await decodePcmSegment(safePath, startSec, segDur, Math.min(timeoutMs, 6000));
        const analyzed = analyzePcmSegment(samples, i, startSec, startSec + segDur);
        if (analyzed) segments.push(analyzed);
      } catch {
        // skip unreadable segment
      }
    }

    if (segments.length === 0) {
      return {
        status: 'unavailable',
        sampleRateAnalyzedHz: ANALYSIS_SAMPLE_RATE,
        durationSeconds: durationSec,
        segmentsAnalyzed: 0,
        segments: [],
        acousticSummary: {
          profile: 'unknown',
          meanRmsDb: null,
          dynamicRangeDb: null,
          clippingRatio: null,
          meanSpectralCentroidHz: null,
          meanSpectralRolloffHz: null,
          meanSpectralFlatness: null,
          effectiveBandwidthHz: null,
          maxSpliceDiscontinuity: null,
          noiseFloorConsistencyDb: null,
          compressionCue: 'Could not decode PCM audio samples.',
        },
        neuralClassification: baseUnsupported,
        watermarkStatus,
        limits: baseLimits,
        note: 'Audio stream could not be decoded safely for multi-segment spectral analysis.',
      };
    }

    const mean = (arr: number[]) => arr.reduce((a, b) => a + b, 0) / arr.length;
    const meanRmsDb = round2(mean(segments.map((s) => s.rmsDb)));
    const maxPeakDb = Math.max(...segments.map((s) => s.peakDb));
    const minNoiseDb = Math.min(...segments.map((s) => s.noiseFloorDb));
    const maxNoiseDb = Math.max(...segments.map((s) => s.noiseFloorDb));
    const dynamicRangeDb = round2(Math.max(0, maxPeakDb - minNoiseDb));
    const clippingRatio = round4(mean(segments.map((s) => s.clippingRatio)));
    const meanCentroid = round2(mean(segments.map((s) => s.spectralCentroidHz)));
    const meanRolloff = round2(mean(segments.map((s) => s.spectralRolloffHz)));
    const meanFlatness = round4(mean(segments.map((s) => s.spectralFlatness)));
    const effectiveBandwidthHz = round2(Math.max(...segments.map((s) => s.highFreqCutoffHz)));

    let maxSpliceDiscontinuity: number | null = null;
    if (segments.length >= 2) {
      maxSpliceDiscontinuity = 0;
      for (let i = 1; i < segments.length; i += 1) {
        maxSpliceDiscontinuity = Math.max(
          maxSpliceDiscontinuity,
          Math.abs(segments[i].spectralCentroidHz - segments[i - 1].spectralCentroidHz)
        );
      }
      maxSpliceDiscontinuity = round2(maxSpliceDiscontinuity);
    }

    let profile: AudioForensicsReport['acousticSummary']['profile'] = 'unknown';
    if (meanRmsDb < -52) {
      profile = 'silence_or_low';
    } else if (meanCentroid < 1850 && effectiveBandwidthHz <= 7200 && meanFlatness < 0.12) {
      profile = 'speech_like';
    } else if (effectiveBandwidthHz >= 7200 && (meanCentroid >= 1600 || meanFlatness >= 0.08)) {
      profile = 'music_like';
    } else {
      profile = 'mixed';
    }

    const nativeSr = audioMeta?.sampleRateHz ?? null;
    const isLossy = audioMeta?.lossless === false;
    let compressionCue = 'Uncompressed or lossless container profile.';
    if (isLossy && effectiveBandwidthHz < 6500) {
      compressionCue = `Lossy codec (${audioMeta?.codec ?? 'unknown'}) with low effective bandwidth (${effectiveBandwidthHz} Hz) — typical of low-bitrate speech/voice encoding.`;
    } else if (isLossy) {
      compressionCue = `Lossy codec (${audioMeta?.codec ?? 'unknown'}, ${audioMeta?.bitrateFormatted ?? 'unknown bitrate'}) — high-frequency attenuation is expected from perceptual coding.`;
    } else if (nativeSr && nativeSr >= 44_100 && effectiveBandwidthHz < 6000) {
      compressionCue = `High container sample rate (${nativeSr} Hz) but energy concentrated below ${effectiveBandwidthHz} Hz — possible upsampling from narrowband recording or prior lossy transcoding.`;
    }

    return {
      status: 'ok',
      sampleRateAnalyzedHz: ANALYSIS_SAMPLE_RATE,
      durationSeconds: durationSec,
      segmentsAnalyzed: segments.length,
      segments,
      acousticSummary: {
        profile,
        meanRmsDb,
        dynamicRangeDb,
        clippingRatio,
        meanSpectralCentroidHz: meanCentroid,
        meanSpectralRolloffHz: meanRolloff,
        meanSpectralFlatness: meanFlatness,
        effectiveBandwidthHz,
        maxSpliceDiscontinuity,
        noiseFloorConsistencyDb: segments.length >= 2 ? round2(maxNoiseDb - minNoiseDb) : null,
        compressionCue,
      },
      neuralClassification: baseUnsupported,
      watermarkStatus,
      limits: baseLimits,
      note: `Analyzed ${segments.length} audio segment(s) at ${ANALYSIS_SAMPLE_RATE / 1000} kHz mono (profile: ${profile.replace('_', '-')}, effective bandwidth ~${Math.round(effectiveBandwidthHz)} Hz). Neural synthetic speech / voice-clone classification is unsupported locally.`,
    };
  } catch {
    return {
      status: 'error',
      sampleRateAnalyzedHz: ANALYSIS_SAMPLE_RATE,
      durationSeconds: durationSec,
      segmentsAnalyzed: 0,
      segments: [],
      acousticSummary: {
        profile: 'unknown',
        meanRmsDb: null,
        dynamicRangeDb: null,
        clippingRatio: null,
        meanSpectralCentroidHz: null,
        meanSpectralRolloffHz: null,
        meanSpectralFlatness: null,
        effectiveBandwidthHz: null,
        maxSpliceDiscontinuity: null,
        noiseFloorConsistencyDb: null,
        compressionCue: 'Spectral analysis failed.',
      },
      neuralClassification: baseUnsupported,
      watermarkStatus,
      limits: baseLimits,
      note: 'Unexpected error during multi-segment audio spectral analysis.',
    };
  }
}
