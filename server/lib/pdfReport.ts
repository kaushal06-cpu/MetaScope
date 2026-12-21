import PDFDocument from 'pdfkit';
import type { InspectionResult, MetadataSectionGroup } from '../../src/types/metadata';
import { fetchMapTileSnapshot } from './mapSnapshot';
import { redactReportFully } from './privacy';

function sanitizePdfText(value: string): string {
  return value.replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, '').slice(0, 700);
}

function decodeDataUrlImage(dataUrl: string | null | undefined): Buffer | null {
  if (!dataUrl || typeof dataUrl !== 'string') return null;
  const match = dataUrl.match(/^data:image\/(jpeg|jpg|png);base64,([A-Za-z0-9+/=]+)$/);
  if (!match) return null;
  try {
    const buf = Buffer.from(match[2], 'base64');
    if (buf.length === 0 || buf.length > 2_500_000) return null;
    return buf;
  } catch {
    return null;
  }
}

export interface PdfGenerationOptions {
  report: InspectionResult;
  hideSensitive: boolean;
  includeThumbnail: boolean;
  includeMap: boolean;
  valueMode?: 'interpreted' | 'raw';
}

const COLORS = {
  navy: '#0F172A',
  accent: '#1D4ED8',
  accentSoft: '#EFF6FF',
  slateText: '#1E293B',
  muted: '#64748B',
  border: '#E2E8F0',
  rowAlt: '#F8FAFC',
  amberBg: '#FFFBEB',
  amberBorder: '#F59E0B',
  amberText: '#92400E',
  emeraldBg: '#ECFDF5',
  emeraldText: '#065F46',
  redBg: '#FEF2F2',
  redText: '#991B1B',
  white: '#FFFFFF',
};

function drawVectorMapFallback(
  doc: PDFKit.PDFDocument,
  x: number,
  y: number,
  width: number,
  height: number,
  latitude: number,
  longitude: number
): void {
  doc.save();
  doc.rect(x, y, width, height).fill('#EEF2F6');
  doc.rect(x, y, width, height).strokeColor('#CBD5E1').lineWidth(0.75).stroke();

  const cols = 8;
  const rows = 4;
  doc.strokeColor('#D8E0EA').lineWidth(0.5);
  for (let i = 1; i < cols; i += 1) {
    const gx = x + (width / cols) * i;
    doc.moveTo(gx, y).lineTo(gx, y + height).stroke();
  }
  for (let j = 1; j < rows; j += 1) {
    const gy = y + (height / rows) * j;
    doc.moveTo(x, gy).lineTo(x + width, gy).stroke();
  }

  const cx = x + width / 2;
  const cy = y + height / 2;
  doc.circle(cx, cy, 14).fillOpacity(0.18).fill(COLORS.accent).fillOpacity(1);
  doc.circle(cx, cy, 5.5).fill(COLORS.accent);
  doc.circle(cx, cy, 2).fill(COLORS.white);

  doc.rect(x, y + height - 22, width, 22).fillOpacity(0.92).fill(COLORS.navy).fillOpacity(1);
  doc
    .font('Helvetica')
    .fontSize(8)
    .fillColor(COLORS.white)
    .text(`Coordinate Snapshot · ${latitude.toFixed(6)}, ${longitude.toFixed(6)}`, x + 10, y + height - 15, {
      width: width - 20,
      lineBreak: false,
    });
  doc.restore();
}

