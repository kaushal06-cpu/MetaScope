import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { FfprobeData, FfprobeStream } from 'fluent-ffmpeg';
import type { GpsMetadata, VideoMetadata } from '../../src/types/metadata';
import { config } from '../config';
import { assertInsideUploadDir } from './cleanup';
import { buildGpsMetadata } from './imageMetadata';

const execFileAsync = promisify(execFile);

function parseFrameRate(raw: string | undefined): number | null {
  if (!raw || raw === '0/0') return null;
  if (raw.includes('/')) {
    const [numStr, denStr] = raw.split('/');
    const num = Number(numStr);
    const den = Number(denStr);
    if (!Number.isFinite(num) || !Number.isFinite(den) || den === 0) return null;
    const fps = num / den;
    return Number.isFinite(fps) && fps > 0 && fps < 1000 ? Math.round(fps * 100) / 100 : null;
  }
  const fps = Number(raw);
  return Number.isFinite(fps) && fps > 0 && fps < 1000 ? Math.round(fps * 100) / 100 : null;
}

function formatDuration(seconds: number | null): string | null {
  if (seconds === null || !Number.isFinite(seconds) || seconds < 0) return null;
  const hrs = Math.floor(seconds / 3600);
  const mins = Math.floor((seconds % 3600) / 60);
  const secs = seconds % 60;
  if (hrs > 0) return `${hrs}h ${String(mins).padStart(2, '0')}m ${secs.toFixed(1).padStart(4, '0')}s`;
  if (mins > 0) return `${mins}m ${secs.toFixed(1).padStart(4, '0')}s`;
  return `${secs.toFixed(2)}s`;
}

function formatBitrate(bps: number | null): string | null {
  if (bps === null || !Number.isFinite(bps) || bps <= 0) return null;
  if (bps >= 1_000_000) return `${(bps / 1_000_000).toFixed(2)} Mbps`;
  if (bps >= 1_000) return `${Math.round(bps / 1_000)} kbps`;
  return `${Math.round(bps)} bps`;
}

function parseRotation(stream: FfprobeStream | undefined): number | null {
  if (!stream) return null;
  const rotateTag = stream.tags?.rotate;
  if (rotateTag !== undefined) {
    const parsed = Number.parseInt(String(rotateTag), 10);
    if (Number.isFinite(parsed)) return parsed;
  }
  const sideData = (stream as unknown as { side_data_list?: Array<{ rotation?: number }> }).side_data_list;
  if (Array.isArray(sideData)) {
    for (const item of sideData) {
      if (typeof item.rotation === 'number' && Number.isFinite(item.rotation)) {
        return Math.round(item.rotation);
      }
    }
  }
  return 0;
}

function parseIso6709Location(raw: string | null): GpsMetadata | null {
  if (!raw) return null;
  const match = raw.match(/^([+-]\d{1,2}(?:\.\d+)?)([+-]\d{1,3}(?:\.\d+)?)([+-]\d+(?:\.\d+)?)?/);
  if (!match) return null;
  const lat = Number.parseFloat(match[1]);
  const lon = Number.parseFloat(match[2]);
  const alt = match[3] ? Number.parseFloat(match[3]) : null;
  return buildGpsMetadata(lat, lon, alt);
}

/**
 * Runs ffprobe safely via execFile with explicit timeout and `-protocol_whitelist file`.
 */
async function runFfprobeSafe(filePath: string): Promise<FfprobeData> {
  const safePath = assertInsideUploadDir(filePath);
  const { stdout } = await execFileAsync(
    'ffprobe',
    [
      '-v',
      'error',
      '-protocol_whitelist',
      'file',
      '-print_format',
      'json',
      '-show_format',
      '-show_streams',
      safePath,
    ],
    {
      timeout: config.ffprobeTimeoutMs,
      maxBuffer: 4 * 1024 * 1024,
    }
  );
  return JSON.parse(stdout) as FfprobeData;
}

export interface ExtractedVideoResult {
  video: VideoMetadata;
  gps: GpsMetadata | null;
}

