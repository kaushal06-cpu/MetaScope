import { parseFile } from 'music-metadata';
import type { AudioMetadata } from '../../src/types/metadata';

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

export interface ExtractedAudioResult {
  audio: AudioMetadata;
  coverArtDataUrl: string | null;
}

export async function extractAudioMetadata(filePath: string): Promise<ExtractedAudioResult> {
  const parsed = await parseFile(filePath, { duration: true, skipCovers: false });
  const fmt = parsed.format;
  const common = parsed.common;

  const durationSeconds =
    typeof fmt.duration === 'number' && Number.isFinite(fmt.duration)
      ? Math.round(fmt.duration * 1000) / 1000
      : null;

  const bitrateBps =
    typeof fmt.bitrate === 'number' && Number.isFinite(fmt.bitrate) ? Math.round(fmt.bitrate) : null;

  const sampleRateHz =
    typeof fmt.sampleRate === 'number' && Number.isFinite(fmt.sampleRate) ? fmt.sampleRate : null;

  const firstPicture = common.picture?.[0] ?? null;
  let coverArtDataUrl: string | null = null;
  if (firstPicture && firstPicture.data && firstPicture.data.byteLength < 1_500_000) {
    const safeMime =
      firstPicture.format === 'image/png' ? 'image/png' : 'image/jpeg';
    coverArtDataUrl = `data:${safeMime};base64,${Buffer.from(firstPicture.data).toString('base64')}`;
  }

  const tags: Record<string, string> = {};
  for (const [key, entries] of Object.entries(parsed.native)) {
    for (const item of entries.slice(0, 40)) {
      if (item.value === null || item.value === undefined) continue;
      if (typeof item.value === 'object' && item.value instanceof Uint8Array) continue;
      const text =
        typeof item.value === 'string' || typeof item.value === 'number'
          ? String(item.value).trim()
          : JSON.stringify(item.value);
      if (text && text.length <= 300) {
        tags[`${key}:${item.id}`] = text;
      }
    }
  }

  const audio: AudioMetadata = {
    container: fmt.container ?? null,
    codec: fmt.codec ?? null,
    codecProfile: fmt.codecProfile ?? null,
    lossless: typeof fmt.lossless === 'boolean' ? fmt.lossless : null,
    durationSeconds,
    durationFormatted: formatDuration(durationSeconds),
    bitrateBps,
    bitrateFormatted: formatBitrate(bitrateBps),
    sampleRateHz,
    sampleRateFormatted: sampleRateHz
      ? `${(sampleRateHz / 1000).toFixed(sampleRateHz % 1000 === 0 ? 0 : 1)} kHz`
      : null,
    bitsPerSample: typeof fmt.bitsPerSample === 'number' ? fmt.bitsPerSample : null,
    channels: typeof fmt.numberOfChannels === 'number' ? fmt.numberOfChannels : null,
    tagTypes: fmt.tagTypes ?? [],
    title: common.title ?? null,
    artist: common.artist ?? null,
    album: common.album ?? null,
    albumArtist: common.albumArtist ?? null,
    year: typeof common.year === 'number' ? common.year : null,
    track:
      common.trackNumber !== null && common.trackNumber !== undefined
        ? String(common.trackNumber)
        : null,
    genre: common.genres?.length ? common.genres.join(', ') : null,
    composer: common.composers?.length ? common.composers.join(', ') : null,
    comment: common.comments?.length
      ? common.comments.map((c) => (typeof c === 'string' ? c : c.text ?? '')).filter(Boolean).join(' · ')
      : null,
    encoder: common.encodedBy ?? common.encoderSettings ?? null,
    copyright: common.copyright ?? null,
    bpm: typeof common.bpm === 'number' ? common.bpm : null,
    coverArtMime: firstPicture?.format ?? null,
    coverArtSizeBytes: firstPicture?.data?.byteLength ?? null,
    tags: Object.keys(tags).length > 0 ? tags : null,
  };

  return { audio, coverArtDataUrl };
}
