import type {
  AudioMetadata,
  DocumentMetadata,
  FileInfoMetadata,
  FileStructureInfo,
  ForensicsReport,
  GpsMetadata,
  ImageMetadata,
  MissingMetadataItem,
  OverallAssessment,
  PngForensicsData,
  SignatureHit,
  StegoAssessment,
  VideoMetadata,
} from '../../../src/types/metadata';
import { classifyTrailingBytes } from '../integrityEngine';
import { readBoundedForensicSample } from '../streamingReader';
import {
  analyzeGenericImageForensics,
  analyzeJpegForensics,
  analyzeMediaForensics,
  analyzeOfficeForensics,
  analyzePdfForensics,
} from './formatForensics';
import { analyzePngForensics } from './pngDecoder';
import { extractStringsSummary, scanBufferForSignatures } from './stats';

function buildMissingMetadataChecklist(params: {
  file: FileInfoMetadata;
  image: ImageMetadata | null;
  video: VideoMetadata | null;
  audio: AudioMetadata | null;
  document: DocumentMetadata | null;
  gps: GpsMetadata | null;
}): MissingMetadataItem[] {
  const makeModel = [params.image?.exif?.make || params.video?.deviceMake, params.image?.exif?.model || params.video?.deviceModel]
    .filter(Boolean)
    .join(' ');
  const captureDate =
    params.image?.exif?.dateTimeOriginalRaw ||
    params.image?.exif?.dateTimeOriginal ||
    params.video?.creationDate ||
    params.document?.creationDate ||
    null;
  const software =
    params.image?.exif?.software ||
    params.video?.encoder ||
    params.audio?.encoder ||
    params.document?.producer ||
    params.document?.creator ||
    null;
  const author =
    params.image?.exif?.artist ||
    params.audio?.artist ||
    params.document?.author ||
    params.image?.exif?.copyright ||
    params.audio?.copyright ||
    null;
  const orientation = params.image?.orientation || (params.video?.rotation ? `${params.video.rotation}°` : null);

  return [
    { key: 'make_model', label: 'Camera make & model', present: Boolean(makeModel), valuePreview: makeModel || null, sensitive: true },
    { key: 'gps', label: 'GPS coordinates', present: Boolean(params.gps), valuePreview: params.gps?.formattedDecimal ?? null, sensitive: true },
    { key: 'capture_date', label: 'Capture / creation date', present: Boolean(captureDate), valuePreview: captureDate },
    { key: 'device', label: 'Lens / device identifier', present: Boolean(params.image?.exif?.lensModel || params.image?.exif?.bodySerialNumber), valuePreview: params.image?.exif?.lensModel ?? null, sensitive: true },
    { key: 'software', label: 'Software / encoder', present: Boolean(software), valuePreview: software, sensitive: true },
    { key: 'author', label: 'Author & copyright', present: Boolean(author), valuePreview: author, sensitive: true },
    { key: 'original_filename', label: 'Original embedded filename', present: false, valuePreview: null },
    { key: 'orientation', label: 'Orientation / rotation', present: Boolean(orientation), valuePreview: orientation },
  ];
}

function classifyDimensions(width: number | null, height: number | null): string {
  if (!width || !height) return 'Non-visual / unknown';
  const pixels = width * height;
  if (pixels <= 4096) return 'Icon / micro test pattern';
  if (pixels < 300_000) return 'Low-resolution / thumbnail';
  if (pixels < 2_500_000) return 'Standard HD / web image';
  if (pixels < 10_000_000) return 'High-resolution (4K class)';
  return 'Ultra-high-resolution camera master';
}

