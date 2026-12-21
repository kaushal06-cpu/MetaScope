import type { InspectionResult, MetadataSectionGroup } from '../types/metadata';

const REDACTED = '[Redacted for privacy]';

const SENSITIVE_KEY_PATTERNS = [
  /serial/i, /gps/i, /location/i, /latitude/i, /longitude/i, /altitude/i,
  /coordinates/i, /artist/i, /author/i, /creator/i, /owner/i, /copyright/i,
  /email/i, /contact/i, /by-line/i, /credit/i, /uniqueid/i, /cameraowner/i,
  /lastmodifiedby/i, /company/i, /software/i, /encoder/i, /producer/i,
  /makernote/i,
  /:(make|model|software|artist|copyright|hostcomputer|devicename|cameramodelname)$/i,
  /^(make|model|software|artist|copyright|hostcomputer|devicename|cameramodelname)$/i,
  /quicktime:(make|model|software|gps|location)/i,
  /lens(make|model|serial)/i,
  /bodyserial/i,
  /template/i,
  /hostcomputer/i,
  /username/i,
  /usercomment/i,
  /personinimage/i,
];

export function isSensitiveKey(key: string): boolean {
  return SENSITIVE_KEY_PATTERNS.some((p) => p.test(key));
}

export function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString(undefined, {
    year: 'numeric',
    month: 'short',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

export function buildExportFilename(
  originalName: string,
  ext: 'json' | 'pdf' | 'csv' | 'html',
  redacted: boolean
): string {
  const withoutExt = originalName.replace(/\.[^/.]+$/, '');
  const slug = withoutExt
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
  const safeBase = slug || 'media';
  return `metascope-${safeBase}${redacted ? '-redacted' : ''}.${ext}`;
}

function scrubRawRecord(
  record: Record<string, string | number | boolean | null> | null | undefined
): Record<string, string | number | boolean | null> | null {
  if (!record) return null;
  const out: Record<string, string | number | boolean | null> = {};
  for (const [k, v] of Object.entries(record)) {
    out[k] = isSensitiveKey(k) ? REDACTED : v;
  }
  return out;
}

function scrubStringMap(
  record: Record<string, string> | null | undefined,
  omitAll: boolean
): Record<string, string> | null {
  if (!record || omitAll) return null;
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(record)) {
    out[k] = isSensitiveKey(k) ? REDACTED : v;
  }
  return Object.keys(out).length > 0 ? out : null;
}

export function redactSectionsClient(
  sections: MetadataSectionGroup[],
  hideSensitive: boolean
): MetadataSectionGroup[] {
  if (!hideSensitive) return sections;
  return sections.map((section) => {
    const redactSection = section.id === 'gps' || section.id === 'software';
    return {
      ...section,
      entries: section.entries.map((entry) => {
        const sensitive =
          redactSection ||
          Boolean(entry.sensitive) ||
          isSensitiveKey(entry.key) ||
          (entry.tag ? isSensitiveKey(`${entry.group ?? ''}:${entry.tag}`) : false);
        if (!sensitive) return entry;
        return {
          ...entry,
          value: REDACTED,
          rawValue: entry.rawValue !== undefined ? REDACTED : undefined,
          interpretedValue: entry.interpretedValue !== undefined ? REDACTED : undefined,
          conflict: undefined,
        };
      }),
    };
  });
}

export function buildJsonExportPayload(report: InspectionResult, hideSensitive: boolean): string {
  const base = {
    ...report,
    thumbnailDataUrl: report.thumbnailDataUrl ? '[omitted-from-json-export]' : null,
    assets: {
      ...report.assets,
      thumbnailDataUrl: null,
      embeddedThumbDataUrl: null,
      previewDataUrl: null,
      coverArtDataUrl: null,
      xmpPacketXml: hideSensitive
        ? report.assets.xmpPacketXml
          ? '[XMP packet omitted for privacy]'
          : null
        : report.assets.xmpPacketXml,
    },
  };

  if (!hideSensitive) {
    return JSON.stringify(base, null, 2);
  }

  return JSON.stringify(
    {
      ...base,
      gps: null,
      sections: redactSectionsClient(report.sections, true),
      rawExifTool: scrubRawRecord(report.rawExifTool),
      rawExifToolInterpreted: scrubRawRecord(report.rawExifToolInterpreted),
      timeline: report.timeline.filter((ev) => ev.kind !== 'gps'),
      insights: report.insights.map((ins) =>
        ins.category === 'gps' ||
        ins.category === 'device' ||
        ins.category === 'software' ||
        ins.category === 'document'
          ? { ...ins, explanation: 'Details redacted in this privacy-filtered export.' }
          : ins
      ),
      image: report.image
        ? {
            ...report.image,
            exif: report.image.exif
              ? {
                  ...report.image.exif,
                  make: report.image.exif.make ? REDACTED : null,
                  model: report.image.exif.model ? REDACTED : null,
                  lensMake: report.image.exif.lensMake ? REDACTED : null,
                  lensModel: report.image.exif.lensModel ? REDACTED : null,
                  software: report.image.exif.software ? REDACTED : null,
                  artist: report.image.exif.artist ? REDACTED : null,
                  copyright: report.image.exif.copyright ? REDACTED : null,
                  bodySerialNumber: report.image.exif.bodySerialNumber ? REDACTED : null,
                  lensSerialNumber: report.image.exif.lensSerialNumber ? REDACTED : null,
                  raw: scrubStringMap(report.image.exif.raw, false) ?? undefined,
                }
              : null,
            iptc: scrubStringMap(report.image.iptc, true),
            xmp: scrubStringMap(report.image.xmp, true),
          }
        : null,
      video: report.video
        ? {
            ...report.video,
            deviceMake: report.video.deviceMake ? REDACTED : null,
            deviceModel: report.video.deviceModel ? REDACTED : null,
            encoder: report.video.encoder ? REDACTED : null,
            locationRaw: report.video.locationRaw ? REDACTED : null,
            tags: scrubStringMap(report.video.tags, false),
          }
        : null,
      audio: report.audio
        ? {
            ...report.audio,
            artist: report.audio.artist ? REDACTED : null,
            albumArtist: report.audio.albumArtist ? REDACTED : null,
            composer: report.audio.composer ? REDACTED : null,
            encoder: report.audio.encoder ? REDACTED : null,
            copyright: report.audio.copyright ? REDACTED : null,
            tags: scrubStringMap(report.audio.tags, false),
          }
        : null,
      document: report.document
        ? {
            ...report.document,
            author: report.document.author ? REDACTED : null,
            lastModifiedBy: report.document.lastModifiedBy ? REDACTED : null,
            company: report.document.company ? REDACTED : null,
            creator: report.document.creator ? REDACTED : null,
            producer: report.document.producer ? REDACTED : null,
            template: report.document.template ? REDACTED : null,
            properties: scrubStringMap(report.document.properties, false),
          }
        : null,
      structure: {
        ...report.structure,
        hexPreview: REDACTED,
        asciiPreview: REDACTED,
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
              item.sensitive ? { ...item, valuePreview: item.present ? REDACTED : null } : item
            ),
            png: report.forensics.png
              ? {
                  ...report.forensics.png,
                  stringsSummary: { ...report.forensics.png.stringsSummary, sample: [] },
                  ancillaryChunks: report.forensics.png.ancillaryChunks.map((c) =>
                    c.type === 'tEXt' || c.type === 'zTXt' || c.type === 'iTXt' || c.type === 'eXIf'
                      ? { ...c, summary: REDACTED }
                      : c
                  ),
                  chunks: report.forensics.png.chunks.map((c) =>
                    c.type === 'tEXt' || c.type === 'zTXt' || c.type === 'iTXt' || c.type === 'eXIf'
                      ? { ...c, detail: REDACTED }
                      : c
                  ),
                }
              : undefined,
            pdf: report.forensics.pdf
              ? {
                  ...report.forensics.pdf,
                  producer: report.forensics.pdf.producer ? REDACTED : null,
                  creator: report.forensics.pdf.creator ? REDACTED : null,
                }
              : undefined,
            office: report.forensics.office
              ? {
                  ...report.forensics.office,
                  author: report.forensics.office.author ? REDACTED : null,
                  lastModifiedBy: report.forensics.office.lastModifiedBy ? REDACTED : null,
                  company: report.forensics.office.company ? REDACTED : null,
                  template: report.forensics.office.template ? REDACTED : null,
                  externalLinks: report.forensics.office.externalLinks.length > 0 ? [REDACTED] : [],
                }
              : undefined,
          media: report.forensics.media
            ? {
                ...report.forensics.media,
                encoderTraces: report.forensics.media.encoderTraces.length > 0 ? [REDACTED] : [],
              }
            : undefined,
        }
      : report.forensics,
    codeReport: report.codeReport
      ? {
          ...report.codeReport,
          authorsDetected: report.codeReport.authorsDetected.length > 0 ? [REDACTED] : [],
          emailsDetected: report.codeReport.emailsDetected.length > 0 ? [REDACTED] : [],
          copyrightHeaders: report.codeReport.copyrightHeaders.length > 0 ? [REDACTED] : [],
          urlsDetected: report.codeReport.urlsDetected.length > 0 ? [REDACTED] : [],
          ipsDetected: report.codeReport.ipsDetected.length > 0 ? [REDACTED] : [],
          domainsDetected: report.codeReport.domainsDetected.length > 0 ? [REDACTED] : [],
          suspiciousCalls: report.codeReport.suspiciousCalls.map((c) => ({
            ...c,
            snippet: REDACTED,
          })),
          secretFindings: report.codeReport.secretFindings.map((s) => ({
            ...s,
            maskedPreview: REDACTED,
          })),
          highEntropyStrings: report.codeReport.highEntropyStrings.map((s) => ({
            ...s,
            maskedPreview: REDACTED,
          })),
        }
      : report.codeReport,
    archiveReport: report.archiveReport
      ? {
          ...report.archiveReport,
          entries: report.archiveReport.entries.map((e) => ({
            ...e,
            comment: e.comment ? REDACTED : null,
          })),
        }
      : report.archiveReport,
    extendedFormat:
      report.extendedFormat && report.extendedFormat.kind === 'email'
        ? {
            ...report.extendedFormat,
            fields: report.extendedFormat.fields.map((f) => ({ ...f, value: REDACTED })),
            receivedChain: report.extendedFormat.receivedChain?.length ? [REDACTED] : [],
          }
        : report.extendedFormat,
    aiDetection: report.aiDetection
      ? {
          ...report.aiDetection,
          detectedTool: report.aiDetection.detectedTool ? REDACTED : null,
          detectedFamily: report.aiDetection.detectedFamily ? REDACTED : null,
          verdictLabel: report.aiDetection.detectedTool
            ? report.aiDetection.verdictLabel.replace(report.aiDetection.detectedTool, 'Detected Tool')
            : report.aiDetection.verdictLabel,
          metadataVerdictLabel:
            report.aiDetection.metadataVerdictLabel && report.aiDetection.detectedTool
              ? report.aiDetection.metadataVerdictLabel.replace(report.aiDetection.detectedTool, 'Detected Tool')
              : report.aiDetection.metadataVerdictLabel,
          signals: report.aiDetection.signals.map((s) =>
            s.sensitive ? { ...s, label: `${s.category.toUpperCase()} signal`, detail: REDACTED } : s
          ),
          layers: report.aiDetection.layers
            ? {
                ...report.aiDetection.layers,
                finalVerdictLabel: report.aiDetection.detectedTool
                  ? report.aiDetection.layers.finalVerdictLabel.replace(report.aiDetection.detectedTool, 'Detected Tool')
                  : report.aiDetection.layers.finalVerdictLabel,
                evidence: report.aiDetection.layers.evidence.map(() => REDACTED),
                conflictDetails: report.aiDetection.layers.conflictDetails.map(() => REDACTED),
                provenance: {
                  ...report.aiDetection.layers.provenance,
                  evidence: report.aiDetection.layers.provenance.evidence.map(() => REDACTED),
                },
                cryptoProvenance: {
                  ...report.aiDetection.layers.cryptoProvenance,
                  claimGenerator: report.aiDetection.layers.cryptoProvenance.claimGenerator ? REDACTED : null,
                  issuer: report.aiDetection.layers.cryptoProvenance.issuer ? REDACTED : null,
                  note:
                    report.aiDetection.layers.cryptoProvenance.claimGenerator ||
                    report.aiDetection.layers.cryptoProvenance.issuer
                      ? REDACTED
                      : report.aiDetection.layers.cryptoProvenance.note,
                },
                contentAnalysis: {
                  ...report.aiDetection.layers.contentAnalysis,
                  watermark: {
                    ...report.aiDetection.layers.contentAnalysis.watermark,
                    payload: report.aiDetection.layers.contentAnalysis.watermark.payload ? REDACTED : null,
                  },
                },
                evidenceFusion: report.aiDetection.layers.evidenceFusion
                  ? {
                      ...report.aiDetection.layers.evidenceFusion,
                      disagreements: report.aiDetection.layers.evidenceFusion.disagreements.map(() => REDACTED),
                      domains: report.aiDetection.layers.evidenceFusion.domains.map((d) => ({
                        ...d,
                        detail:
                          d.domain === 'metadata' || d.domain === 'crypto_provenance' || d.domain === 'watermark'
                            ? REDACTED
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
            encoder: report.videoForensics.encoderSummary.encoder ? REDACTED : null,
          },
        }
      : report.videoForensics,
    documentForensics: report.documentForensics
      ? {
          ...report.documentForensics,
          structure: {
            ...report.documentForensics.structure,
            commentAuthors: report.documentForensics.structure.commentAuthors.length > 0 ? [REDACTED] : [],
            externalLinksSample:
              report.documentForensics.structure.externalLinksSample.length > 0 ? [REDACTED] : [],
          },
          embeddedImages: report.documentForensics.embeddedImages.map((img, i) => ({
            ...img,
            entryName: `embedded-image-${i + 1}`,
            c2paClaimGenerator: img.c2paClaimGenerator ? REDACTED : null,
          })),
        }
      : report.documentForensics,
    codeProvenance: report.codeProvenance
      ? {
          ...report.codeProvenance,
          findings: report.codeProvenance.findings.map((f) => ({
            ...f,
            evidence: REDACTED,
          })),
        }
      : report.codeProvenance,
  },
  null,
  2
);
}

function escapeCsvCell(value: string): string {
  // Neutralize formula injection in spreadsheet tools
  const safe = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  return `"${safe.replace(/"/g, '""')}"`;
}

export function buildCsvExportPayload(
  report: InspectionResult,
  hideSensitive: boolean,
  valueMode: 'interpreted' | 'raw'
): string {
  const sections = redactSectionsClient(report.sections, hideSensitive);
  const rows = [
    ['Section', 'Group', 'Tag', 'Label', 'Value', 'Origin', 'Source', 'Sensitive'].join(','),
  ];

  for (const section of sections) {
    for (const entry of section.entries) {
      const val = valueMode === 'raw' ? entry.rawValue ?? entry.value : entry.value;
      rows.push(
        [
          escapeCsvCell(section.title),
          escapeCsvCell(entry.group ?? ''),
          escapeCsvCell(entry.tag ?? entry.key),
          escapeCsvCell(entry.label),
          escapeCsvCell(val),
          escapeCsvCell(entry.origin ?? 'stored'),
          escapeCsvCell(entry.source ?? ''),
          escapeCsvCell(entry.sensitive ? 'yes' : 'no'),
        ].join(',')
      );
    }
  }

  if (report.aiDetection) {
    const ai = report.aiDetection;
    const layers = ai.layers;
    const verdictLabel =
      hideSensitive && ai.detectedTool
        ? ai.verdictLabel.replace(ai.detectedTool, 'Detected Tool')
        : ai.verdictLabel;
    if (layers) {
      const ca = layers.contentAnalysis;
      rows.push(
        [
          escapeCsvCell('AI Detection (3-Layer)'),
          escapeCsvCell('Final Verdict'),
          escapeCsvCell('finalVerdict'),
          escapeCsvCell('Final Verdict'),
          escapeCsvCell(`${layers.finalVerdictLabel} (${layers.confidence} confidence)`),
          escapeCsvCell('derived'),
          escapeCsvCell('3-Layer Verdict Engine'),
          escapeCsvCell('no'),
        ].join(','),
        [
          escapeCsvCell('AI Detection (3-Layer)'),
          escapeCsvCell('Layer A'),
          escapeCsvCell('layerA_provenance'),
          escapeCsvCell('Provenance (metadata)'),
          escapeCsvCell(layers.provenance.label),
          escapeCsvCell('derived'),
          escapeCsvCell('Metadata Provenance'),
          escapeCsvCell('no'),
        ].join(','),
        [
          escapeCsvCell('AI Detection (3-Layer)'),
          escapeCsvCell('Layer B'),
          escapeCsvCell('layerB_c2pa'),
          escapeCsvCell('Cryptographic C2PA'),
          escapeCsvCell(
            `${layers.cryptoProvenance.label}${layers.cryptoProvenance.trustListDate ? ` (trust list ${layers.cryptoProvenance.trustListDate})` : ''}`
          ),
          escapeCsvCell('cryptographic'),
          escapeCsvCell('@contentauth/c2pa-node'),
          escapeCsvCell('no'),
        ].join(','),
        [
          escapeCsvCell('AI Detection (3-Layer)'),
          escapeCsvCell('Layer C'),
          escapeCsvCell('layerC_content'),
          escapeCsvCell('Content Analysis (classifier)'),
          escapeCsvCell(
            `${ca.label}${ca.modelName ? ` [${ca.modelName} v${ca.modelVersion ?? 'unknown'} SHA-256:${ca.modelSha256?.slice(0, 12) ?? 'n/a'}]` : ''}`
          ),
          escapeCsvCell('statistical'),
          escapeCsvCell(ca.modelName ?? 'none'),
          escapeCsvCell('no'),
        ].join(','),
        [
          escapeCsvCell('AI Detection (3-Layer)'),
          escapeCsvCell('Conflict'),
          escapeCsvCell('hasConflict'),
          escapeCsvCell('Conflicting signals'),
          escapeCsvCell(layers.hasConflict ? (hideSensitive ? REDACTED : layers.conflictDetails.join(' | ')) : 'No'),
          escapeCsvCell('derived'),
          escapeCsvCell('3-Layer Verdict Engine'),
          escapeCsvCell(layers.hasConflict && hideSensitive ? 'yes' : 'no'),
        ].join(','),
        [
          escapeCsvCell('AI Detection (3-Layer)'),
          escapeCsvCell('Limits'),
          escapeCsvCell('limitsNote'),
          escapeCsvCell('Limits Note'),
          escapeCsvCell(layers.limitsNote),
          escapeCsvCell('derived'),
          escapeCsvCell('3-Layer Verdict Engine'),
          escapeCsvCell('no'),
        ].join(',')
      );
      if (layers.evidenceFusion) {
        const ef = layers.evidenceFusion;
        rows.push(
          [
            escapeCsvCell('Evidence Fusion (7-Domain)'),
            escapeCsvCell('Summary'),
            escapeCsvCell('evidenceStrength'),
            escapeCsvCell('Evidence Strength'),
            escapeCsvCell(ef.evidenceStrength),
            escapeCsvCell('derived'),
            escapeCsvCell('7-State Fusion Engine'),
            escapeCsvCell('no'),
          ].join(','),
          [
            escapeCsvCell('Evidence Fusion (7-Domain)'),
            escapeCsvCell('Summary'),
            escapeCsvCell('provenanceStatus'),
            escapeCsvCell('Provenance Status'),
            escapeCsvCell(ef.provenanceStatus),
            escapeCsvCell('derived'),
            escapeCsvCell('7-State Fusion Engine'),
            escapeCsvCell('no'),
          ].join(',')
        );
        for (const d of ef.domains) {
          const redactDomain =
            hideSensitive && (d.domain === 'metadata' || d.domain === 'crypto_provenance' || d.domain === 'watermark');
          rows.push(
            [
              escapeCsvCell('Evidence Fusion (7-Domain)'),
              escapeCsvCell(d.label),
              escapeCsvCell(`domain_${d.domain}`),
              escapeCsvCell(`${d.status} / ${d.strength}`),
              escapeCsvCell(redactDomain ? REDACTED : d.detail),
              escapeCsvCell('derived'),
              escapeCsvCell('7-State Fusion Engine'),
              escapeCsvCell(redactDomain ? 'yes' : 'no'),
            ].join(',')
          );
        }
      }
    }
    rows.push(
      [
        escapeCsvCell('Provenance Screening'),
        escapeCsvCell('Provenance Screening'),
        escapeCsvCell('verdict'),
        escapeCsvCell('Final Authoritative Verdict'),
        escapeCsvCell(`${ai.verdict} (${verdictLabel})`),
        escapeCsvCell('derived'),
        escapeCsvCell('3-Layer Verdict Engine'),
        escapeCsvCell('no'),
      ].join(','),
      ...(ai.metadataVerdict
        ? [
            [
              escapeCsvCell('Provenance Screening'),
              escapeCsvCell('Layer A Sub-Result'),
              escapeCsvCell('metadataVerdict'),
              escapeCsvCell('Metadata Layer Sub-Result (Layer A)'),
              escapeCsvCell(
                `${ai.metadataVerdict} (${
                  hideSensitive && ai.detectedTool && ai.metadataVerdictLabel
                    ? ai.metadataVerdictLabel.replace(ai.detectedTool, 'Detected Tool')
                    : (ai.metadataVerdictLabel ?? ai.metadataVerdict)
                })`
              ),
              escapeCsvCell('derived'),
              escapeCsvCell('Provenance Screening (Layer A)'),
              escapeCsvCell('no'),
            ].join(','),
          ]
        : []),
      [
        escapeCsvCell('Provenance Screening'),
        escapeCsvCell('Provenance Screening'),
        escapeCsvCell('metadataEvidenceScore'),
        escapeCsvCell('Metadata evidence score (not AI probability)'),
        escapeCsvCell(ai.score === null ? 'N/A (no provenance data)' : `${ai.score}/100`),
        escapeCsvCell('derived'),
        escapeCsvCell('Provenance Screening'),
        escapeCsvCell('no'),
      ].join(','),
      [
        escapeCsvCell('Provenance Screening'),
        escapeCsvCell('Provenance Screening'),
        escapeCsvCell('confidence'),
        escapeCsvCell('Confidence'),
        escapeCsvCell(ai.confidence),
        escapeCsvCell('derived'),
        escapeCsvCell('Provenance Screening'),
        escapeCsvCell('no'),
      ].join(',')
    );
  }

  if (report.pixelAnalysis) {
    const px = report.pixelAnalysis;
    rows.push(
      [
        escapeCsvCell('Pixel Analysis'),
        escapeCsvCell('Pixel Analysis'),
        escapeCsvCell('pixelScore'),
        escapeCsvCell(
          px.provider === 'http' && px.status === 'ok'
            ? 'External provider score (editing/recompression indicators, not AI detection)'
            : 'editing/recompression indicators, not AI detection'
        ),
        escapeCsvCell(px.score === null ? 'N/A' : `${px.score}/100`),
        escapeCsvCell('statistical'),
        escapeCsvCell(px.modelName),
        escapeCsvCell('no'),
      ].join(','),
      [
        escapeCsvCell('Pixel Analysis'),
        escapeCsvCell('Pixel Analysis'),
        escapeCsvCell('pixelLabel'),
        escapeCsvCell('Pixel Analysis Label'),
        escapeCsvCell(`${px.label} [${px.provider}/${px.status}]`),
        escapeCsvCell('statistical'),
        escapeCsvCell(px.modelName),
        escapeCsvCell('no'),
      ].join(','),
      [
        escapeCsvCell('Pixel Analysis'),
        escapeCsvCell('Pixel Analysis'),
        escapeCsvCell('doubleJpegSuspected'),
        escapeCsvCell('Double-JPEG Indicator'),
        escapeCsvCell(px.indicators.doubleJpegSuspected === null ? 'N/A' : px.indicators.doubleJpegSuspected ? 'Possible' : 'Not flagged'),
        escapeCsvCell('statistical'),
        escapeCsvCell(px.modelName),
        escapeCsvCell('no'),
      ].join(','),
      [
        escapeCsvCell('Pixel Analysis'),
        escapeCsvCell('Extended Forensics'),
        escapeCsvCell('radialSpectralSlope'),
        escapeCsvCell('Radial FFT Spectral Slope'),
        escapeCsvCell(px.indicators.radialSpectralSlope === null || px.indicators.radialSpectralSlope === undefined ? 'N/A' : String(px.indicators.radialSpectralSlope)),
        escapeCsvCell('statistical'),
        escapeCsvCell(px.modelName),
        escapeCsvCell('no'),
      ].join(','),
      [
        escapeCsvCell('Pixel Analysis'),
        escapeCsvCell('Extended Forensics'),
        escapeCsvCell('frequencyHighLowRatio'),
        escapeCsvCell('High/Low Frequency Energy Ratio'),
        escapeCsvCell(px.indicators.frequencyHighLowRatio === null || px.indicators.frequencyHighLowRatio === undefined ? 'N/A' : String(px.indicators.frequencyHighLowRatio)),
        escapeCsvCell('statistical'),
        escapeCsvCell(px.modelName),
        escapeCsvCell('no'),
      ].join(','),
      [
        escapeCsvCell('Pixel Analysis'),
        escapeCsvCell('Extended Forensics'),
        escapeCsvCell('resamplingPeriodicityScore'),
        escapeCsvCell('Resampling Periodicity Score'),
        escapeCsvCell(px.indicators.resamplingPeriodicityScore === null || px.indicators.resamplingPeriodicityScore === undefined ? 'N/A' : String(px.indicators.resamplingPeriodicityScore)),
        escapeCsvCell('statistical'),
        escapeCsvCell(px.modelName),
        escapeCsvCell('no'),
      ].join(','),
      [
        escapeCsvCell('Pixel Analysis'),
        escapeCsvCell('Extended Forensics'),
        escapeCsvCell('chromaNoiseConsistency'),
        escapeCsvCell('Chroma Noise Consistency'),
        escapeCsvCell(px.indicators.chromaNoiseConsistency === null || px.indicators.chromaNoiseConsistency === undefined ? 'N/A' : String(px.indicators.chromaNoiseConsistency)),
        escapeCsvCell('statistical'),
        escapeCsvCell(px.modelName),
        escapeCsvCell('no'),
      ].join(','),
      [
        escapeCsvCell('Pixel Analysis'),
        escapeCsvCell('Extended Forensics'),
        escapeCsvCell('textureEntropyVariance'),
        escapeCsvCell('Texture Entropy Variance'),
        escapeCsvCell(px.indicators.textureEntropyVariance === null || px.indicators.textureEntropyVariance === undefined ? 'N/A' : String(px.indicators.textureEntropyVariance)),
        escapeCsvCell('statistical'),
        escapeCsvCell(px.modelName),
        escapeCsvCell('no'),
      ].join(',')
    );
  }

  if (report.videoForensics) {
    const vf = report.videoForensics;
    rows.push([
      escapeCsvCell('Video Forensics'),
      escapeCsvCell('Multi-Frame'),
      escapeCsvCell('framesAnalyzed'),
      escapeCsvCell('Frames Analyzed / Scene Changes / AV Drift'),
      escapeCsvCell(`${vf.framesAnalyzed} frames · ${vf.sceneChangesDetected} scene change(s) · drift ${vf.avSync.durationDriftSec ?? 'n/a'} s · model: ${vf.modelAvailable ? 'available' : 'unavailable'}`),
      escapeCsvCell('statistical'),
      escapeCsvCell('videoForensics'),
      escapeCsvCell('no'),
    ].join(','));
  }

  if (report.audioForensics) {
    const af = report.audioForensics;
    rows.push([
      escapeCsvCell('Audio Forensics'),
      escapeCsvCell('Multi-Segment'),
      escapeCsvCell('segmentsAnalyzed'),
      escapeCsvCell('Segments / Profile / Neural Speech Status'),
      escapeCsvCell(`${af.segmentsAnalyzed} segments · ${af.acousticSummary.profile} · neural speech: ${af.neuralClassification.syntheticSpeechStatus}`),
      escapeCsvCell('statistical'),
      escapeCsvCell('audioForensics'),
      escapeCsvCell('no'),
    ].join(','));
  }

  if (report.documentForensics) {
    const df = report.documentForensics;
    rows.push([
      escapeCsvCell('Document Forensics'),
      escapeCsvCell('Embedded Media'),
      escapeCsvCell('embeddedImagesScanned'),
      escapeCsvCell('Embedded Images Scanned / OCR / Text AI'),
      escapeCsvCell(`${df.embeddedImagesScanned}/${df.embeddedImagesFound} image(s) · OCR: ${df.ocr.status} · Text AI: ${df.textAiDetection.status}`),
      escapeCsvCell('derived'),
      escapeCsvCell('documentForensics'),
      escapeCsvCell('no'),
    ].join(','));
  }

  if (report.codeProvenance) {
    const cp = report.codeProvenance;
    rows.push([
      escapeCsvCell('Code Provenance'),
      escapeCsvCell('Explicit Markers'),
      escapeCsvCell('explicitFindings'),
      escapeCsvCell('Explicit Provenance Findings'),
      escapeCsvCell(`${cp.findings.length} explicit marker(s) (style-neutral policy active)`),
      escapeCsvCell('derived'),
      escapeCsvCell('codeProvenance'),
      escapeCsvCell('no'),
    ].join(','));
  }

  return rows.join('\n');
}

function escapeHtml(input: string): string {
  return input
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

const BRAND_LOGO_SVG = `<svg width="32" height="32" viewBox="0 0 36 36" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true"><defs><linearGradient id="msBg" x1="0" y1="0" x2="36" y2="36" gradientUnits="userSpaceOnUse"><stop stop-color="#0B1120"/><stop offset="1" stop-color="#050811"/></linearGradient><linearGradient id="msRing" x1="8" y1="6" x2="26" y2="26" gradientUnits="userSpaceOnUse"><stop stop-color="#2563EB"/><stop offset="0.55" stop-color="#60A5FA"/><stop offset="1" stop-color="#A5F3FC"/></linearGradient><linearGradient id="msHandle" x1="22" y1="22" x2="29" y2="29" gradientUnits="userSpaceOnUse"><stop stop-color="#67E8F9"/><stop offset="1" stop-color="#99F6E4"/></linearGradient></defs><rect width="36" height="36" rx="9" fill="url(#msBg)"/><circle cx="17" cy="16.5" r="8.8" stroke="url(#msRing)" stroke-width="2.6"/><path d="M12.7 20.6v-8.1l4.3 4.8 4.3-4.8v8.1" stroke="#F8FAFC" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/><path d="M23.5 23.2l4.4 4.4" stroke="url(#msHandle)" stroke-width="2.9" stroke-linecap="round"/><rect x="6.5" y="28.3" width="5.2" height="2" rx="1" fill="#2563EB"/><rect x="13" y="28.3" width="3.8" height="2" rx="1" fill="#A5F3FC"/></svg>`;

export function buildHtmlExportPayload(
  report: InspectionResult,
  hideSensitive: boolean,
  valueMode: 'interpreted' | 'raw'
): string {
  const sections = redactSectionsClient(report.sections, hideSensitive);
  const generated = new Date().toISOString();

  const sectionsHtml = sections
    .map((section) => {
      const rows = section.entries
        .map((entry) => {
          const val = valueMode === 'raw' ? entry.rawValue ?? entry.value : entry.value;
          return `<tr>
            <td class="group">${escapeHtml(entry.group ?? '')}</td>
            <td class="label">${escapeHtml(entry.label)}</td>
            <td class="val ${entry.mono ? 'mono' : ''}">${escapeHtml(val)}</td>
            <td class="origin">${escapeHtml(entry.origin === 'derived' ? 'Derived' : entry.origin === 'statistical' ? 'Statistical' : 'Stored')}</td>
          </tr>`;
        })
        .join('');
      return `<section>
        <h2>${escapeHtml(section.title)}</h2>
        <p class="sub">${escapeHtml(section.subtitle)}</p>
        <table><thead><tr><th>Group</th><th>Field</th><th>Value</th><th>Origin</th></tr></thead><tbody>${rows}</tbody></table>
      </section>`;
    })
    .join('');

  const codeHtml = report.codeReport
    ? `<section>
        <h2>Static Source Code Analysis (${escapeHtml(report.codeReport.language)})</h2>
        <p class="sub">${escapeHtml(report.codeReport.staticOnlyNotice)}</p>
        <table>
          <thead><tr><th>Property</th><th>Value</th></tr></thead>
          <tbody>
            <tr><td class="label">Lines</td><td class="val mono">${report.codeReport.codeLines} code · ${report.codeReport.commentLines} comment · ${report.codeReport.blankLines} blank (${report.codeReport.totalLines} total)</td></tr>
            <tr><td class="label">Authors</td><td class="val">${escapeHtml(hideSensitive ? (report.codeReport.authorsDetected.length > 0 ? REDACTED : 'None') : report.codeReport.authorsDetected.join(', ') || 'None')}</td></tr>
            <tr><td class="label">Emails</td><td class="val">${escapeHtml(hideSensitive ? (report.codeReport.emailsDetected.length > 0 ? REDACTED : 'None') : report.codeReport.emailsDetected.join(', ') || 'None')}</td></tr>
            <tr><td class="label">Copyright Headers</td><td class="val">${escapeHtml(hideSensitive ? (report.codeReport.copyrightHeaders.length > 0 ? REDACTED : 'None') : report.codeReport.copyrightHeaders.join(' | ') || 'None')}</td></tr>
            <tr><td class="label">URLs / IPs / Domains</td><td class="val mono">${hideSensitive ? `${report.codeReport.urlsDetected.length} URL(s) · ${report.codeReport.ipsDetected.length} IP(s) (${escapeHtml(REDACTED)})` : escapeHtml([...report.codeReport.urlsDetected, ...report.codeReport.ipsDetected].slice(0, 12).join(', ') || 'None')}</td></tr>
            <tr><td class="label">Secrets Findings</td><td class="val mono">${report.codeReport.secretFindings.length} finding(s)${hideSensitive ? ` (${escapeHtml(REDACTED)})` : ''}</td></tr>
            <tr><td class="label">Suspicious Calls</td><td class="val">${report.codeReport.suspiciousCalls.map((c) => escapeHtml(`${c.pattern} (L${c.line}): ${hideSensitive ? REDACTED : c.snippet}`)).join('<br/>') || 'None'}</td></tr>
          </tbody>
        </table>
      </section>`
    : '';

  const forensicsHtml = report.forensics
    ? `<section>
        <h2>Forensic Analysis Summary</h2>
        <p class="sub">${escapeHtml(hideSensitive ? 'Summary reflects structural metrics only while privacy redaction is enabled.' : report.forensics.overallAssessment.conclusion)}</p>
        <table>
          <thead><tr><th>Property</th><th>Value</th><th>Origin</th></tr></thead>
          <tbody>
            <tr><td class="label">Format / Class</td><td class="val">${escapeHtml(`${report.forensics.overallAssessment.format} · ${report.forensics.overallAssessment.dimensionsClass}`)}</td><td class="origin">Derived</td></tr>
            <tr><td class="label">Integrity</td><td class="val">${escapeHtml(report.forensics.overallAssessment.integritySummary)}</td><td class="origin">Derived</td></tr>
            <tr><td class="label">Full-File Entropy</td><td class="val mono">${report.forensics.fullFileEntropy.toFixed(4)} bits/byte</td><td class="origin">Statistical</td></tr>
            <tr><td class="label">Stego Screening</td><td class="val">${escapeHtml(`${report.forensics.stegoAssessment.verdictLabel} (${report.forensics.stegoAssessment.confidence} confidence)`)}</td><td class="origin">Statistical</td></tr>
            <tr><td class="label">Trailing Bytes</td><td class="val mono">${report.forensics.trailingDataBytes}</td><td class="origin">Stored</td></tr>
          </tbody>
        </table>
        <p class="sub" style="margin-top:8px"><strong>Screening limits:</strong> ${escapeHtml(report.forensics.stegoAssessment.limits.join(' '))}</p>
        <table style="margin-top:10px">
          <thead><tr><th>Checklist Field</th><th>Status</th><th>Preview</th></tr></thead>
          <tbody>
            ${report.forensics.missingMetadataChecklist
              .map(
                (item) =>
                  `<tr><td class="label">${escapeHtml(item.label)}</td><td class="origin">${item.present ? 'Present' : 'Absent'}</td><td class="val mono">${escapeHtml(
                    item.present
                      ? hideSensitive && item.sensitive
                        ? REDACTED
                        : item.valuePreview ?? '—'
                      : '—'
                  )}</td></tr>`
              )
              .join('')}
          </tbody>
        </table>
        <p class="sub" style="margin-top:6px">${escapeHtml(report.forensics.missingMetadataNote)}</p>
      </section>`
    : '';

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>MetaScope Report — ${escapeHtml(report.file.name)}</title>
<style>
  body { font-family: system-ui, -apple-system, sans-serif; color: #0f172a; background: #f8fafc; margin: 0; padding: 32px; line-height: 1.5; }
  .wrap { max-width: 960px; margin: 0 auto; background: #fff; border: 1px solid #e2e8f0; border-radius: 12px; padding: 32px; }
  .brand { display: flex; align-items: center; gap: 12px; margin-bottom: 6px; }
  h1 { margin: 0; font-size: 22px; }
  .meta { font-family: monospace; font-size: 12px; color: #64748b; margin-bottom: 24px; }
  h2 { font-size: 15px; margin: 28px 0 4px; border-bottom: 2px solid #1d4ed8; padding-bottom: 6px; }
  .sub { font-size: 12px; color: #64748b; margin: 0 0 10px; }
  table { width: 100%; border-collapse: collapse; font-size: 12px; }
  th, td { text-align: left; padding: 7px 8px; border-bottom: 1px solid #e2e8f0; vertical-align: top; }
  th { font-size: 11px; color: #475569; background: #f8fafc; }
  .group, .origin { color: #64748b; white-space: nowrap; }
  .label { font-weight: 600; width: 200px; }
  .val { word-break: break-word; }
  .mono { font-family: ui-monospace, monospace; font-size: 11px; }
</style>
</head>
<body>
  <div class="wrap">
    <div class="brand">${BRAND_LOGO_SVG}<h1>MetaScope — ${escapeHtml(report.file.name)}</h1></div>
    <div class="meta">Report ${escapeHtml(report.id)} · ${escapeHtml(generated)} · ${escapeHtml(report.file.mimeType)} · ${escapeHtml(report.file.sizeFormatted)}${hideSensitive ? ' · REDACTED' : ''}</div>
    ${
      report.aiDetection
        ? (() => {
            const ai = report.aiDetection;
            const layers = ai.layers;
            const verdictBg =
              layers?.finalVerdict === 'ai_verified_provenance' || layers?.finalVerdict === 'likely_ai_classifier'
                ? '#fff1f2;color:#9f1239;border:1px solid #fecdd3'
                : layers?.finalVerdict === 'ai_manipulated' || layers?.finalVerdict === 'inconclusive' || layers?.hasConflict
                  ? '#fffbeb;color:#92400e;border:1px solid #fde68a'
                  : layers?.finalVerdict === 'human_origin_evidence'
                    ? '#eff6ff;color:#1e40af;border:1px solid #bfdbfe'
                    : '#f1f5f9;color:#334155;border:1px solid #cbd5e1';
            const ca = layers?.contentAnalysis;
            const ef = layers?.evidenceFusion;
            return `<section>
              <h2>AI Content &amp; Provenance Analysis (3-Layer Model · 7-Domain Fusion)</h2>
              <p class="sub">${escapeHtml(ai.methodologyNote)}</p>
              ${
                layers
                  ? `<div style="padding:10px 12px;border-radius:8px;margin-bottom:10px;background:${verdictBg};font-weight:700;font-size:13px">${escapeHtml(layers.finalVerdictLabel)} <span style="font-weight:500;font-size:11px">(${escapeHtml(layers.confidence)} confidence${ef ? ` · ${escapeHtml(ef.evidenceStrength)} evidence · ${escapeHtml(ef.provenanceStatus)}` : ''})</span></div>`
                  : ''
              }
              <table><thead><tr><th>Property</th><th>Value</th></tr></thead><tbody>
                ${
                  layers
                    ? `${layers.hasConflict ? `<tr><td class="label" style="color:#92400e">Conflicting signals</td><td class="val">${escapeHtml(hideSensitive ? REDACTED : layers.conflictDetails.join(' | '))}</td></tr>` : ''}
                      <tr><td class="label">Layer A — Provenance</td><td class="val">${escapeHtml(`${layers.provenance.label} — ${layers.provenance.note}`)}</td></tr>
                      <tr><td class="label">Layer B — C2PA Crypto</td><td class="val">${escapeHtml(`${layers.cryptoProvenance.label}${layers.cryptoProvenance.trustListDate ? ` (trust list ${layers.cryptoProvenance.trustListDate})` : ''}${layers.cryptoProvenance.issuer && !hideSensitive ? ` · Issuer: ${layers.cryptoProvenance.issuer}` : ''} — ${layers.cryptoProvenance.note}`)}</td></tr>
                      <tr><td class="label">Layer C — Content</td><td class="val">${escapeHtml(`${ca?.label ?? 'Unavailable'}${ca?.modelName ? ` · Model: ${ca.modelName} v${ca.modelVersion ?? 'unknown'} (${ca.modelSha256?.slice(0, 16) ?? 'n/a'})` : ''} · Watermark: ${ca?.watermark.status ?? 'not_checked'} (${ca?.watermark.decoder ?? 'n/a'})`)}</td></tr>
                      ${ef ? ef.domains.map((d) => {
                        const red = hideSensitive && (d.domain === 'metadata' || d.domain === 'crypto_provenance' || d.domain === 'watermark');
                        return `<tr><td class="label">Domain: ${escapeHtml(d.label)}</td><td class="val">${escapeHtml(`${d.status} / ${d.strength} — ${red ? REDACTED : d.detail}`)}</td></tr>`;
                      }).join('') : ''}
                      <tr><td class="label">Limits Note</td><td class="val">${escapeHtml(layers.limitsNote)}</td></tr>`
                    : ''
                }
                <tr><td class="label">Authoritative Verdict Code</td><td class="val mono">${escapeHtml(ai.verdict)}</td></tr>
                <tr><td class="label">Authoritative Verdict Label</td><td class="val">${escapeHtml(hideSensitive && ai.detectedTool ? ai.verdictLabel.replace(ai.detectedTool, 'Detected Tool') : ai.verdictLabel)}</td></tr>
                ${
                  ai.metadataVerdict
                    ? `<tr><td class="label">Metadata Sub-Result (Layer A)</td><td class="val">${escapeHtml(`${ai.metadataVerdict} — ${hideSensitive && ai.detectedTool && ai.metadataVerdictLabel ? ai.metadataVerdictLabel.replace(ai.detectedTool, 'Detected Tool') : (ai.metadataVerdictLabel ?? ai.metadataVerdict)}`)}</td></tr>`
                    : ''
                }
                <tr><td class="label">Metadata evidence score</td><td class="val mono">${ai.score === null ? '— (no provenance data)' : `${ai.score}/100`} (${escapeHtml(ai.confidence)} confidence — NOT an AI probability)</td></tr>
                <tr><td class="label">Signals</td><td class="val mono">${ai.aiSignalsCount} AI marker(s) · ${ai.humanSignalsCount} unverified camera note(s)</td></tr>
                <tr><td class="label">What was checked</td><td class="val">${escapeHtml(ai.checkedItems.join('; '))}</td></tr>
                <tr><td class="label">What was NOT checked</td><td class="val">${escapeHtml(ai.notCheckedItems.join('; '))}</td></tr>
                <tr><td class="label">Why it can be wrong</td><td class="val">${escapeHtml(ai.failureReasons.join(' '))}</td></tr>
              </tbody></table>
            </section>`;
          })()
        : ''
    }
    ${
      report.pixelAnalysis
        ? `<section><h2>${escapeHtml(report.pixelAnalysis.provider === 'http' && report.pixelAnalysis.status === 'ok' ? 'Pixel Analysis (External Provider — editing/recompression indicators, not AI detection)' : 'Pixel Analysis (editing/recompression indicators, not AI detection)')}</h2><p class="sub">${escapeHtml(report.pixelAnalysis.limits.join(' '))}</p><table><thead><tr><th>Property</th><th>Value</th></tr></thead><tbody><tr><td class="label">Result</td><td class="val">${escapeHtml(report.pixelAnalysis.label)} (${report.pixelAnalysis.score === null ? '—' : `${report.pixelAnalysis.score}/100`})</td></tr><tr><td class="label">Provider / Model</td><td class="val mono">${escapeHtml(`${report.pixelAnalysis.provider} (${report.pixelAnalysis.status}) — ${report.pixelAnalysis.modelName} v${report.pixelAnalysis.version}`)}</td></tr><tr><td class="label">Indicators</td><td class="val mono">${escapeHtml(`ELA mean: ${report.pixelAnalysis.indicators.elaMean ?? '—'} · ELA var: ${report.pixelAnalysis.indicators.elaBlockVariance ?? '—'} · Double-JPEG: ${report.pixelAnalysis.indicators.doubleJpegSuspected === null ? '—' : report.pixelAnalysis.indicators.doubleJpegSuspected ? 'Possible' : 'Not flagged'} · Noise std: ${report.pixelAnalysis.indicators.noiseResidualStd ?? '—'}`)}</td></tr><tr><td class="label">Extended Forensics</td><td class="val mono">${escapeHtml(`Radial FFT slope: ${report.pixelAnalysis.indicators.radialSpectralSlope ?? '—'} · HF/LF ratio: ${report.pixelAnalysis.indicators.frequencyHighLowRatio ?? '—'} · Resampling: ${report.pixelAnalysis.indicators.resamplingPeriodicityScore ?? '—'} · Chroma noise ratio: ${report.pixelAnalysis.indicators.chromaNoiseConsistency ?? '—'} · Texture ent var: ${report.pixelAnalysis.indicators.textureEntropyVariance ?? '—'}`)}</td></tr>${report.pixelAnalysis.note ? `<tr><td class="label">Note</td><td class="val">${escapeHtml(report.pixelAnalysis.note)}</td></tr>` : ''}</tbody></table></section>`
        : ''
    }
    ${
      report.videoForensics
        ? `<section><h2>Video Multi-Frame Forensics</h2><table><thead><tr><th>Property</th><th>Value</th></tr></thead><tbody><tr><td class="label">Frames / Scene Changes</td><td class="val mono">${report.videoForensics.framesAnalyzed} analyzed · ${report.videoForensics.sceneChangesDetected} scene change(s) · A/V drift: ${report.videoForensics.avSync.durationDriftSec ?? '—'} s</td></tr><tr><td class="label">Temporal Consistency</td><td class="val mono">${escapeHtml(report.videoForensics.temporalConsistency.assessment)} · ${report.videoForensics.modelAvailable ? 'model available' : 'model unavailable'}</td></tr><tr><td class="label">Suspicious Intervals</td><td class="val">${report.videoForensics.suspiciousIntervals.length > 0 ? escapeHtml(report.videoForensics.suspiciousIntervals.map((iv) => `${iv.startSec}s-${iv.endSec}s (${iv.reason})`).join('; ')) : 'None'}</td></tr></tbody></table></section>`
        : ''
    }
    ${
      report.audioForensics
        ? `<section><h2>Audio Multi-Segment Forensics</h2><table><thead><tr><th>Property</th><th>Value</th></tr></thead><tbody><tr><td class="label">Segments / Profile</td><td class="val mono">${report.audioForensics.segmentsAnalyzed} segment(s) · ${escapeHtml(report.audioForensics.acousticSummary.profile)} · cutoff: ${report.audioForensics.acousticSummary.effectiveBandwidthHz ?? '—'} Hz</td></tr><tr><td class="label">Neural Speech / Music</td><td class="val">${escapeHtml(`${report.audioForensics.neuralClassification.syntheticSpeechStatus} (${report.audioForensics.neuralClassification.note})`)}</td></tr></tbody></table></section>`
        : ''
    }
    ${
      report.documentForensics
        ? `<section><h2>Document Embedded Media &amp; Structure</h2><table><thead><tr><th>Property</th><th>Value</th></tr></thead><tbody><tr><td class="label">Embedded Images</td><td class="val mono">${report.documentForensics.embeddedImagesScanned}/${report.documentForensics.embeddedImagesFound} scanned</td></tr><tr><td class="label">OCR / Text AI</td><td class="val">${escapeHtml(`OCR: ${report.documentForensics.ocr.status} · Text AI detection: ${report.documentForensics.textAiDetection.status}`)}</td></tr><tr><td class="label">External Links / Comments</td><td class="val">${escapeHtml(hideSensitive ? `${report.documentForensics.structure.externalLinksCount} link(s) · ${report.documentForensics.structure.commentAuthors.length} author(s) (${REDACTED})` : `Links: ${report.documentForensics.structure.externalLinksCount} · Authors: ${report.documentForensics.structure.commentAuthors.join(', ') || 'None'}`)}</td></tr></tbody></table></section>`
        : ''
    }
    ${
      report.codeProvenance
        ? `<section><h2>Code Explicit Provenance</h2><p class="sub">${escapeHtml(report.codeProvenance.styleNotice)}</p><table><thead><tr><th>Property</th><th>Value</th></tr></thead><tbody><tr><td class="label">Explicit Findings</td><td class="val mono">${report.codeProvenance.findings.length}</td></tr>${report.codeProvenance.findings.slice(0, 12).map((f) => `<tr><td class="label">${escapeHtml(f.kind)}</td><td class="val mono">${escapeHtml(hideSensitive ? REDACTED : f.evidence)}</td></tr>`).join('')}</tbody></table></section>`
        : ''
    }
    ${forensicsHtml}
    ${codeHtml}
    ${sectionsHtml}
  </div>
</body>
</html>`;
}

export function countTotalMetadataFields(report: InspectionResult): number {
  return report.sections.reduce((total, section) => total + section.entries.length, 0);
}
