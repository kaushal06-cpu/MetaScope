import type {
  C2paSummary,
  DocumentMetadata,
  FileInfoMetadata,
  ForensicsReport,
  ImageMetadata,
  IntegrityCheckItem,
  IntegrityReport,
  IntegritySeverity,
  MetadataConflict,
  PdfSignatureSummary,
  TrailingDataFinding,
} from '../../src/types/metadata';
import { computeByteEntropy } from './forensics/stats';

function toHexPreview(buf: Buffer): string {
  return buf
    .subarray(0, 48)
    .toString('hex')
    .toUpperCase()
    .replace(/(..)/g, '$1 ')
    .trim();
}

function toAsciiPreview(buf: Buffer): string {
  const slice = buf.subarray(0, 48);
  let out = '';
  for (let i = 0; i < slice.length; i += 1) {
    const b = slice[i];
    out += b >= 32 && b <= 126 ? String.fromCharCode(b) : '.';
  }
  return out;
}

/**
 * Classifies trailing/unexplained bytes using known mobile/camera/container trailer signatures
 * instead of treating every trailing byte as tampering.
 * A 35-byte Samsung/phone trailer is classified as Info/Notice, NOT tampering.
 */
export function classifyTrailingBytes(
  container: string,
  trailingBuf: Buffer,
  offset: number,
  fileSizeBytes: number
): TrailingDataFinding {
  const sizeBytes = trailingBuf.length;
  const percentOfFile = fileSizeBytes > 0 ? Number(((sizeBytes / fileSizeBytes) * 100).toFixed(3)) : 0;
  const entropy = computeByteEntropy(trailingBuf);
  const ascii = trailingBuf.subarray(0, Math.min(trailingBuf.length, 256)).toString('latin1');
  const hexPreview = toHexPreview(trailingBuf);
  const asciiPreview = toAsciiPreview(trailingBuf);

  // Known benign camera/phone/media trailers
  if (ascii.includes('SEFT') || ascii.includes('SEFH') || /Image_UTC_Data|MotionPhoto|Samsung/i.test(ascii)) {
    return {
      container,
      offset,
      sizeBytes,
      percentOfFile,
      classification: 'Samsung / Android Motion Photo Trailer (SEFT)',
      severity: 'info',
      explanation: 'Common phone camera metadata trailer (e.g., Samsung SEFT/UTC marker). This is standard camera output and does not indicate tampering.',
      hexPreview,
      asciiPreview,
      knownSignature: 'SEFT',
      isTamperingLikely: false,
    };
  }
  if (ascii.includes('MPF\0') || (sizeBytes > 1000 && trailingBuf[0] === 0xff && trailingBuf[1] === 0xd8 && trailingBuf[2] === 0xff)) {
    return {
      container,
      offset,
      sizeBytes,
      percentOfFile,
      classification: 'Embedded JPEG / MPF Secondary Image (Gain Map / Preview)',
      severity: 'info',
      explanation: 'An embedded JPEG follows the primary image stream — commonly used by iPhone/Android Ultra HDR gain maps, portrait depth maps, or MPF multi-picture containers.',
      hexPreview,
      asciiPreview,
      knownSignature: 'FF D8 FF / MPF',
      isTamperingLikely: false,
    };
  }
  if (ascii.includes('ftyp')) {
    return {
      container,
      offset,
      sizeBytes,
      percentOfFile,
      classification: 'Embedded MP4 / Motion Photo Video',
      severity: 'info',
      explanation: 'An ISO BMFF (MP4/MOV) box follows the image stream — standard for Google Pixel / Android Motion Photos.',
      hexPreview,
      asciiPreview,
      knownSignature: 'ftyp',
      isTamperingLikely: false,
    };
  }
  if (/Insta360|8db42d69/i.test(ascii)) {
    return {
      container,
      offset,
      sizeBytes,
      percentOfFile,
      classification: 'Insta360 Telemetry / Stitch Trailer',
      severity: 'info',
      explanation: 'Vendor trailer written by Insta360 cameras for stabilization or lens stitching.',
      hexPreview,
      asciiPreview,
      knownSignature: 'Insta360',
      isTamperingLikely: false,
    };
  }
  if (/\bDJI\b/i.test(ascii)) {
    return {
      container,
      offset,
      sizeBytes,
      percentOfFile,
      classification: 'DJI Camera / Drone Trailer',
      severity: 'info',
      explanation: 'Vendor metadata or telemetry block appended by DJI camera firmware.',
      hexPreview,
      asciiPreview,
      knownSignature: 'DJI',
      isTamperingLikely: false,
    };
  }
  if (ascii.includes('8BIM')) {
    return {
      container,
      offset,
      sizeBytes,
      percentOfFile,
      classification: 'Adobe Photoshop Resource Trailer (8BIM)',
      severity: 'notice',
      explanation: 'Photoshop-specific image resource block appended after container end.',
      hexPreview,
      asciiPreview,
      knownSignature: '8BIM',
      isTamperingLikely: false,
    };
  }
  if (trailingBuf.length >= 4 && trailingBuf[0] === 0x50 && trailingBuf[1] === 0x4b && trailingBuf[2] === 0x03 && trailingBuf[3] === 0x04) {
    return {
      container,
      offset,
      sizeBytes,
      percentOfFile,
      classification: 'Appended ZIP Archive Payload',
      severity: 'critical',
      explanation: 'A complete ZIP archive signature (PK\\x03\\x04) begins after the container end marker. This may indicate a polyglot file or concealed payload.',
      hexPreview,
      asciiPreview,
      knownSignature: 'PK\\x03\\x04',
      isTamperingLikely: true,
    };
  }

  // Small unknown phone/encoder padding trailer (<= 128 bytes)
  if (sizeBytes <= 128) {
    const allPrintable = trailingBuf.every((b) => (b >= 32 && b <= 126) || b === 0 || b === 9 || b === 10 || b === 13);
    const severity: IntegritySeverity = sizeBytes <= 64 ? 'info' : 'notice';
    return {
      container,
      offset,
      sizeBytes,
      percentOfFile,
      classification: allPrintable
        ? `Short Trailing Text / Camera Tag (${sizeBytes} B)`
        : `Short Trailing Padding / Phone Trailer (${sizeBytes} B)`,
      severity,
      explanation:
        'A small trailing block (common from mobile camera firmware, editors, or padding) was found after the container end marker. By itself, this does not indicate tampering.',
      hexPreview,
      asciiPreview,
      knownSignature: null,
      isTamperingLikely: false,
    };
  }

  // Larger printable text block
  const printableCount = trailingBuf.filter((b) => (b >= 32 && b <= 126) || b === 9 || b === 10 || b === 13).length;
  if (printableCount / sizeBytes > 0.8) {
    return {
      container,
      offset,
      sizeBytes,
      percentOfFile,
      classification: `Appended Printable Text Block (${sizeBytes.toLocaleString()} B)`,
      severity: 'notice',
      explanation: 'Readable ASCII/UTF-8 text follows the container end marker. Review the ASCII preview to verify whether this is expected metadata or appended notes.',
      hexPreview,
      asciiPreview,
      knownSignature: null,
      isTamperingLikely: false,
    };
  }

  // Large high-entropy block
  if (entropy >= 7.3) {
    return {
      container,
      offset,
      sizeBytes,
      percentOfFile,
      classification: `High-Entropy Appended Block (${entropy.toFixed(2)} bits/byte)`,
      severity: sizeBytes > 4096 ? 'warning' : 'notice',
      explanation:
        'Unrecognized compressed or encrypted-like bytes appear after the container end marker. This may indicate an embedded vendor stream, secondary preview, or appended payload.',
      hexPreview,
      asciiPreview,
      knownSignature: null,
      isTamperingLikely: sizeBytes > 16384,
    };
  }

  return {
    container,
    offset,
    sizeBytes,
    percentOfFile,
    classification: `Unclassified Trailing Data (${sizeBytes.toLocaleString()} B)`,
    severity: 'notice',
    explanation: 'Bytes remain after the standard container boundary without matching a known signature. This may indicate proprietary firmware data or manual modification.',
    hexPreview,
    asciiPreview,
    knownSignature: null,
    isTamperingLikely: false,
  };
}