function buildStegoAssessment(
  png: PngForensicsData | undefined,
  trailingDataBytes: number,
  signatureHits: SignatureHit[]
): StegoAssessment {
  const reasons: string[] = [];
  const limits = [
    'Statistical randomness tests cannot distinguish encrypted payloads from high-noise or synthetic random images.',
    'High entropy alone does not prove hidden data is present; modern compressed formats naturally approach 7.5–8.0 bits/byte.',
    'Absence of statistical indicators does not rule out adaptive or low-payload steganography.',
  ];

  let score = 0;
  if (trailingDataBytes > 0) {
    score += 2;
    reasons.push(`${trailingDataBytes.toLocaleString()} trailing byte(s) appended after the container end marker.`);
  }
  const hiddenHits = signatureHits.filter((h) => h.location !== 'file' || h.offset > 0);
  if (hiddenHits.length > 0) {
    score += 2;
    reasons.push(
      `Detected ${hiddenHits.length} embedded signature hit(s): ${hiddenHits.slice(0, 4).map((h) => `${h.signature} (${h.location})`).join(', ')}.`
    );
  }
  if (png && png.crcErrors > 0) {
    score += 1;
    reasons.push(`${png.crcErrors} PNG chunk CRC error(s) detected.`);
  }
  if (png?.chiSquare && png.chiSquare.pValue > 0.98 && png.neighborCorrelation) {
    // Only flag chi-square if image also has natural spatial correlation (> 0.5)
    if (Math.abs(png.neighborCorrelation.horizontalR) > 0.5) {
      score += 2;
      reasons.push(`Chi-square PoV p-value (${png.chiSquare.pValue.toFixed(4)}) is unusually high on a spatially correlated image.`);
    }
  }
  if (png && png.lsbExtraction.length > 0) {
    const rLsb = png.lsbExtraction[0];
    if (rLsb.entropy > 7.9 && png.neighborCorrelation && Math.abs(png.neighborCorrelation.horizontalR) > 0.6) {
      score += 1;
      reasons.push(`R-channel LSB stream entropy (${rLsb.entropy.toFixed(3)}) is very high relative to smooth neighboring pixels.`);
    }
  }

  if (score >= 2) {
    return {
      verdict: 'suspicious',
      verdictLabel: 'Suspicious indicators',
      confidence: score >= 3 ? 'moderate' : 'low',
      summary: 'One or more structural or statistical anomalies warrant manual review.',
      reasons,
      limits,
    };
  }
  if (score === 1 || (png && png.chiSquare && png.chiSquare.pValue > 0.05 && png.chiSquare.pValue <= 0.98)) {
    return {
      verdict: 'inconclusive',
      verdictLabel: 'Inconclusive',
      confidence: 'low',
      summary: 'Minor or ambiguous statistical readings were observed without strong structural evidence of hidden payloads.',
      reasons: reasons.length > 0 ? reasons : ['Chi-square LSB reading falls in the intermediate statistically inconclusive band.'],
      limits,
    };
  }
  return {
    verdict: 'no_evidence',
    verdictLabel: 'No evidence found',
    confidence: 'moderate',
    summary: 'No appended payloads, embedded file signatures, or strong LSB anomalies were detected.',
    reasons: reasons.length > 0 ? reasons : ['Container structure ended cleanly with no trailing bytes or unexpected signatures.'],
    limits,
  };
}

