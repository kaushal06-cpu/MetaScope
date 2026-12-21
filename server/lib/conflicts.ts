import type {
  AudioMetadata,
  ImageMetadata,
  MetadataConflict,
  VideoMetadata,
} from '../../src/types/metadata';

function asNum(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string') {
    const parsed = Number.parseFloat(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

/**
 * Cross-checks primary ExifTool output against secondary extractors (exifr, ffprobe, music-metadata).
 * Reports real disagreements rather than silently choosing one value.
 */
export function detectMetadataConflicts(params: {
  exiftoolRaw: Record<string, string | number | boolean | null> | null;
  image: ImageMetadata | null;
  video: VideoMetadata | null;
  audio: AudioMetadata | null;
}): MetadataConflict[] {
  const conflicts: MetadataConflict[] = [];
  const et = params.exiftoolRaw ?? {};

  // 1. Image dimensions: ExifTool vs header/exifr
  if (params.image?.width && params.image?.height) {
    const etW = asNum(et['File:ImageWidth'] ?? et['EXIF:ExifImageWidth'] ?? et['IFD0:ImageWidth']);
    const etH = asNum(et['File:ImageHeight'] ?? et['EXIF:ExifImageHeight'] ?? et['IFD0:ImageHeight']);
    if (etW && etH && (etW !== params.image.width || etH !== params.image.height)) {
      conflicts.push({
        id: 'image-dimensions',
        field: 'image.dimensions',
        label: 'Image dimensions',
        values: [
          { source: 'ExifTool', value: `${etW} × ${etH}` },
          { source: 'exifr', value: `${params.image.width} × ${params.image.height}` },
        ],
        note: 'Header dimensions and EXIF tags report different pixel sizes, which may indicate cropping or resizing without updating EXIF.',
      });
    }
  }

  // 2. Camera Make: ExifTool vs exifr
  const etMake = typeof et['IFD0:Make'] === 'string' ? et['IFD0:Make'].trim() : null;
  const exifrMake = params.image?.exif?.make?.trim() ?? null;
  if (etMake && exifrMake && etMake.toLowerCase() !== exifrMake.toLowerCase()) {
    conflicts.push({
      id: 'camera-make',
      field: 'exif.make',
      label: 'Camera make',
      values: [
        { source: 'ExifTool', value: etMake },
        { source: 'exifr', value: exifrMake },
      ],
      note: 'Different parsers returned differing camera manufacturer strings.',
    });
  }

  // 3. Video duration: ExifTool vs ffprobe (tolerance 0.25s)
  if (params.video?.durationSeconds !== null && params.video?.durationSeconds !== undefined) {
    const etDur = asNum(et['QuickTime:Duration'] ?? et['Matroska:Duration'] ?? et['RIFF:Duration']);
    if (etDur !== null && Math.abs(etDur - params.video.durationSeconds) > 0.25) {
      conflicts.push({
        id: 'video-duration',
        field: 'video.durationSeconds',
        label: 'Video duration',
        values: [
          { source: 'ExifTool', value: `${etDur.toFixed(2)}s` },
          { source: 'ffprobe', value: `${params.video.durationSeconds.toFixed(2)}s` },
        ],
        note: 'Container metadata duration differs from stream duration reported by ffprobe.',
      });
    }
  }

  // 4. Audio duration: ExifTool vs music-metadata (tolerance 0.5s)
  if (params.audio?.durationSeconds !== null && params.audio?.durationSeconds !== undefined) {
    const etDur = asNum(et['MPEG:Duration'] ?? et['FLAC:Duration'] ?? et['QuickTime:Duration'] ?? et['RIFF:Duration']);
    if (etDur !== null && Math.abs(etDur - params.audio.durationSeconds) > 0.5) {
      conflicts.push({
        id: 'audio-duration',
        field: 'audio.durationSeconds',
        label: 'Audio duration',
        values: [
          { source: 'ExifTool', value: `${etDur.toFixed(2)}s` },
          { source: 'music-metadata', value: `${params.audio.durationSeconds.toFixed(2)}s` },
        ],
        note: 'Header duration differs from decoded frame duration estimate.',
      });
    }
  }

  return conflicts;
}
