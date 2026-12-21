import type {
  AudioMetadata,
  CaptureTimelineEvent,
  DocumentMetadata,
  FileInfoMetadata,
  GpsMetadata,
  ImageMetadata,
  IntegrityIndicator,
  MetadataConflict,
  SmartInsight,
  VideoMetadata,
} from '../../src/types/metadata';

const EDIT_SOFTWARE_PATTERNS = [
  /photoshop/i,
  /lightroom/i,
  /gimp/i,
  /canva/i,
  /snapseed/i,
  /vsco/i,
  /affinity/i,
  /pixelmator/i,
  /premiere/i,
  /davinci/i,
  /after effects/i,
  /capcut/i,
  /ffmpeg/i,
  /handbrake/i,
  /acrobat/i,
  /ilovepdf/i,
  /smallpdf/i,
];

function parseDateSafe(raw: string | null | undefined): Date | null {
  if (!raw) return null;
  // Handle EXIF format YYYY:MM:DD HH:MM:SS
  const normalized = raw.replace(/^(\d{4}):(\d{2}):(\d{2})/, '$1-$2-$3');
  const d = new Date(normalized);
  return Number.isNaN(d.getTime()) ? null : d;
}

export function buildCaptureTimeline(params: {
  file: FileInfoMetadata;
  image: ImageMetadata | null;
  video: VideoMetadata | null;
  document: DocumentMetadata | null;
  gps: GpsMetadata | null;
}): CaptureTimelineEvent[] {
  const events: CaptureTimelineEvent[] = [];

  if (params.image?.exif?.dateTimeOriginalRaw || params.image?.exif?.dateTimeOriginal) {
    events.push({
      label: 'EXIF DateTimeOriginal',
      rawValue: params.image.exif.dateTimeOriginalRaw || params.image.exif.dateTimeOriginal!,
      source: 'ExifTool',
      timezoneOffset: params.image.exif.offsetTimeOriginal ?? null,
      kind: 'capture',
    });
  }
  if (params.image?.exif?.modifyDate) {
    events.push({
      label: 'EXIF ModifyDate',
      rawValue: params.image.exif.modifyDate,
      source: 'ExifTool',
      kind: 'modify',
    });
  }
  if (params.video?.creationDateRaw || params.video?.creationDate) {
    events.push({
      label: 'Container Creation Time',
      rawValue: params.video.creationDateRaw || params.video.creationDate!,
      source: 'ffprobe',
      kind: 'capture',
    });
  }
  if (params.document?.creationDateRaw || params.document?.creationDate) {
    events.push({
      label: 'Document Created',
      rawValue: params.document.creationDateRaw || params.document.creationDate!,
      source: params.document.docType === 'pdf' ? 'pdf-lib' : 'OOXML Parser',
      kind: 'capture',
    });
  }
  if (params.document?.modificationDateRaw || params.document?.modificationDate) {
    events.push({
      label: 'Document Modified',
      rawValue: params.document.modificationDateRaw || params.document.modificationDate!,
      source: params.document.docType === 'pdf' ? 'pdf-lib' : 'OOXML Parser',
      kind: 'modify',
    });
  }
  if (params.gps?.timestamp) {
    events.push({
      label: 'GPS Date Stamp',
      rawValue: params.gps.timestamp,
      source: 'ExifTool',
      kind: 'gps',
    });
  }
  if (params.file.modifiedAt) {
    events.push({
      label: 'File Modified',
      rawValue: params.file.modifiedAt,
      source: 'Filesystem',
      kind: 'filesystem',
    });
  }

  return events;
}