export async function runForensicsEngine(params: {
  filePath: string;
  file: FileInfoMetadata;
  image: ImageMetadata | null;
  video: VideoMetadata | null;
  audio: AudioMetadata | null;
  document: DocumentMetadata | null;
  gps: GpsMetadata | null;
  structure: FileStructureInfo;
  rawExifTool: Record<string, string | number | boolean | null> | null;
  coverArtPresent: boolean;
}): Promise<ForensicsReport> {
  const sampleView = await readBoundedForensicSample(params.filePath, params.file.sizeBytes);
  const canReadFull = sampleView.mode === 'full';
  const buf = sampleView.combinedBuffer;

  const fullFileEntropy = sampleView.overallEntropy;
  const stringsSummary = extractStringsSummary(buf);
  let signatureHits: SignatureHit[] = scanBufferForSignatures(buf, 'file', true, 12);
  let trailingDataBytes = 0;

  let png: ForensicsReport['png'];
  let jpeg: ForensicsReport['jpeg'];
  let genericImage: ForensicsReport['genericImage'];
  let pdf: ForensicsReport['pdf'];
  let office: ForensicsReport['office'];
  let media: ForensicsReport['media'];

  let width: number | null = params.image?.width ?? params.video?.width ?? null;
  let height: number | null = params.image?.height ?? params.video?.height ?? null;
  let transparency = 'Not applicable';
  let integrityStatus: OverallAssessment['integrityStatus'] = 'valid';
  let integritySummary = 'Container structure and markers appear valid.';
  let benignSmallTrailer = false;

  if (params.file.mimeType === 'image/png' && canReadFull) {
    const pngRes = analyzePngForensics(buf);
    png = pngRes;
    trailingDataBytes = pngRes.trailingBytesCount;
    signatureHits = pngRes.signatureHits;
    width = pngRes.ihdr?.width ?? width;
    height = pngRes.ihdr?.height ?? height;
    transparency = pngRes.imageFacts.hasTransparency
      ? pngRes.colorAnalysis.fullyTransparentPixels && pngRes.colorAnalysis.fullyTransparentPixels > 0
        ? `Alpha channel present (${pngRes.colorAnalysis.fullyTransparentPixels.toLocaleString()} transparent px)`
        : 'Alpha channel present (all pixels opaque)'
      : 'No alpha channel';
    if (!pngRes.signatureValid || pngRes.crcErrors > 0) {
      integrityStatus = 'invalid';
      integritySummary = !pngRes.signatureValid
        ? 'Invalid PNG file signature.'
        : `${pngRes.crcErrors} chunk CRC mismatch(es) detected — may indicate corruption or modification.`;
    } else if (pngRes.trailingBytesCount > 0) {
      benignSmallTrailer = pngRes.trailingBytesCount <= 64;
      integrityStatus = benignSmallTrailer ? 'valid' : 'warning';
      integritySummary = benignSmallTrailer
        ? `All chunk CRCs valid; ${pngRes.trailingBytesCount} trailing byte(s) follow IEND (likely benign trailer).`
        : `All chunk CRCs valid, but ${pngRes.trailingBytesCount.toLocaleString()} trailing byte(s) follow IEND.`;
    } else {
      integritySummary = `All ${pngRes.chunks.length} chunk CRCs verified; IEND ends cleanly at EOF.`;
    }
  } else if (params.file.mimeType === 'image/jpeg' && canReadFull) {
    const jpegRes = analyzeJpegForensics(buf);
    jpeg = jpegRes;
    trailingDataBytes = jpegRes.bytesAfterEoi;
    width = jpegRes.width ?? width;
    height = jpegRes.height ?? height;
    transparency = 'Not supported by JPEG';
    if (jpegRes.bytesAfterEoi > 0) {
      const tailSlice = buf.subarray(Math.max(0, buf.length - jpegRes.bytesAfterEoi));
      const classified = classifyTrailingBytes('JPEG', tailSlice, buf.length - jpegRes.bytesAfterEoi, buf.length);
      benignSmallTrailer = !classified.isTamperingLikely && (classified.severity === 'info' || classified.severity === 'notice');
      integrityStatus = benignSmallTrailer ? 'valid' : 'warning';
      integritySummary = benignSmallTrailer
        ? `${jpegRes.bytesAfterEoi.toLocaleString()} byte(s) after EOI classified as ${classified.classification}.`
        : `${jpegRes.bytesAfterEoi.toLocaleString()} trailing byte(s) found after EOI marker (${classified.classification}).`;
    }
  } else if (params.file.category === 'image' && canReadFull) {
    const imgRes = analyzeGenericImageForensics(buf, params.file.mimeType);
    genericImage = imgRes;
    trailingDataBytes = imgRes.trailingBytes;
    if (imgRes.trailingBytes > 0) {
      benignSmallTrailer = imgRes.trailingBytes <= 64;
      integrityStatus = benignSmallTrailer ? 'valid' : 'warning';
      integritySummary = `${imgRes.trailingBytes.toLocaleString()} trailing byte(s) follow expected image boundary.`;
    }
  } else if (params.file.mimeType === 'application/pdf' && canReadFull) {
    const pdfRes = analyzePdfForensics(buf, params.document);
    pdf = pdfRes;
    trailingDataBytes = pdfRes.trailingBytesAfterEof;
    if (pdfRes.hasJavaScript) {
      integrityStatus = 'warning';
      integritySummary = 'Embedded JavaScript actions detected inside PDF structure.';
    } else if (pdfRes.trailingBytesAfterEof > 0) {
      benignSmallTrailer = pdfRes.trailingBytesAfterEof <= 64;
      integrityStatus = benignSmallTrailer ? 'valid' : 'warning';
      integritySummary = `${pdfRes.trailingBytesAfterEof.toLocaleString()} byte(s) appear after final %%EOF marker.`;
    }
  } else if (params.file.category === 'document' && params.document && params.document.docType !== 'pdf') {
    const officeRes = await analyzeOfficeForensics(params.filePath, params.document);
    office = officeRes;
    if (officeRes.hasMacros) {
      integrityStatus = 'warning';
      integritySummary = 'Macro archive (vbaProject.bin) detected inside document container.';
    }
  } else if (params.file.category === 'video' || params.file.category === 'audio') {
    media = analyzeMediaForensics({
      video: params.video,
      audio: params.audio,
      structureSegments: params.structure.segments,
      rawExifTool: params.rawExifTool,
      coverArtPresent: params.coverArtPresent,
    });
  }

  const checklist = buildMissingMetadataChecklist(params);
  const presentCount = checklist.filter((c) => c.present).length;
  const metadataRichness =
    presentCount >= 5 ? `Rich (${presentCount}/8 standard fields)` : presentCount >= 2 ? `Moderate (${presentCount}/8 standard fields)` : `Sparse (${presentCount}/8 standard fields)`;

  const stegoAssessment = buildStegoAssessment(png, benignSmallTrailer ? 0 : trailingDataBytes, signatureHits);

  const conclusion =
    integrityStatus === 'invalid'
      ? 'Structural integrity checks flagged invalid signatures or corrupted CRCs. Treat this file cautiously and review the chunk table.'
      : stegoAssessment.verdict === 'suspicious'
        ? 'File structure shows anomalies or trailing data that may warrant deeper forensic examination. Statistical indicators alone do not prove concealment.'
        : canReadFull
          ? 'Structural inspection completed cleanly with no definitive signs of corruption or appended payloads. Remember that missing metadata does not prove a file was stripped or edited.'
          : 'Large-file sampled inspection completed (head, interior blocks, and tail) to keep memory strictly bounded. Use exhaustive scan for full-file statistical pass.';

  return {
    category: params.file.category,
    fullFileEntropy,
    fullFileBytes: params.file.sizeBytes,
    trailingDataBytes,
    signatureHits,
    stringsSummary,
    missingMetadataChecklist: checklist,
    missingMetadataNote:
      'Absence of metadata does not prove an image or document was never captured with a camera, edited, or stripped.',
    stegoAssessment,
    overallAssessment: {
      dimensionsClass: classifyDimensions(width, height),
      format: params.file.signatureLabel,
      transparency,
      metadataRichness,
      integrityStatus,
      integritySummary,
      conclusion,
    },
    png,
    jpeg,
    genericImage,
    pdf,
    office,
    media,
    entropyMap: sampleView.entropyMap,
    analysisMode: sampleView.mode,
  };
}
