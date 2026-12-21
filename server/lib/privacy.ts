import type {
  AudioMetadata,
  DocumentMetadata,
  GpsMetadata,
  ImageMetadata,
  InspectionResult,
  MetadataSectionGroup,
  PrivacyFinding,
  PrivacySummary,
  VideoMetadata,
} from '../../src/types/metadata';

const SENSITIVE_TAG_PATTERNS = [
  /serial/i,
  /gps/i,
  /location/i,
  /latitude/i,
  /longitude/i,
  /altitude/i,
  /coordinates/i,
  /artist/i,
  /author/i,
  /creator/i,
  /owner/i,
  /copyright/i,
  /email/i,
  /contact/i,
  /by-line/i,
  /credit/i,
  /uniqueid/i,
  /cameraowner/i,
  /lastmodifiedby/i,
  /company/i,
  /software/i,
  /encoder/i,
  /producer/i,
  /makernote/i,
  /:(make|model|software|artist|copyright|hostcomputer|devicename|cameramodelname)$/i,
  /^(make|model|software|artist|copyright|hostcomputer|devicename|cameramodelname)$/i,
  /quicktime:(make|model|software|gps|location)/i,
  /lens/i,
  /lens(make|model|serial)/i,
  /bodyserial/i,
  /internalserial/i,
  /uniquecameramodel/i,
  /localizedcameramodel/i,
  /cameramodel/i,
  /camerabody/i,
  /cameraid/i,
  /^makernotes?:/i,
  /firmware/i,
  /shuttercount/i,
  /imagenumber/i,
  /imageuniqueid/i,
  /device(model|manufacturer|attributes|serial|id)/i,
  /profile(copyright|creator)/i,
  /template/i,
  /hostcomputer/i,
  /username/i,
  /usercomment/i,
  /personinimage/i,
];

export const REDACTED_LABEL = '[Redacted for privacy]';

export function isSensitiveTagKey(key: string): boolean {
  return SENSITIVE_TAG_PATTERNS.some((pattern) => pattern.test(key));
}

export function analyzePrivacyRisks(
  gps: GpsMetadata | null,
  image: ImageMetadata | null,
  video: VideoMetadata | null,
  audio?: AudioMetadata | null,
  doc?: DocumentMetadata | null
): PrivacySummary {
  const findings: PrivacyFinding[] = [];

  if (gps) {
    findings.push({
      id: 'gps-coordinates',
      category: 'gps',
      severity: 'high',
      title: 'Exact GPS location embedded',
      description:
        'Coordinates may reveal the exact home, workplace, or venue where this media was captured.',
      fields: [
        'gps.latitude',
        'gps.longitude',
        ...(gps.altitudeMeters !== null ? ['gps.altitudeMeters'] : []),
        ...(gps.formattedDms ? ['gps.formattedDms'] : []),
      ],
    });
  }

  const deviceFields: string[] = [];
  if (image?.exif?.make || video?.deviceMake) deviceFields.push('Device Make');
  if (image?.exif?.model || video?.deviceModel) deviceFields.push('Device Model');
  if (image?.exif?.lensModel) deviceFields.push('Lens Model');
  if (deviceFields.length > 0) {
    findings.push({
      id: 'device-fingerprint',
      category: 'device',
      severity: 'medium',
      title: 'Camera or device details present',
      description:
        'Hardware make, model, and lens identifiers may be used to fingerprint your recording device.',
      fields: deviceFields,
    });
  }

  const serialFields: string[] = [];
  if (image?.exif?.bodySerialNumber) serialFields.push('Body Serial Number');
  if (image?.exif?.lensSerialNumber) serialFields.push('Lens Serial Number');
  if (serialFields.length > 0) {
    findings.push({
      id: 'serial-number',
      category: 'serial',
      severity: 'high',
      title: 'Hardware serial number found',
      description:
        'Unique camera or lens serial numbers can link multiple files back to the same physical hardware.',
      fields: serialFields,
    });
  }

  const authorFields: string[] = [];
  if (image?.exif?.artist || audio?.artist || doc?.author) authorFields.push('Author / Artist');
  if (doc?.lastModifiedBy) authorFields.push('Last Modified By');
  if (doc?.company) authorFields.push('Company / Organization');
  if (image?.exif?.copyright || audio?.copyright) authorFields.push('Copyright');
  if (image?.iptc && Object.keys(image.iptc).some((k) => /by-line|credit|contact|author|copyright/i.test(k))) {
    authorFields.push('IPTC Author Fields');
  }
  if (authorFields.length > 0) {
    findings.push({
      id: 'author-identity',
      category: 'author',
      severity: 'medium',
      title: 'Creator or ownership metadata found',
      description: 'Embedded creator, organization, copyright, or contact details may expose personal identity.',
      fields: authorFields,
    });
  }

  if (doc && (doc.hasTrackedChanges || doc.hasComments || doc.hasJavaScript || doc.hasMacros)) {
    const docFields: string[] = [];
    if (doc.hasTrackedChanges) docFields.push('Tracked Changes');
    if (doc.hasComments) docFields.push('Comments');
    if (doc.hasJavaScript) docFields.push('PDF JavaScript');
    if (doc.hasMacros) docFields.push('VBA Macros');
    findings.push({
      id: 'document-flags',
      category: 'document',
      severity: doc.hasJavaScript || doc.hasMacros ? 'high' : 'medium',
      title: 'Document revision or active content flags',
      description: 'Internal revision history, reviewer comments, or script objects were detected.',
      fields: docFields,
    });
  }

  const softwareFields: string[] = [];
  if (image?.exif?.software) softwareFields.push('EXIF Software');
  if (video?.encoder) softwareFields.push('Video Encoder');
  if (audio?.encoder) softwareFields.push('Audio Encoder');
  if (doc?.producer || doc?.creator) softwareFields.push('Document Producer');
  if (softwareFields.length > 0) {
    findings.push({
      id: 'software-info',
      category: 'software',
      severity: 'low',
      title: 'Editing or encoding software recorded',
      description: 'Software names and version numbers reveal which app or OS created this file.',
      fields: softwareFields,
    });
  }

  let riskLevel: PrivacySummary['riskLevel'] = 'none';
  if (findings.some((f) => f.severity === 'high')) riskLevel = 'high';
  else if (findings.some((f) => f.severity === 'medium')) riskLevel = 'medium';
  else if (findings.some((f) => f.severity === 'low')) riskLevel = 'low';

  return {
    hasSensitiveData: findings.length > 0,
    riskLevel,
    findings,
  };
}