export function detectC2paCredentials(
  buf: Buffer,
  rawExifTool?: Record<string, string | number | boolean | null> | null
): C2paSummary {
  const latin = buf.toString('latin1');
  const hasC2paBinary = latin.includes('c2pa') || (latin.includes('jumb') && latin.includes('urn:c2pa'));
  const exifActions: string[] = [];
  let exifClaimGen: string | null = null;
  let hasC2paExif = false;

  if (rawExifTool) {
    for (const [k, rawV] of Object.entries(rawExifTool)) {
      if (rawV === null || rawV === undefined) continue;
      const v = String(rawV).trim();
      if (!v) continue;
      if (/^(?:CBOR|JUMBF|C2PA):/i.test(k) || /c2pa\.actions.*digitalSourceType/i.test(k)) {
        hasC2paExif = true;
      }
      if (/(?:^|:)ActionsAction$/i.test(k)) {
        for (const a of v.split(',').map((s) => s.trim()).filter(Boolean)) {
          if (!exifActions.includes(a)) exifActions.push(a);
        }
      }
      if (!exifClaimGen && /(?:^|:)(?:Claim_Generator_InfoName|Claim_?Generator|ActionsSoftwareAgentName)$/i.test(k)) {
        exifClaimGen = v;
      }
    }
  }

  if (!hasC2paBinary && !hasC2paExif) {
    return {
      present: false,
      claimGenerator: null,
      manifestCount: 0,
      actionsDetected: [],
      signaturePresent: false,
      verified: false,
      trustedIssuer: false,
      hashesMatch: false,
      verificationStatus: 'none',
      note: 'No C2PA / Content Credentials (JUMBF) manifest detected.',
    };
  }
  const genMatch = /claim_generator["']?\s*[:=]\s*["']([^"']{2,80})/i.exec(latin);
  const actions: string[] = [...exifActions];
  for (const a of ['c2pa.created', 'c2pa.edited', 'c2pa.cropped', 'c2pa.color_adjustments', 'c2pa.resized', 'c2pa.converted']) {
    if (latin.includes(a) && !actions.includes(a)) actions.push(a);
  }
  const manifestMatches = latin.match(/urn:c2pa:/g);
  const hasSig = latin.includes('c2pa.signature') || latin.includes('cose_sign');
  return {
    present: true,
    claimGenerator: exifClaimGen ?? genMatch?.[1] ?? null,
    manifestCount: manifestMatches ? manifestMatches.length : 1,
    actionsDetected: actions,
    signaturePresent: hasSig,
    verified: false,
    trustedIssuer: false,
    hashesMatch: false,
    verificationStatus: 'present_unverified',
    note: 'C2PA present, not verified. Cryptographic signature, trusted issuer chain, and asset hash binding were not verified locally.',
  };
}