export function generateSmartInsights(params: {
  file: FileInfoMetadata;
  image: ImageMetadata | null;
  video: VideoMetadata | null;
  audio: AudioMetadata | null;
  document: DocumentMetadata | null;
  gps: GpsMetadata | null;
  conflicts: MetadataConflict[];
  embeddedThumbDimensions: string | null;
}): { insights: SmartInsight[]; integrity: IntegrityIndicator } {
  const insights: SmartInsight[] = [];

  // 1. Extension mismatch
  if (params.file.extensionMismatch) {
    insights.push({
      id: 'ext-mismatch',
      severity: 'high',
      category: 'extension',
      title: 'File extension does not match binary signature',
      explanation: `Uploaded as .${params.file.declaredExtension || 'none'}, but magic bytes identify it as ${params.file.detectedExtension.toUpperCase()} (${params.file.mimeType}). This may indicate renaming, mislabeling, or an attempt to obscure the file type.`,
      evidenceFields: ['file.declaredExtension', 'file.detectedExtension', 'file.mimeType'],
    });
  }

  // 2. GPS present
  if (params.gps) {
    insights.push({
      id: 'gps-present',
      severity: 'high',
      category: 'gps',
      title: 'Embedded geolocation coordinates present',
      explanation:
        'Precise latitude/longitude metadata is stored inside this file. Sharing the original file publicly may reveal a capture location.',
      evidenceFields: ['gps.latitude', 'gps.longitude'],
    });
  }

  // 3. Edit-software traces
  const softwareStr =
    params.image?.exif?.software ??
    params.video?.encoder ??
    params.document?.producer ??
    params.audio?.encoder ??
    null;
  if (softwareStr && EDIT_SOFTWARE_PATTERNS.some((p) => p.test(softwareStr))) {
    insights.push({
      id: 'edit-software',
      severity: 'medium',
      category: 'software',
      title: 'Editing or processing software trace found',
      explanation: `The software field records "${softwareStr}". This may indicate post-processing, re-encoding, or export from an editing application after original capture.`,
      evidenceFields: ['exif.software', 'video.encoder', 'document.producer'],
    });
  }

  // 4. Date inconsistencies
  const exifCapture = parseDateSafe(params.image?.exif?.dateTimeOriginal);
  const exifModify = parseDateSafe(params.image?.exif?.modifyDate);
  if (exifCapture && exifModify && exifModify.getTime() < exifCapture.getTime()) {
    insights.push({
      id: 'date-order-exif',
      severity: 'medium',
      category: 'date',
      title: 'EXIF modify date precedes capture date',
      explanation:
        'The recorded modification timestamp is earlier than the original capture date. This may indicate clock drift, timezone mismatch, or manual metadata editing.',
      evidenceFields: ['exif.dateTimeOriginal', 'exif.modifyDate'],
    });
  }

  const docCreated = parseDateSafe(params.document?.creationDate);
  const docModified = parseDateSafe(params.document?.modificationDate);
  if (docCreated && docModified && docModified.getTime() < docCreated.getTime()) {
    insights.push({
      id: 'date-order-doc',
      severity: 'medium',
      category: 'date',
      title: 'Document modified date precedes creation date',
      explanation:
        'The internal modification date is earlier than the creation date. This may indicate editing on a system with a skewed clock or altered document properties.',
      evidenceFields: ['document.creationDate', 'document.modificationDate'],
    });
  }

  // 5. Device fingerprint / serial numbers
  if (params.image?.exif?.bodySerialNumber || params.image?.exif?.lensSerialNumber) {
    insights.push({
      id: 'serial-present',
      severity: 'high',
      category: 'device',
      title: 'Unique hardware serial number embedded',
      explanation:
        'Camera or lens serial numbers can link multiple separate files back to the same physical equipment.',
      evidenceFields: ['exif.bodySerialNumber', 'exif.lensSerialNumber'],
    });
  } else if (params.image?.exif?.make || params.image?.exif?.model || params.video?.deviceModel) {
    insights.push({
      id: 'device-fingerprint',
      severity: 'low',
      category: 'device',
      title: 'Capture device make and model stored',
      explanation:
        'Hardware identifiers are present. While useful for photography records, they can reveal the device used to capture this media.',
      evidenceFields: ['exif.make', 'exif.model', 'video.deviceModel'],
    });
  }

  // 6. Embedded thumbnail ratio mismatch
  if (params.embeddedThumbDimensions && params.image?.width && params.image?.height) {
    const match = params.embeddedThumbDimensions.match(/(\d+)\s*×\s*(\d+)/);
    if (match) {
      const tw = Number.parseInt(match[1], 10);
      const th = Number.parseInt(match[2], 10);
      if (tw > 0 && th > 0) {
        const mainRatio = params.image.width / params.image.height;
        const thumbRatio = tw / th;
        if (Math.abs(mainRatio - thumbRatio) > 0.15 && Math.abs(mainRatio - 1 / thumbRatio) > 0.15) {
          insights.push({
            id: 'thumb-mismatch',
            severity: 'medium',
            category: 'thumbnail',
            title: 'Embedded thumbnail aspect ratio differs from main image',
            explanation: `The embedded IFD1 thumbnail (${tw}×${th}) does not match the main image aspect ratio (${params.image.width}×${params.image.height}). This may indicate cropping or editing without regenerating the thumbnail.`,
            evidenceFields: ['IFD1:ThumbnailImageWidth', 'IFD1:ThumbnailImageHeight', 'image.dimensions'],
          });
        }
      }
    }
  }

  // 7. Missing expected metadata
  if (params.file.mimeType === 'image/jpeg' && !params.image?.exif) {
    insights.push({
      id: 'missing-exif',
      severity: 'info',
      category: 'missing',
      title: 'JPEG contains no EXIF camera block',
      explanation:
        'Most cameras and phones write EXIF tags into JPEG files. Absence of EXIF may indicate the file was re-saved, exported from the web, or scrubbed by a messaging/social platform.',
      evidenceFields: ['image.exif'],
    });
  }

  // 8. Document security / collaboration indicators
  if (params.document?.hasJavaScript) {
    insights.push({
      id: 'pdf-js',
      severity: 'high',
      category: 'document',
      title: 'PDF contains JavaScript markers',
      explanation:
        'Script objects (/JS or /JavaScript) were detected inside the PDF structure. Exercise caution before opening in viewers that execute scripts.',
      evidenceFields: ['document.hasJavaScript'],
    });
  }
  if (params.document?.hasMacros) {
    insights.push({
      id: 'office-macros',
      severity: 'high',
      category: 'document',
      title: 'Office macro project detected',
      explanation: 'A VBA macro archive (vbaProject.bin) is embedded inside this document.',
      evidenceFields: ['document.hasMacros'],
    });
  }
  if (params.document?.hasTrackedChanges) {
    insights.push({
      id: 'docx-tracked',
      severity: 'medium',
      category: 'document',
      title: 'Tracked revision markup detected',
      explanation:
        'This document contains revision XML tags (insertions or deletions), which may preserve prior edited text or reviewer names.',
      evidenceFields: ['document.hasTrackedChanges'],
    });
  }
  if (params.document?.hasComments && (params.document.commentCount ?? 0) > 0) {
    insights.push({
      id: 'doc-comments',
      severity: 'low',
      category: 'document',
      title: `${params.document.commentCount} embedded comment(s) detected`,
      explanation: 'Review comments can retain internal notes and author identities.',
      evidenceFields: ['document.commentCount'],
    });
  }
  if (params.document?.hasAttachments) {
    insights.push({
      id: 'doc-attachments',
      severity: 'medium',
      category: 'document',
      title: 'Embedded file attachments present',
      explanation: 'This document references embedded files that may carry separate metadata.',
      evidenceFields: ['document.hasAttachments'],
    });
  }

  // 9. Cross-tool conflicts
  for (const conflict of params.conflicts) {
    insights.push({
      id: `conflict-${conflict.id}`,
      severity: 'medium',
      category: 'conflict',
      title: `Parser conflict on ${conflict.label}`,
      explanation: conflict.note,
      evidenceFields: [conflict.field],
    });
  }

  // Overall Integrity Indicator
  const hasHigh = insights.some(
    (i) =>
      i.severity === 'high' &&
      (i.category === 'extension' || i.category === 'document')
  );
  const hasCaution =
    params.conflicts.length > 0 ||
    insights.some(
      (i) =>
        i.category === 'date' ||
        i.category === 'thumbnail' ||
        i.category === 'software' ||
        i.category === 'document'
    );

  let integrity: IntegrityIndicator;
  if (hasHigh) {
    integrity = {
      level: 'alert',
      label: 'Review recommended',
      summary: 'Active content flags or a binary/extension mismatch were detected.',
    };
  } else if (hasCaution) {
    integrity = {
      level: 'caution',
      label: 'Indicators noted',
      summary: 'Editing traces, timestamp drift, or parser differences may warrant review.',
    };
  } else {
    integrity = {
      level: 'clean',
      label: 'No anomalies noted',
      summary: 'No structural mismatches, timestamp inversions, or tool conflicts were observed.',
    };
  }

  return { insights, integrity };
}