function redactFlatRecord(
  record: Record<string, string> | null | undefined,
  redactAll: boolean
): Record<string, string> | null {
  if (!record) return null;
  if (redactAll) return null;
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(record)) {
    out[k] = isSensitiveTagKey(k) ? REDACTED_LABEL : v;
  }
  return Object.keys(out).length > 0 ? out : null;
}

function redactRawExifMap(
  record: Record<string, string | number | boolean | null> | null | undefined
): Record<string, string | number | boolean | null> | null {
  if (!record) return null;
  const out: Record<string, string | number | boolean | null> = {};
  for (const [k, v] of Object.entries(record)) {
    if (isSensitiveTagKey(k)) {
      out[k] = REDACTED_LABEL;
    } else {
      out[k] = v;
    }
  }
  return out;
}

export function redactSectionsForPrivacy(
  sections: MetadataSectionGroup[],
  hideSensitive: boolean
): MetadataSectionGroup[] {
  if (!hideSensitive) return sections;

  return sections.map((section) => {
    const isEntirelySensitiveSection =
      section.id === 'gps' || section.id === 'software' || section.id === 'exif';
    return {
      ...section,
      entries: section.entries.map((entry) => {
        const shouldRedact =
          isEntirelySensitiveSection ||
          Boolean(entry.sensitive) ||
          isSensitiveTagKey(entry.key) ||
          (entry.tag ? isSensitiveTagKey(`${entry.group ?? ''}:${entry.tag}`) : false);
        if (!shouldRedact) return entry;
        return {
          ...entry,
          value: REDACTED_LABEL,
          rawValue: entry.rawValue !== undefined ? REDACTED_LABEL : undefined,
          interpretedValue: entry.interpretedValue !== undefined ? REDACTED_LABEL : undefined,
          conflict: undefined,
        };
      }),
    };
  });
}

/**
 * Single authoritative server-side & export redaction function.
 * Scrubs GPS, device, serial, creator, software, raw ExifTool maps, exif.raw, IPTC, XMP XML,
 * video/audio tags, and document properties so no sensitive value leaks anywhere in redacted exports.
 */