export async function generatePdfReport(options: PdfGenerationOptions): Promise<Buffer> {
  // Use single shared redaction function so NO sensitive raw/nested block leaks into PDF
  const effectiveReport = redactReportFully(options.report, options.hideSensitive);
  const { hideSensitive, includeThumbnail, includeMap, valueMode = 'interpreted' } = options;
  const sections: MetadataSectionGroup[] = effectiveReport.sections;
  const generatedTimestamp = new Date().toISOString();

  const mapSnapshot =
    includeMap && !hideSensitive && effectiveReport.gps
      ? await fetchMapTileSnapshot(effectiveReport.gps.latitude, effectiveReport.gps.longitude)
      : null;

  const thumbnailBuf = includeThumbnail ? decodeDataUrlImage(effectiveReport.thumbnailDataUrl) : null;

  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({
      size: 'A4',
      margin: 42,
      bufferPages: true,
      info: {
        Title: `MetaScope Forensic Report — ${sanitizePdfText(effectiveReport.file.name)}`,
        Author: 'MetaScope',
        Subject: 'Forensic Metadata Inspection Report',
        Creator: 'MetaScope PDF Engine',
      },
    });

    const chunks: Buffer[] = [];
    doc.on('data', (chunk: Buffer) => chunks.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    const pageWidth = doc.page.width - doc.page.margins.left - doc.page.margins.right;
    const leftX = doc.page.margins.left;
    const bottomLimit = doc.page.height - doc.page.margins.bottom - 30;

    const ensureSpace = (neededHeight: number): void => {
      if (doc.y + neededHeight > bottomLimit) {
        doc.addPage();
      }
    };

    // === Cover Brand Header ===
    doc.rect(0, 0, doc.page.width, 86).fill(COLORS.navy);
    doc.rect(0, 86, doc.page.width, 3).fill(COLORS.accent);

    // Vector MetaScope aperture logo mark
    const lx = leftX;
    const ly = 25;
    const lSize = 32;
    const lcx = lx + lSize / 2;
    const lcy = ly + lSize / 2;
    doc.save();
    doc.roundedRect(lx, ly, lSize, lSize, 7).fill('#1D4ED8');
    doc.circle(lcx, lcy, 9.2).strokeColor('#60A5FA').lineWidth(1.9).stroke();
    doc.circle(lcx, lcy, 4).strokeColor('#BFDBFE').lineWidth(1.5).stroke();
    doc.circle(lcx, lcy, 1.5).fill(COLORS.white);
    doc.strokeColor('#93C5FD').lineWidth(1.6).lineCap('round');
    doc.moveTo(lcx, ly + 4).lineTo(lcx, ly + 7.2).stroke();
    doc.moveTo(lcx, ly + lSize - 7.2).lineTo(lcx, ly + lSize - 4).stroke();
    doc.moveTo(lx + 4, lcy).lineTo(lx + 7.2, lcy).stroke();
    doc.moveTo(lx + lSize - 7.2, lcy).lineTo(lx + lSize - 4, lcy).stroke();
    doc.restore();

    doc.font('Helvetica-Bold').fontSize(21).fillColor(COLORS.white).text('MetaScope', leftX + 42, 24);
    doc
      .font('Helvetica')
      .fontSize(9.5)
      .fillColor('#CBD5E1')
      .text(`Forensic Metadata Report · ${valueMode === 'raw' ? 'Raw Values' : 'Interpreted Values'}`, leftX + 42, 51);

    doc
      .font('Helvetica')
      .fontSize(8.2)
      .fillColor('#CBD5E1')
      .text(`Generated: ${generatedTimestamp.replace('T', ' ').slice(0, 19)} UTC`, leftX, 26, { width: pageWidth, align: 'right' })
      .text(`Report ID: ${sanitizePdfText(effectiveReport.id)}`, leftX, 40, { width: pageWidth, align: 'right' });

    if (hideSensitive) {
      doc
        .font('Helvetica-Bold')
        .fontSize(8)
        .fillColor('#93C5FD')
        .text('Sensitive fields redacted', leftX, 56, { width: pageWidth, align: 'right' });
    }

    doc.y = 106;

    // === File Summary + Integrity Card ===
    const summaryTop = doc.y;
    const summaryHeight = thumbnailBuf ? 124 : 84;
    doc.rect(leftX, summaryTop, pageWidth, summaryHeight).fill(COLORS.rowAlt);
    doc.rect(leftX, summaryTop, pageWidth, summaryHeight).strokeColor(COLORS.border).lineWidth(0.75).stroke();

    const thumbW = thumbnailBuf ? 132 : 0;
    const textX = thumbnailBuf ? leftX + thumbW + 24 : leftX + 16;
    const textW = pageWidth - (thumbnailBuf ? thumbW + 38 : 32);

    if (thumbnailBuf) {
      try {
        doc.save();
        doc.rect(leftX + 12, summaryTop + 12, thumbW, summaryHeight - 24).fill('#0F172A');
        doc.image(thumbnailBuf, leftX + 12, summaryTop + 12, { fit: [thumbW, summaryHeight - 24], align: 'center', valign: 'center' });
        doc.restore();
      } catch {
        // Ignore undecodable thumbnail
      }
    }

    doc
      .font('Helvetica-Bold')
      .fontSize(13)
      .fillColor(COLORS.navy)
      .text(sanitizePdfText(effectiveReport.file.name), textX, summaryTop + 14, { width: textW, ellipsis: true, lineBreak: false });

    const dimOrDur =
      effectiveReport.image?.width && effectiveReport.image?.height
        ? `${effectiveReport.image.width}×${effectiveReport.image.height}`
        : effectiveReport.video?.resolution ??
          effectiveReport.audio?.durationFormatted ??
          (effectiveReport.document?.pageCount ? `${effectiveReport.document.pageCount} pages` : null);

    doc
      .font('Helvetica')
      .fontSize(8.5)
      .fillColor(COLORS.muted)
      .text(
        sanitizePdfText([effectiveReport.category.toUpperCase(), effectiveReport.file.mimeType, effectiveReport.file.sizeFormatted, dimOrDur].filter(Boolean).join('  ·  ')),
        textX,
        summaryTop + 34,
        { width: textW }
      );

    doc
      .font('Courier')
      .fontSize(7.4)
      .fillColor(COLORS.slateText)
      .text(`SHA-256: ${sanitizePdfText(effectiveReport.file.sha256)}`, textX, summaryTop + 52, { width: textW });

    // Integrity badge row
    const intColors =
      effectiveReport.integrity.level === 'alert'
        ? { bg: COLORS.redBg, text: COLORS.redText }
        : effectiveReport.integrity.level === 'caution'
          ? { bg: COLORS.amberBg, text: COLORS.amberText }
          : { bg: COLORS.emeraldBg, text: COLORS.emeraldText };

    doc.rect(textX, summaryTop + (thumbnailBuf ? 82 : 66), Math.min(textW, 240), 18).fill(intColors.bg);
    doc
      .font('Helvetica-Bold')
      .fontSize(7.8)
      .fillColor(intColors.text)
      .text(`Integrity: ${sanitizePdfText(effectiveReport.integrity.label)}`, textX + 6, summaryTop + (thumbnailBuf ? 87 : 71), { width: Math.min(textW, 228), lineBreak: false });

    doc.y = summaryTop + summaryHeight + 16;

    // === Smart Insights Summary ===
    if (effectiveReport.insights.length > 0) {
      ensureSpace(44);
      doc.font('Helvetica-Bold').fontSize(10.5).fillColor(COLORS.navy).text('Forensic Insights', leftX, doc.y);
      doc.moveTo(leftX, doc.y + 3).lineTo(leftX + pageWidth, doc.y + 3).strokeColor(COLORS.accent).lineWidth(0.9).stroke();
      doc.y += 10;

      for (const insight of effectiveReport.insights.slice(0, 8)) {
        const text = `${insight.title} — ${insight.explanation}`;
        doc.font('Helvetica').fontSize(7.8);
        const h = doc.heightOfString(sanitizePdfText(text), { width: pageWidth - 20 }) + 10;
        ensureSpace(h + 4);
        const iy = doc.y;
        const bg = insight.severity === 'high' ? COLORS.redBg : insight.severity === 'medium' ? COLORS.amberBg : COLORS.rowAlt;
        doc.rect(leftX, iy, pageWidth, h).fill(bg);
        doc
          .font('Helvetica-Bold')
          .fontSize(7.8)
          .fillColor(COLORS.navy)
          .text(sanitizePdfText(insight.title), leftX + 8, iy + 4, { continued: true })
          .font('Helvetica')
          .fillColor(COLORS.slateText)
          .text(`  ${sanitizePdfText(insight.explanation)}`, { width: pageWidth - 16 });
        doc.y = iy + h + 3;
      }
      doc.y += 10;
    }

    // === Privacy Banner ===
    if (hideSensitive) {
      ensureSpace(40);
      const ny = doc.y;
      doc.rect(leftX, ny, pageWidth, 34).fill(COLORS.accentSoft);
      doc.rect(leftX, ny, pageWidth, 34).strokeColor('#BFDBFE').lineWidth(0.75).stroke();
      doc.font('Helvetica-Bold').fontSize(8.2).fillColor(COLORS.accent).text('Privacy Protection Applied — Sensitive Fields Redacted', leftX + 10, ny + 8);
      doc.font('Helvetica').fontSize(7.5).fillColor(COLORS.slateText).text('GPS coordinates, device identifiers, serial numbers, creator info, software names, and raw XMP/IPTC/forensic text blocks are omitted.', leftX + 10, ny + 20);
      doc.y = ny + 48;
    }

    // === 3-Layer AI Content & Provenance Screening (never emits green "authentic" badge) ===
    if (effectiveReport.aiDetection) {
      const ai = effectiveReport.aiDetection;
      const layers = ai.layers;
      ensureSpace(120);
      doc.font('Helvetica-Bold').fontSize(10.5).fillColor(COLORS.navy).text('AI Content & Provenance Analysis (3-Layer Model)', leftX, doc.y);
      doc.moveTo(leftX, doc.y + 3).lineTo(leftX + pageWidth, doc.y + 3).strokeColor(COLORS.accent).lineWidth(0.9).stroke();
      doc.y += 10;

      const finalVerdict = layers?.finalVerdict;
      const verdictStyle =
        finalVerdict === 'ai_verified_provenance' || finalVerdict === 'likely_ai_classifier'
          ? { bg: COLORS.redBg, text: COLORS.redText }
          : finalVerdict === 'ai_manipulated' || finalVerdict === 'inconclusive' || layers?.hasConflict
            ? { bg: COLORS.amberBg, text: COLORS.amberText }
            : finalVerdict === 'human_origin_evidence'
              ? { bg: COLORS.accentSoft, text: COLORS.accent }
              : finalVerdict === 'no_ai_evidence' || finalVerdict === 'unsupported'
                ? { bg: COLORS.rowAlt, text: COLORS.slateText }
                : ai.verdict === 'ai_markers_found'
                  ? { bg: COLORS.redBg, text: COLORS.redText }
                  : ai.verdict === 'conflicting_signals'
                    ? { bg: COLORS.amberBg, text: COLORS.amberText }
                    : { bg: COLORS.rowAlt, text: COLORS.slateText };

      const headlineText = layers
        ? `${layers.finalVerdictLabel} (${layers.confidence} confidence${
            layers.evidenceFusion
              ? ` · ${layers.evidenceFusion.evidenceStrength} evidence · ${layers.evidenceFusion.provenanceStatus}`
              : ''
          })`
        : `${ai.verdict}  —  ${ai.verdictLabel} (${ai.confidence} confidence)`;

      const bvY = doc.y;
      doc.rect(leftX, bvY, pageWidth, 20).fill(verdictStyle.bg);
      doc
        .font('Helvetica-Bold')
        .fontSize(8.2)
        .fillColor(verdictStyle.text)
        .text(sanitizePdfText(headlineText), leftX + 8, bvY + 6, { width: pageWidth - 16, lineBreak: false });
      doc.y = bvY + 24;

      const aiRows: Array<[string, string]> = [];
      if (layers) {
        if (layers.hasConflict) {
          aiRows.push([
            'Conflicting Signals',
            layers.conflictDetails.join(' | ') || 'Conflicting signals detected across layers.',
          ]);
        }
        const metaSubResult = ai.metadataVerdictLabel
          ? ` · Metadata sub-result: ${ai.metadataVerdictLabel}`
          : '';
        aiRows.push([
          'Layer A — Provenance',
          `${layers.provenance.label}${metaSubResult}${layers.provenance.informationalMentionsCount > 0 ? ` · ${layers.provenance.informationalMentionsCount} informational free-text/raw-byte mention(s) (not scored)` : ''} — ${layers.provenance.note}`,
        ]);
        aiRows.push([
          'Layer B — C2PA Crypto',
          `${layers.cryptoProvenance.label}${layers.cryptoProvenance.trustListDate ? ` (trust list ${layers.cryptoProvenance.trustListDate})` : ''}${layers.cryptoProvenance.issuer ? ` · Issuer: ${layers.cryptoProvenance.issuer}` : ''}${layers.cryptoProvenance.failureCodes.length > 0 ? ` · Failures: ${layers.cryptoProvenance.failureCodes.join(', ')}` : ''} — ${layers.cryptoProvenance.note}`,
        ]);
        const ca = layers.contentAnalysis;
        const caDetailParts = [ca.label];
        if (ca.advisoryOnly && ca.advisoryReason) caDetailParts.push(ca.advisoryReason);
        if (ca.videoStats && ca.videoFrames && ca.videoFrames.length > 0) {
          caDetailParts.push(
            `Frames: ${ca.videoFrames.map((f) => `${f.timestampSec}s=${(f.calibratedProbability * 100).toFixed(0)}%`).join(', ')}`
          );
        }
        if (ca.watermark) {
          caDetailParts.push(`Watermark: ${ca.watermark.status} (${ca.watermark.decoder})`);
        }
        if (ca.modelName) {
          caDetailParts.push(
            `Model: ${ca.modelName} v${ca.modelVersion ?? 'unknown'}${ca.modelSha256 ? ` (SHA-256: ${ca.modelSha256.slice(0, 16)}...)` : ''}`
          );
        }
        aiRows.push(['Layer C — Content', caDetailParts.join(' · ')]);
        if (layers.evidenceFusion) {
          for (const d of layers.evidenceFusion.domains) {
            aiRows.push([`Domain — ${d.label}`, `${d.status} / ${d.strength} · ${d.detail}`]);
          }
        }
        aiRows.push(['Limits Note', layers.limitsNote]);
      }

      aiRows.push(
        [
          'Metadata Evidence Score',
          ai.score === null
            ? '— (no provenance data). NOT an AI probability.'
            : `${ai.score}/100 (NOT an AI probability — reflects metadata markers only).`,
        ],
        [
          'Signal Counts',
          `${ai.aiSignalsCount} AI marker(s) · ${ai.humanSignalsCount} unverified camera note(s)${
            ai.c2paStatus === 'present_unverified'
              ? ' · C2PA present, not verified'
              : ai.c2paStatus === 'verified'
                ? ' · C2PA chain verified'
                : ''
          }`,
        ],
        ['What Was Checked', ai.checkedItems.join('; ')],
        ['What Was NOT Checked', ai.notCheckedItems.join('; ')],
        ['Why It Can Be Wrong', ai.failureReasons.join(' ')],
        ['Methodology Note', ai.methodologyNote]
      );

      for (const [k, v] of aiRows) {
        const vt = sanitizePdfText(v);
        doc.font('Helvetica').fontSize(7.4);
        const rh = Math.max(15, doc.heightOfString(vt, { width: pageWidth - 122 }) + 6);
        ensureSpace(rh + 2);
        const ry = doc.y;
        doc.rect(leftX, ry, pageWidth, rh).fill(k === 'Conflicting Signals' ? COLORS.amberBg : COLORS.rowAlt);
        doc.moveTo(leftX, ry + rh).lineTo(leftX + pageWidth, ry + rh).strokeColor(COLORS.border).lineWidth(0.4).stroke();
        doc.font('Helvetica-Bold').fontSize(7.3).fillColor(k === 'Conflicting Signals' ? COLORS.amberText : COLORS.slateText).text(k, leftX + 6, ry + 3.5, { width: 108 });
        doc.font('Helvetica').fontSize(7.3).fillColor(COLORS.navy).text(vt, leftX + 116, ry + 3.5, { width: pageWidth - 122 });
        doc.y = ry + rh;
      }
      doc.y += 12;
    }

    // === Separate Pixel Analysis Section (Editing / Compression Indicators) ===
    if (effectiveReport.pixelAnalysis) {
      const px = effectiveReport.pixelAnalysis;
      ensureSpace(76);
      const isExternal = px.provider === 'http' && px.status === 'ok';
      doc
        .font('Helvetica-Bold')
        .fontSize(10.5)
        .fillColor(COLORS.navy)
        .text(
          isExternal
            ? 'Pixel Analysis (External Provider — editing/recompression indicators, not AI detection)'
            : 'Pixel Analysis (editing/recompression indicators, not AI detection)',
          leftX,
          doc.y
        );
      doc.moveTo(leftX, doc.y + 3).lineTo(leftX + pageWidth, doc.y + 3).strokeColor(COLORS.accent).lineWidth(0.9).stroke();
      doc.y += 10;

      const aiVerdict = effectiveReport.aiDetection?.metadataVerdict ?? effectiveReport.aiDetection?.verdict;
      const metaSaysAi = aiVerdict === 'ai_markers_found';
      const metaSaysCameraOrNone = aiVerdict === 'camera_markers_found' || aiVerdict === 'no_provenance_data';
      const disagrees =
        px.score !== null && ((metaSaysAi && px.score < 20) || (metaSaysCameraOrNone && px.score >= 55));

      const pxRows: Array<[string, string]> = [
        ['Result', `${px.label} (${px.score === null ? 'score unavailable' : `${px.score}/100`})`],
        ['Provider / Model', `${px.provider} (${px.status}) — ${px.modelName} v${px.version}`],
        [
          'Indicators',
          `ELA mean: ${px.indicators.elaMean ?? '—'} · ELA block var: ${px.indicators.elaBlockVariance ?? '—'} · Double-JPEG: ${
            px.indicators.doubleJpegSuspected === null
              ? '—'
              : px.indicators.doubleJpegSuspected
                ? 'Possible'
                : 'Not flagged'
          } · Noise std: ${px.indicators.noiseResidualStd ?? '—'} · Noise block var: ${px.indicators.noiseBlockVariance ?? '—'}`,
        ],
        [
          'Extended Forensics',
          `Radial FFT slope: ${px.indicators.radialSpectralSlope ?? '—'} · HF/LF ratio: ${px.indicators.frequencyHighLowRatio ?? '—'} · Resampling: ${px.indicators.resamplingPeriodicityScore ?? '—'} · Chroma noise ratio: ${px.indicators.chromaNoiseConsistency ?? '—'} · Texture ent var: ${px.indicators.textureEntropyVariance ?? '—'}`,
        ],
        ['Limits', px.limits.join(' ')],
      ];
      if (disagrees) {
        pxRows.unshift([
          'Disagreement Notice',
          'Metadata provenance and pixel analysis disagree. Review both independently; neither proves origin on its own.',
        ]);
      }
      if (px.note) {
        pxRows.push(['Note', px.note]);
      }

      for (const [k, v] of pxRows) {
        const vt = sanitizePdfText(v);
        doc.font('Helvetica').fontSize(7.4);
        const rh = Math.max(15, doc.heightOfString(vt, { width: pageWidth - 122 }) + 6);
        ensureSpace(rh + 2);
        const ry = doc.y;
        doc.rect(leftX, ry, pageWidth, rh).fill(k === 'Disagreement Notice' ? COLORS.amberBg : COLORS.rowAlt);
        doc.moveTo(leftX, ry + rh).lineTo(leftX + pageWidth, ry + rh).strokeColor(COLORS.border).lineWidth(0.4).stroke();
        doc.font('Helvetica-Bold').fontSize(7.3).fillColor(k === 'Disagreement Notice' ? COLORS.amberText : COLORS.slateText).text(k, leftX + 6, ry + 3.5, { width: 108 });
        doc.font('Helvetica').fontSize(7.3).fillColor(COLORS.navy).text(vt, leftX + 116, ry + 3.5, { width: pageWidth - 122 });
        doc.y = ry + rh;
      }
      doc.y += 12;
    }

    // === Multimodal Forensics Summary (Video / Audio / Document / Code) ===
    const mmRows: Array<[string, string]> = [];
    if (effectiveReport.videoForensics) {
      const vf = effectiveReport.videoForensics;
      mmRows.push([
        'Video Multi-Frame',
        `${vf.framesAnalyzed} frames · ${vf.sceneChangesDetected} scene change(s) · A/V drift: ${vf.avSync.durationDriftSec ?? '—'} s · Consistency: ${vf.temporalConsistency.assessment} · Model: ${vf.modelAvailable ? 'available' : 'unavailable'}`,
      ]);
      if (vf.suspiciousIntervals.length > 0) {
        mmRows.push([
          'Suspicious Intervals',
          vf.suspiciousIntervals.map((iv) => `${iv.startSec}s-${iv.endSec}s (${iv.reason})`).join('; '),
        ]);
      }
    }
    if (effectiveReport.audioForensics) {
      const af = effectiveReport.audioForensics;
      mmRows.push([
        'Audio Multi-Segment',
        `${af.segmentsAnalyzed} segments · ${af.acousticSummary.profile} · cutoff: ${af.acousticSummary.effectiveBandwidthHz ?? '—'} Hz · Neural speech: ${af.neuralClassification.syntheticSpeechStatus}`,
      ]);
    }
    if (effectiveReport.documentForensics) {
      const df = effectiveReport.documentForensics;
      mmRows.push([
        'Document Embedded Media',
        `${df.embeddedImagesScanned}/${df.embeddedImagesFound} scanned · OCR: ${df.ocr.status} · Text AI: ${df.textAiDetection.status}`,
      ]);
    }
    if (effectiveReport.codeProvenance) {
      const cp = effectiveReport.codeProvenance;
      mmRows.push([
        'Code Provenance',
        `${cp.findings.length} explicit provenance finding(s) (style-neutral policy active)`,
      ]);
    }
    if (mmRows.length > 0) {
      ensureSpace(44);
      doc.font('Helvetica-Bold').fontSize(10.5).fillColor(COLORS.navy).text('Multimodal Forensics Summary', leftX, doc.y);
      doc.moveTo(leftX, doc.y + 3).lineTo(leftX + pageWidth, doc.y + 3).strokeColor(COLORS.accent).lineWidth(0.9).stroke();
      doc.y += 10;
      for (const [k, v] of mmRows) {
        const vt = sanitizePdfText(v);
        doc.font('Helvetica').fontSize(7.4);
        const rh = Math.max(15, doc.heightOfString(vt, { width: pageWidth - 122 }) + 6);
        ensureSpace(rh + 2);
        const ry = doc.y;
        doc.rect(leftX, ry, pageWidth, rh).fill(COLORS.rowAlt);
        doc.moveTo(leftX, ry + rh).lineTo(leftX + pageWidth, ry + rh).strokeColor(COLORS.border).lineWidth(0.4).stroke();
        doc.font('Helvetica-Bold').fontSize(7.3).fillColor(COLORS.slateText).text(k, leftX + 6, ry + 3.5, { width: 108 });
        doc.font('Helvetica').fontSize(7.3).fillColor(COLORS.navy).text(vt, leftX + 116, ry + 3.5, { width: pageWidth - 122 });
        doc.y = ry + rh;
      }
      doc.y += 12;
    }

    // === Forensic Analysis Summary (Phase B/C) ===
    if (effectiveReport.forensics) {
      const f = effectiveReport.forensics;
      ensureSpace(88);
      doc.font('Helvetica-Bold').fontSize(10.5).fillColor(COLORS.navy).text('Forensic Analysis & Hidden-Data Screening', leftX, doc.y);
      doc.moveTo(leftX, doc.y + 3).lineTo(leftX + pageWidth, doc.y + 3).strokeColor(COLORS.accent).lineWidth(0.9).stroke();
      doc.y += 10;

      const summaryRows: Array<[string, string]> = [
        ['Overall Assessment', `${f.overallAssessment.format} · ${f.overallAssessment.dimensionsClass} · ${f.overallAssessment.integritySummary}`],
        ['Conclusion', f.overallAssessment.conclusion],
        ['Stego Screening', `${f.stegoAssessment.verdictLabel} (${f.stegoAssessment.confidence} confidence) — ${f.stegoAssessment.summary}`],
        ['Screening Limits', f.stegoAssessment.limits.join(' ')],
        ['Full-File Entropy', `${f.fullFileEntropy.toFixed(4)} bits/byte · Trailing bytes: ${f.trailingDataBytes}`],
      ];

      if (f.png) {
        summaryRows.push([
          'PNG Structure',
          `Chunks: ${f.png.chunks.length} · CRC errors: ${f.png.crcErrors} · Trailing after IEND: ${f.png.trailingBytesCount} B · IDAT: ${f.png.idatCount}`,
        ]);
      }

      for (const [k, v] of summaryRows) {
        const vt = sanitizePdfText(v);
        doc.font('Helvetica').fontSize(7.5);
        const rh = Math.max(16, doc.heightOfString(vt, { width: pageWidth - 122 }) + 7);
        ensureSpace(rh + 2);
        const ry = doc.y;
        doc.rect(leftX, ry, pageWidth, rh).fill(COLORS.rowAlt);
        doc.moveTo(leftX, ry + rh).lineTo(leftX + pageWidth, ry + rh).strokeColor(COLORS.border).lineWidth(0.4).stroke();
        doc.font('Helvetica-Bold').fontSize(7.5).fillColor(COLORS.slateText).text(k, leftX + 6, ry + 4, { width: 108 });
        doc.font('Helvetica').fontSize(7.4).fillColor(COLORS.navy).text(vt, leftX + 116, ry + 4, { width: pageWidth - 122 });
        doc.y = ry + rh;
      }

      if (f.missingMetadataChecklist.length > 0) {
        doc.y += 6;
        ensureSpace(32);
        const checklistText = f.missingMetadataChecklist
          .map((item) => `${item.label}: ${item.present ? 'Present' : 'Absent'}${item.present && item.valuePreview ? ` (${item.valuePreview})` : ''}`)
          .join('  |  ');
        doc.font('Helvetica-Bold').fontSize(7.6).fillColor(COLORS.slateText).text('Missing Metadata Checklist: ', leftX, doc.y, { continued: true });
        doc.font('Helvetica').fontSize(7.3).fillColor(COLORS.muted).text(sanitizePdfText(checklistText), { width: pageWidth });
        doc.font('Helvetica-Oblique').fontSize(6.9).fillColor(COLORS.muted).text(sanitizePdfText(f.missingMetadataNote), leftX, doc.y + 3, { width: pageWidth });
      }
      doc.y += 14;
    }

    // === Metadata Sections ===
    const groupW = 72;
    const keyW = 136;
    const originW = 48;
    const valW = pageWidth - groupW - keyW - originW;

    for (const section of sections) {
      if (section.entries.length === 0) continue;
      // Keep raw ExifTool dump bounded in PDF so reports stay readable
      const displayEntries = section.id === 'raw' ? section.entries.slice(0, 80) : section.entries;

      ensureSpace(58);
      const hy = doc.y;
      doc.font('Helvetica-Bold').fontSize(10.5).fillColor(COLORS.navy).text(sanitizePdfText(section.title), leftX, hy);
      doc.font('Helvetica').fontSize(7.8).fillColor(COLORS.muted).text(sanitizePdfText(section.subtitle), leftX, hy + 13);
      doc.moveTo(leftX, hy + 25).lineTo(leftX + pageWidth, hy + 25).strokeColor(COLORS.accent).lineWidth(0.9).stroke();
      doc.y = hy + 30;

      // Map snapshot inside GPS section (never when redacted!)
      if (section.id === 'gps' && includeMap && !hideSensitive && effectiveReport.gps) {
        const mapHeight = 130;
        ensureSpace(mapHeight + 14);
        const my = doc.y;
        if (mapSnapshot) {
          try {
            doc.save();
            doc.rect(leftX, my, pageWidth, mapHeight).clip();
            doc.image(mapSnapshot.buffer, leftX, my - (pageWidth - mapHeight) / 2, { width: pageWidth, height: pageWidth });
            const pinX = leftX + mapSnapshot.pinOffsetX * pageWidth;
            const pinY = my + mapHeight / 2;
            doc.circle(pinX, pinY, 12).fillOpacity(0.22).fill(COLORS.accent).fillOpacity(1);
            doc.circle(pinX, pinY, 5).fill(COLORS.accent);
            doc.circle(pinX, pinY, 2).fill(COLORS.white);
            doc.restore();
            doc.rect(leftX, my, pageWidth, mapHeight).strokeColor(COLORS.border).lineWidth(0.75).stroke();
          } catch {
            drawVectorMapFallback(doc, leftX, my, pageWidth, mapHeight, effectiveReport.gps.latitude, effectiveReport.gps.longitude);
          }
        } else {
          drawVectorMapFallback(doc, leftX, my, pageWidth, mapHeight, effectiveReport.gps.latitude, effectiveReport.gps.longitude);
        }
        doc.y = my + mapHeight + 8;
      }

      displayEntries.forEach((entry, index) => {
        const chosenVal = valueMode === 'raw' ? entry.rawValue ?? entry.value : entry.value;
        const valText = sanitizePdfText(chosenVal);
        const labelText = sanitizePdfText(entry.label);
        const groupText = sanitizePdfText(entry.group ?? section.id.toUpperCase());
        const originText = entry.origin === 'derived' ? 'Derived' : 'Stored';

        doc.font(entry.mono ? 'Courier' : 'Helvetica').fontSize(7.6);
        const vh = doc.heightOfString(valText, { width: valW - 10 });
        doc.font('Helvetica-Bold').fontSize(7.6);
        const lh = doc.heightOfString(labelText, { width: keyW - 8 });
        const rowH = Math.max(17, Math.ceil(Math.max(vh, lh) + 8));

        ensureSpace(rowH + 2);
        const ry = doc.y;
        if (index % 2 === 0) doc.rect(leftX, ry, pageWidth, rowH).fill(COLORS.rowAlt);
        doc.moveTo(leftX, ry + rowH).lineTo(leftX + pageWidth, ry + rowH).strokeColor(COLORS.border).lineWidth(0.4).stroke();

        doc.font('Helvetica').fontSize(7).fillColor(COLORS.muted).text(groupText, leftX + 4, ry + 4.5, { width: groupW - 6, lineBreak: false, ellipsis: true });
        doc.font('Helvetica-Bold').fontSize(7.5).fillColor(COLORS.slateText).text(labelText, leftX + groupW, ry + 4.5, { width: keyW - 6 });
        doc
          .font(entry.mono ? 'Courier' : 'Helvetica')
          .fontSize(7.5)
          .fillColor(valText === '[Redacted for privacy]' ? COLORS.muted : COLORS.navy)
          .text(valText, leftX + groupW + keyW, ry + 4.5, { width: valW - 10 });
        doc
          .font('Helvetica')
          .fontSize(6.8)
          .fillColor(entry.origin === 'derived' ? COLORS.accent : COLORS.muted)
          .text(originText, leftX + groupW + keyW + valW, ry + 5, { width: originW - 4, align: 'right', lineBreak: false });

        doc.y = ry + rowH;
      });

      if (section.id === 'raw' && section.entries.length > 80) {
        doc.font('Helvetica').fontSize(7.2).fillColor(COLORS.muted).text(`Showing first 80 of ${section.entries.length} stored tags. Export JSON or CSV for the complete dump.`, leftX, doc.y + 4);
        doc.y += 12;
      }

      doc.y += 14;
    }

    // === Methodology & Tools Provenance ===
    ensureSpace(70);
    doc.font('Helvetica-Bold').fontSize(10).fillColor(COLORS.navy).text('Methodology & Tool Versions', leftX, doc.y);
    doc.moveTo(leftX, doc.y + 3).lineTo(leftX + pageWidth, doc.y + 3).strokeColor(COLORS.border).lineWidth(0.8).stroke();
    doc.y += 8;
    const toolLines = effectiveReport.tools.map((t) => `${t.name}${t.version ? ` v${t.version}` : ''} — ${t.role}`);
    doc.font('Helvetica').fontSize(7.5).fillColor(COLORS.slateText).text(sanitizePdfText(toolLines.join('\n')), leftX, doc.y, { width: pageWidth, lineGap: 3 });

    // === Page Footers ===
    const range = doc.bufferedPageRange();
    for (let i = range.start; i < range.start + range.count; i += 1) {
      doc.switchToPage(i);
      const fy = doc.page.height - 32;
      doc.moveTo(leftX, fy - 5).lineTo(leftX + pageWidth, fy - 5).strokeColor(COLORS.border).lineWidth(0.5).stroke();
      doc.font('Helvetica').fontSize(7.2).fillColor(COLORS.muted).text(`MetaScope Forensic Report · ${generatedTimestamp}`, leftX, fy, { width: pageWidth - 80, lineBreak: false });
      doc.font('Helvetica').fontSize(7.2).fillColor(COLORS.muted).text(`Page ${i + 1} of ${range.count}`, leftX + pageWidth - 80, fy, { width: 80, align: 'right', lineBreak: false });
    }

    doc.end();
  });
}