export function detectPdfSignatures(buf: Buffer): PdfSignatureSummary {
  const latin = buf.toString('latin1');
  const sigMatches = latin.match(/\/Type\s*\/Sig\b/g) ?? [];
  const byteRangeRegex = /\/ByteRange\s*\[\s*(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s*\]/g;
  const byteRanges: string[] = [];
  let coversWholeFile: boolean | null = null;
  let m: RegExpExecArray | null;
  while ((m = byteRangeRegex.exec(latin)) !== null && byteRanges.length < 10) {
    byteRanges.push(`[${m[1]} ${m[2]} ${m[3]} ${m[4]}]`);
    const end = Number.parseInt(m[3], 10) + Number.parseInt(m[4], 10);
    if (Math.abs(end - buf.length) <= 8) coversWholeFile = true;
    else if (coversWholeFile === null) coversWholeFile = false;
  }
  const filters = Array.from(new Set((latin.match(/\/Filter\s*\/(Adobe\.PPKLite|ETSI\.CAdES\.detached|Adobe\.PPKMS)/g) ?? []).map((s) => s.replace(/\/Filter\s*\//, ''))));
  const subFilters = Array.from(new Set((latin.match(/\/SubFilter\s*\/([A-Za-z0-9._-]+)/g) ?? []).map((s) => s.replace(/\/SubFilter\s*\//, ''))));
  const signingDates = Array.from(new Set((latin.match(/\/M\s*\((D:[^)]{6,30})\)/g) ?? []).map((s) => s.replace(/^\/M\s*\(|\)$/g, '')))).slice(0, 10);

  const present = sigMatches.length > 0 || byteRanges.length > 0;
  return {
    present,
    count: Math.max(sigMatches.length, byteRanges.length),
    byteRanges,
    filters,
    subFilters,
    signingDates,
    coversWholeFile,
    note: present
      ? 'Digital signature dictionary & ByteRange found. Note: incremental PDF updates appended after a signature are valid PDF workflow steps if listed in revisions.'
      : 'No PDF digital signatures (/Type /Sig) found.',
  };
}

export function buildIntegrityReport(params: {
  file: FileInfoMetadata;
  image: ImageMetadata | null;
  document: DocumentMetadata | null;
  forensics: ForensicsReport | null;
  conflicts: MetadataConflict[];
  sampleBuf: Buffer;
  fullOrTailBuf?: Buffer | null;
  trailingOffset?: number | null;
  mpfDetected?: boolean;
  ultraHdrDetected?: boolean;
  motionPhotoDetected?: boolean;
  validity?: { status: 'valid' | 'damaged' | 'unreadable'; reasons: string[] };
  extensionMismatch?: boolean;
  rawExifTool?: Record<string, string | number | boolean | null> | null;
}): IntegrityReport {
  const { file, image, document, forensics, conflicts, sampleBuf } = params;
  const validity = params.validity ?? { status: 'valid' as const, reasons: [] };
  const extensionMismatch = Boolean(params.extensionMismatch ?? file.extensionMismatch);
  const trailingFindings: TrailingDataFinding[] = [];

  if (params.fullOrTailBuf && params.fullOrTailBuf.length > 0) {
    trailingFindings.push(
      classifyTrailingBytes(
        file.signatureLabel,
        params.fullOrTailBuf,
        params.trailingOffset ?? Math.max(0, file.sizeBytes - params.fullOrTailBuf.length),
        file.sizeBytes
      )
    );
  }

  // Note: PDF incremental updates (multiple %%EOF) are NORMAL, NOT anomalies
  const checks: IntegrityCheckItem[] = [];
  const structValid =
    forensics?.overallAssessment.integrityStatus !== 'invalid' && validity.status === 'valid';
  checks.push({
    id: 'structure',
    label: 'Container structure & magic signature',
    status: structValid ? 'pass' : 'fail',
    weight: 25,
    detail:
      validity.status !== 'valid'
        ? validity.reasons.join(' ') || `Structural validation failed (${validity.status}).`
        : structValid
          ? `${file.signatureLabel} header parsed cleanly.`
          : forensics?.overallAssessment.integritySummary ?? 'Container structure issue detected.',
  });

  if (extensionMismatch) {
    checks.push({
      id: 'extension_match',
      label: 'Extension vs. detected content type',
      status: 'fail',
      weight: 25,
      detail: `Critical mismatch: declared ".${file.declaredExtension}" but content signature indicates ".${file.detectedExtension}" (${file.signatureLabel}).`,
    });
  } else {
    checks.push({
      id: 'extension_match',
      label: 'Extension vs. detected content type',
      status: 'pass',
      weight: 0,
      detail: 'File extension matches detected content signature.',
    });
  }

  if (forensics?.png) {
    const pngOk = forensics.png.crcErrors === 0 && forensics.png.iendOffset !== null;
    checks.push({
      id: 'crc',
      label: 'PNG chunk CRC-32 checksums & IEND',
      status: pngOk ? 'pass' : 'fail',
      weight: 20,
      detail: pngOk
        ? `All ${forensics.png.chunks.length} chunk CRCs verified and IEND present.`
        : [
            forensics.png.crcErrors > 0 ? `${forensics.png.crcErrors} chunk CRC mismatch(es)` : null,
            forensics.png.iendOffset === null ? 'missing IEND terminator' : null,
          ]
            .filter(Boolean)
            .join('; '),
    });
  } else {
    checks.push({
      id: 'crc',
      label: 'Chunk CRC verification',
      status: 'na',
      weight: 0,
      detail: 'Not applicable to this container format.',
    });
  }

  // Trailing bytes check (distinguishes benign phone trailer from tampering)
  const severeTrailer = trailingFindings.find((t) => t.severity === 'critical' || t.severity === 'warning');
  const benignTrailer = trailingFindings.find((t) => t.severity === 'info' || t.severity === 'notice');
  checks.push({
    id: 'trailing',
    label: 'Trailing / appended data check',
    status: severeTrailer ? (severeTrailer.severity === 'critical' ? 'fail' : 'warn') : benignTrailer ? 'notice' : 'pass',
    weight: 20,
    detail: severeTrailer
      ? severeTrailer.classification
      : benignTrailer
        ? `${benignTrailer.classification} (benign)`
        : 'Container ends cleanly at EOF.',
  });

  // Cross-tool & metadata consistency
  checks.push({
    id: 'consistency',
    label: 'EXIF / XMP / IPTC & cross-tool consistency',
    status: conflicts.length === 0 ? 'pass' : 'warn',
    weight: 15,
    detail:
      conflicts.length === 0
        ? 'No conflicting values detected between extraction tools.'
        : `${conflicts.length} conflict(s) found — may indicate re-saving or partial metadata stripping.`,
  });

  // Date consistency
  const dtOrig = image?.exif?.dateTimeOriginal;
  const dtMod = image?.exif?.modifyDate;
  const dateInverted = dtOrig && dtMod && Date.parse(dtMod) < Date.parse(dtOrig);
  checks.push({
    id: 'dates',
    label: 'Timestamp ordering consistency',
    status: dateInverted ? 'warn' : dtOrig || document?.creationDate ? 'pass' : 'na',
    weight: 10,
    detail: dateInverted
      ? 'Modification timestamp precedes capture timestamp — may indicate clock skew or editing.'
      : 'No inverted timestamps detected.',
  });

  // MakerNote & Software traces
  const hasSoftware = Boolean(image?.exif?.software || document?.producer);
  checks.push({
    id: 'software',
    label: 'Editing / encoder software traces',
    status: hasSoftware ? 'notice' : 'pass',
    weight: 10,
    detail: hasSoftware
      ? `Software string recorded (${image?.exif?.software || document?.producer}).`
      : 'No editing software trace recorded.',
  });

  // Compute weighted 0-100 score
  let earned = 0;
  let totalWeight = 0;
  const scoreBreakdown: IntegrityReport['scoreBreakdown'] = [];
  for (const c of checks) {
    if (c.status === 'na' || c.weight === 0) continue;
    totalWeight += c.weight;
    const pts =
      c.status === 'pass'
        ? c.weight
        : c.status === 'notice'
          ? Math.round(c.weight * 0.92)
          : c.status === 'warn'
            ? Math.round(c.weight * 0.6)
            : 0;
    earned += pts;
    scoreBreakdown.push({ category: c.label, score: pts, maxScore: c.weight });
  }
  let score = totalWeight > 0 ? Math.round((earned / totalWeight) * 100) : 100;

  // Hard score caps for structural validity failures and critical extension mismatch
  if (validity.status === 'unreadable') {
    score = 0;
  } else if (validity.status === 'damaged') {
    score = Math.min(score, 40);
  }
  if (extensionMismatch) {
    score = Math.min(score, 40);
  }

  let grade: IntegrityReport['grade'] =
    score >= 90
      ? 'High confidence'
      : score >= 75
        ? 'Generally consistent'
        : score >= 50
          ? 'Review suggested'
          : 'Multiple anomalies';

  // Never report "High confidence" for damaged, unreadable, or mismatched files
  if ((validity.status !== 'valid' || extensionMismatch) && grade === 'High confidence') {
    grade = 'Multiple anomalies';
  }

  const c2pa = detectC2paCredentials(sampleBuf, params.rawExifTool);
  const pdfSignatures = file.mimeType === 'application/pdf' ? detectPdfSignatures(sampleBuf) : null;

  return {
    score,
    grade,
    scoreBreakdown,
    checks,
    trailingFindings,
    c2pa,
    pdfSignatures,
    mpfDetected: Boolean(params.mpfDetected),
    ultraHdrDetected: Boolean(params.ultraHdrDetected),
    motionPhotoDetected: Boolean(params.motionPhotoDetected),
    methodologyNote:
      'Integrity scores summarize structural and metadata consistency. Flags may indicate editing, camera-specific trailers, or corruption — they never prove tampering or authenticity on their own.',
  };
}