export async function extractVideoMetadata(filePath: string): Promise<ExtractedVideoResult> {
  const probe = await runFfprobeSafe(filePath);
  const format = probe.format ?? {};
  const streams = probe.streams ?? [];

  const videoStream = streams.find((s) => s.codec_type === 'video' && s.disposition?.attached_pic !== 1);
  const audioStream = streams.find((s) => s.codec_type === 'audio');

  const formatTags: Record<string, string> = {};
  if (format.tags && typeof format.tags === 'object') {
    for (const [k, v] of Object.entries(format.tags)) {
      if (v !== null && v !== undefined) {
        const str = String(v).replace(/\0/g, '').trim();
        if (str) formatTags[k] = str;
      }
    }
  }

  const parsePositiveSeconds = (val: unknown): number | null => {
    if (val === null || val === undefined) return null;
    if (typeof val === 'number') {
      return Number.isFinite(val) && val > 0 ? Math.round(val * 1000) / 1000 : null;
    }
    const str = String(val).trim();
    if (!str || /^n\/a$/i.test(str)) return null;
    const parsed = Number.parseFloat(str);
    return Number.isFinite(parsed) && parsed > 0 ? Math.round(parsed * 1000) / 1000 : null;
  };

  // Prefer valid stream duration, falling back cleanly to format.duration (crucial for MediaRecorder WebM where stream duration is "N/A")
  const durationSeconds =
    parsePositiveSeconds(videoStream?.duration) ??
    parsePositiveSeconds(format.duration) ??
    parsePositiveSeconds(audioStream?.duration) ??
    null;

  const width = typeof videoStream?.width === 'number' ? videoStream.width : null;
  const height = typeof videoStream?.height === 'number' ? videoStream.height : null;

  const frameRate =
    parseFrameRate(videoStream?.avg_frame_rate) ?? parseFrameRate(videoStream?.r_frame_rate);

  const totalBitrate =
    typeof format.bit_rate === 'number' && Number.isFinite(format.bit_rate)
      ? format.bit_rate
      : format.bit_rate
        ? Number.parseInt(String(format.bit_rate), 10)
        : null;

  const videoBitrate = videoStream?.bit_rate ? Number.parseInt(String(videoStream.bit_rate), 10) : null;
  const audioBitrate = audioStream?.bit_rate ? Number.parseInt(String(audioStream.bit_rate), 10) : null;
  const audioSampleRateHz = audioStream?.sample_rate
    ? Number.parseInt(String(audioStream.sample_rate), 10)
    : null;

  const rawCreationDate =
    formatTags.creation_time ??
    formatTags['com.apple.quicktime.creationdate'] ??
    videoStream?.tags?.creation_time ??
    null;
  const creationDate = rawCreationDate !== null ? String(rawCreationDate) : null;

  const locationRaw =
    formatTags['com.apple.quicktime.location.ISO6709'] ??
    formatTags.location ??
    formatTags['location-eng'] ??
    null;

  const lowerFormatTags: Record<string, string> = {};
  for (const [k, v] of Object.entries(formatTags)) {
    lowerFormatTags[k.toLowerCase()] = v;
  }
  const streamTagsLower: Record<string, string> = {};
  if (videoStream?.tags && typeof videoStream.tags === 'object') {
    for (const [k, v] of Object.entries(videoStream.tags)) {
      if (v !== null && v !== undefined) {
        const str = String(v).replace(/\0/g, '').trim();
        if (str) streamTagsLower[k.toLowerCase()] = str;
      }
    }
  }
  const deviceMake =
    lowerFormatTags['com.apple.quicktime.make'] ??
    lowerFormatTags['make'] ??
    streamTagsLower['com.apple.quicktime.make'] ??
    streamTagsLower['make'] ??
    null;
  const deviceModel =
    lowerFormatTags['com.apple.quicktime.model'] ??
    lowerFormatTags['model'] ??
    streamTagsLower['com.apple.quicktime.model'] ??
    streamTagsLower['model'] ??
    null;
  const rawEncoder =
    formatTags.encoder ??
    formatTags['com.apple.quicktime.software'] ??
    lowerFormatTags['com.apple.quicktime.software'] ??
    videoStream?.tags?.encoder ??
    null;
  const encoder = rawEncoder !== null ? String(rawEncoder) : null;

  const gps = parseIso6709Location(locationRaw);

  const video: VideoMetadata = {
    containerFormat: format.format_name ?? null,
    containerLongName: format.format_long_name ?? null,
    durationSeconds: Number.isFinite(durationSeconds as number) ? durationSeconds : null,
    durationFormatted: formatDuration(
      Number.isFinite(durationSeconds as number) ? durationSeconds : null
    ),
    width,
    height,
    resolution: width && height ? `${width} × ${height}` : null,
    aspectRatio: videoStream?.display_aspect_ratio ?? null,
    frameRate,
    frameRateFormatted: frameRate ? `${frameRate} fps` : null,
    videoCodec: videoStream?.codec_name?.toUpperCase() ?? null,
    videoCodecLong: videoStream?.codec_long_name ?? null,
    videoProfile: videoStream?.profile !== undefined ? String(videoStream.profile) : null,
    pixelFormat: videoStream?.pix_fmt ?? null,
    colorSpace: videoStream?.color_space ?? null,
    bitrateBps: Number.isFinite(totalBitrate as number) ? totalBitrate : null,
    bitrateFormatted: formatBitrate(Number.isFinite(totalBitrate as number) ? totalBitrate : null),
    videoBitrateFormatted: formatBitrate(
      Number.isFinite(videoBitrate as number) ? videoBitrate : null
    ),
    audioCodec: audioStream?.codec_name?.toUpperCase() ?? null,
    audioCodecLong: audioStream?.codec_long_name ?? null,
    audioChannels: typeof audioStream?.channels === 'number' ? audioStream.channels : null,
    audioChannelLayout: audioStream?.channel_layout ?? null,
    audioSampleRateHz:
      audioSampleRateHz && Number.isFinite(audioSampleRateHz) ? audioSampleRateHz : null,
    audioSampleRateFormatted:
      audioSampleRateHz && Number.isFinite(audioSampleRateHz)
        ? `${(audioSampleRateHz / 1000).toFixed(audioSampleRateHz % 1000 === 0 ? 0 : 1)} kHz`
        : null,
    audioBitrateFormatted: formatBitrate(
      Number.isFinite(audioBitrate as number) ? audioBitrate : null
    ),
    streamCount: streams.length,
    creationDate,
    creationDateRaw: creationDate,
    rotation: parseRotation(videoStream),
    encoder,
    deviceMake,
    deviceModel,
    locationRaw,
    tags: Object.keys(formatTags).length > 0 ? formatTags : null,
  };

  return { video, gps };
}