export function redactReportFully(
  report: InspectionResult,
  hideSensitive: boolean
): InspectionResult {
  if (!hideSensitive) return report;

  const redactedSections = redactSectionsForPrivacy(report.sections, true);

  return {
    ...report,
    gps: null,
    sections: redactedSections,
    rawExifTool: redactRawExifMap(report.rawExifTool),
    rawExifToolInterpreted: redactRawExifMap(report.rawExifToolInterpreted),
    conflicts: report.conflicts.map((conflict) => {
      const sensitiveConflict =
        isSensitiveTagKey(conflict.field) ||
        isSensitiveTagKey(conflict.label) ||
        conflict.values.some((v) => isSensitiveTagKey(v.source) || isSensitiveTagKey(v.value));
      if (!sensitiveConflict) return conflict;
      return {
        ...conflict,
        note: 'Details redacted in this privacy-filtered export.',
        values: conflict.values.map((v) => ({ ...v, value: REDACTED_LABEL })),
      };
    }),
    timeline: report.timeline.filter((ev) => ev.kind !== 'gps'),
    insights: report.insights.map((ins) =>
      ins.category === 'gps' ||
      ins.category === 'device' ||
      ins.category === 'software' ||
      ins.category === 'document'
        ? {
            ...ins,
            title: `${ins.category.toUpperCase()} notice (redacted)`,
            explanation: 'Details redacted in this privacy-filtered export.',
            evidenceFields: ins.evidenceFields.map(() => REDACTED_LABEL),
          }
        : ins
    ),
    image: report.image
      ? {
          ...report.image,
          exif: report.image.exif
            ? {
                ...report.image.exif,
                make: report.image.exif.make ? REDACTED_LABEL : null,
                model: report.image.exif.model ? REDACTED_LABEL : null,
                lensMake: report.image.exif.lensMake ? REDACTED_LABEL : null,
                lensModel: report.image.exif.lensModel ? REDACTED_LABEL : null,
                software: report.image.exif.software ? REDACTED_LABEL : null,
                artist: report.image.exif.artist ? REDACTED_LABEL : null,
                copyright: report.image.exif.copyright ? REDACTED_LABEL : null,
                bodySerialNumber: report.image.exif.bodySerialNumber ? REDACTED_LABEL : null,
                lensSerialNumber: report.image.exif.lensSerialNumber ? REDACTED_LABEL : null,
                raw: redactFlatRecord(report.image.exif.raw, false) ?? undefined,
              }
            : null,
          iptc: redactFlatRecord(report.image.iptc, true),
          xmp: redactFlatRecord(report.image.xmp, true),
        }
      : null,
    video: report.video
      ? {
          ...report.video,
          deviceMake: report.video.deviceMake ? REDACTED_LABEL : null,
          deviceModel: report.video.deviceModel ? REDACTED_LABEL : null,
          encoder: report.video.encoder ? REDACTED_LABEL : null,
          locationRaw: report.video.locationRaw ? REDACTED_LABEL : null,
          tags: redactFlatRecord(report.video.tags, false),
        }
      : null,
    audio: report.audio
      ? {
          ...report.audio,
          artist: report.audio.artist ? REDACTED_LABEL : null,
          albumArtist: report.audio.albumArtist ? REDACTED_LABEL : null,
          composer: report.audio.composer ? REDACTED_LABEL : null,
          encoder: report.audio.encoder ? REDACTED_LABEL : null,
          copyright: report.audio.copyright ? REDACTED_LABEL : null,
          tags: redactFlatRecord(report.audio.tags, false),
        }
      : null,
    document: report.document
      ? {
          ...report.document,
          author: report.document.author ? REDACTED_LABEL : null,
          lastModifiedBy: report.document.lastModifiedBy ? REDACTED_LABEL : null,
          company: report.document.company ? REDACTED_LABEL : null,
          creator: report.document.creator ? REDACTED_LABEL : null,
          producer: report.document.producer ? REDACTED_LABEL : null,
          template: report.document.template ? REDACTED_LABEL : null,
          properties: redactFlatRecord(report.document.properties, false),
        }
      : null,
    assets: {
      ...report.assets,
      // Remove raw XMP packet completely in redacted exports to guarantee no embedded GPS/author XML leaks
      xmpPacketXml: report.assets.xmpPacketXml ? '[XMP packet omitted for privacy]' : null,
      embeddedThumbDataUrl: null,
      makerNotePresent: false,
    },
    structure: {
      ...report.structure,
      // Clear raw previews & printable strings in redacted mode in case headers contain GPS/author/email/secret strings
      hexPreview: REDACTED_LABEL,
      asciiPreview: REDACTED_LABEL,
      printableStrings: [],
    },
    forensics: report.forensics
      ? {
          ...report.forensics,
          stringsSummary: {
            ...report.forensics.stringsSummary,
            sample: [],
          },
          missingMetadataChecklist: report.forensics.missingMetadataChecklist.map((item) =>
            item.sensitive ? { ...item, valuePreview: item.present ? REDACTED_LABEL : null } : item
          ),
          png: report.forensics.png
            ? {
                ...report.forensics.png,
                stringsSummary: { ...report.forensics.png.stringsSummary, sample: [] },
                ancillaryChunks: report.forensics.png.ancillaryChunks.map((c) =>
                  c.type === 'tEXt' || c.type === 'zTXt' || c.type === 'iTXt' || c.type === 'eXIf'
                    ? { ...c, summary: REDACTED_LABEL }
                    : c
                ),
                chunks: report.forensics.png.chunks.map((c) =>
                  c.type === 'tEXt' || c.type === 'zTXt' || c.type === 'iTXt' || c.type === 'eXIf'
                    ? { ...c, detail: REDACTED_LABEL }
                    : c
                ),
              }
            : undefined,
          pdf: report.forensics.pdf
            ? {
                ...report.forensics.pdf,
                producer: report.forensics.pdf.producer ? REDACTED_LABEL : null,
                creator: report.forensics.pdf.creator ? REDACTED_LABEL : null,
              }
            : undefined,
          office: report.forensics.office
            ? {
                ...report.forensics.office,
                author: report.forensics.office.author ? REDACTED_LABEL : null,
                lastModifiedBy: report.forensics.office.lastModifiedBy ? REDACTED_LABEL : null,
                company: report.forensics.office.company ? REDACTED_LABEL : null,
                template: report.forensics.office.template ? REDACTED_LABEL : null,
                externalLinks: report.forensics.office.externalLinks.length > 0 ? [REDACTED_LABEL] : [],
              }
            : undefined,
          media: report.forensics.media
            ? {
                ...report.forensics.media,
                encoderTraces: report.forensics.media.encoderTraces.length > 0 ? [REDACTED_LABEL] : [],
              }
            : undefined,
        }
      : report.forensics,
    codeReport: report.codeReport
      ? {
          ...report.codeReport,
          authorsDetected: report.codeReport.authorsDetected.length > 0 ? [REDACTED_LABEL] : [],
          emailsDetected: report.codeReport.emailsDetected.length > 0 ? [REDACTED_LABEL] : [],
          copyrightHeaders: report.codeReport.copyrightHeaders.length > 0 ? [REDACTED_LABEL] : [],
          urlsDetected: report.codeReport.urlsDetected.length > 0 ? [REDACTED_LABEL] : [],
          ipsDetected: report.codeReport.ipsDetected.length > 0 ? [REDACTED_LABEL] : [],
          domainsDetected: report.codeReport.domainsDetected.length > 0 ? [REDACTED_LABEL] : [],
          suspiciousCalls: report.codeReport.suspiciousCalls.map((c) => ({
            ...c,
            snippet: REDACTED_LABEL,
          })),
          secretFindings: report.codeReport.secretFindings.map((s) => ({
            ...s,
            maskedPreview: REDACTED_LABEL,
          })),
          highEntropyStrings: report.codeReport.highEntropyStrings.map((s) => ({
            ...s,
            maskedPreview: REDACTED_LABEL,
          })),
        }
      : report.codeReport,
    archiveReport: report.archiveReport
      ? {
          ...report.archiveReport,
          entries: report.archiveReport.entries.map((e) => ({
            ...e,
            comment: e.comment ? REDACTED_LABEL : null,
          })),
        }
      : report.archiveReport,
    extendedFormat: report.extendedFormat && report.extendedFormat.kind === 'email'
      ? {
          ...report.extendedFormat,
          fields: report.extendedFormat.fields.map((f) => ({ ...f, value: REDACTED_LABEL })),
          receivedChain: report.extendedFormat.receivedChain?.length ? [REDACTED_LABEL] : [],
        }
      : report.extendedFormat,
    aiDetection: report.aiDetection
      ? {
          ...report.aiDetection,
          detectedTool: report.aiDetection.detectedTool ? REDACTED_LABEL : null,
          detectedFamily: report.aiDetection.detectedFamily ? REDACTED_LABEL : null,
          verdictLabel: report.aiDetection.detectedTool
            ? report.aiDetection.verdictLabel.replace(report.aiDetection.detectedTool, 'Detected Tool')
            : report.aiDetection.verdictLabel,
          metadataVerdictLabel:
            report.aiDetection.metadataVerdictLabel && report.aiDetection.detectedTool
              ? report.aiDetection.metadataVerdictLabel.replace(report.aiDetection.detectedTool, 'Detected Tool')
              : report.aiDetection.metadataVerdictLabel,
          signals: report.aiDetection.signals.map((s) =>
            s.sensitive ? { ...s, label: `${s.category.toUpperCase()} signal`, detail: REDACTED_LABEL } : s
          ),
          layers: report.aiDetection.layers
            ? {
                ...report.aiDetection.layers,
                finalVerdictLabel: report.aiDetection.detectedTool
                  ? report.aiDetection.layers.finalVerdictLabel.replace(report.aiDetection.detectedTool, 'Detected Tool')
                  : report.aiDetection.layers.finalVerdictLabel,
                evidence: report.aiDetection.layers.evidence.map(() => REDACTED_LABEL),
                conflictDetails: report.aiDetection.layers.conflictDetails.map(() => REDACTED_LABEL),
                provenance: {
                  ...report.aiDetection.layers.provenance,
                  evidence: report.aiDetection.layers.provenance.evidence.map(() => REDACTED_LABEL),
                },
                cryptoProvenance: {
                  ...report.aiDetection.layers.cryptoProvenance,
                  claimGenerator: report.aiDetection.layers.cryptoProvenance.claimGenerator ? REDACTED_LABEL : null,
                  issuer: report.aiDetection.layers.cryptoProvenance.issuer ? REDACTED_LABEL : null,
                  note:
                    report.aiDetection.layers.cryptoProvenance.claimGenerator ||
                    report.aiDetection.layers.cryptoProvenance.issuer
                      ? REDACTED_LABEL
                      : report.aiDetection.layers.cryptoProvenance.note,
                },
                contentAnalysis: {
                  ...report.aiDetection.layers.contentAnalysis,
                  watermark: {
                    ...report.aiDetection.layers.contentAnalysis.watermark,
                    payload: report.aiDetection.layers.contentAnalysis.watermark.payload ? REDACTED_LABEL : null,
                  },
                },
                evidenceFusion: report.aiDetection.layers.evidenceFusion
                  ? {
                      ...report.aiDetection.layers.evidenceFusion,
                      disagreements: report.aiDetection.layers.evidenceFusion.disagreements.map(() => REDACTED_LABEL),
                      domains: report.aiDetection.layers.evidenceFusion.domains.map((d) => ({
                        ...d,
                        detail:
                          d.domain === 'metadata' || d.domain === 'crypto_provenance' || d.domain === 'watermark'
                            ? REDACTED_LABEL
                            : d.detail,
                      })),
                    }
                  : undefined,
              }
            : undefined,
        }
      : report.aiDetection,
    videoForensics: report.videoForensics
      ? {
          ...report.videoForensics,
          encoderSummary: {
            ...report.videoForensics.encoderSummary,
            encoder: report.videoForensics.encoderSummary.encoder ? REDACTED_LABEL : null,
          },
        }
      : report.videoForensics,
    documentForensics: report.documentForensics
      ? {
          ...report.documentForensics,
          structure: {
            ...report.documentForensics.structure,
            commentAuthors: report.documentForensics.structure.commentAuthors.length > 0 ? [REDACTED_LABEL] : [],
            externalLinksSample:
              report.documentForensics.structure.externalLinksSample.length > 0 ? [REDACTED_LABEL] : [],
          },
          embeddedImages: report.documentForensics.embeddedImages.map((img, i) => ({
            ...img,
            entryName: `embedded-image-${i + 1}`,
            c2paClaimGenerator: img.c2paClaimGenerator ? REDACTED_LABEL : null,
          })),
        }
      : report.documentForensics,
    codeProvenance: report.codeProvenance
      ? {
          ...report.codeProvenance,
          findings: report.codeProvenance.findings.map((f) => ({
            ...f,
            evidence: REDACTED_LABEL,
          })),
        }
      : report.codeProvenance,
  };
}

// Keep alias for existing callers
export const redactInspectionForExport = redactReportFully;
