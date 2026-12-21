import {
  Activity,
  FileCode,
  FileSearch,
  Film,
  Music,
  ShieldAlert,
  ShieldCheck,
} from 'lucide-react';
import type {
  AudioForensicsReport,
  CodeProvenanceReport,
  DocumentForensicsExtended,
  VideoForensicsReport,
} from '../types/metadata';

interface MultimodalForensicsPanelProps {
  videoForensics?: VideoForensicsReport | null;
  audioForensics?: AudioForensicsReport | null;
  documentForensics?: DocumentForensicsExtended | null;
  codeProvenance?: CodeProvenanceReport | null;
  hideSensitive: boolean;
}

function fmtNum(v: number | null | undefined, digits = 2): string {
  return typeof v === 'number' && Number.isFinite(v) ? v.toFixed(digits) : '—';
}

function fmtPct(v: number | null | undefined): string {
  return typeof v === 'number' && Number.isFinite(v) ? `${(v * 100).toFixed(1)}%` : '—';
}

export function MultimodalForensicsPanel({
  videoForensics,
  audioForensics,
  documentForensics,
  codeProvenance,
  hideSensitive,
}: MultimodalForensicsPanelProps) {
  if (!videoForensics && !audioForensics && !documentForensics && !codeProvenance) {
    return null;
  }

  return (
    <div className="space-y-4">
      {/* === Video Multi-Frame Timeline & A/V Sync === */}
      {videoForensics && (
        <section
          aria-label="Video multi-frame forensic analysis"
          className="rounded-xl border border-[#E2E7EF] bg-white p-4 sm:p-5 dark:border-[#1F2837] dark:bg-[#10151E]"
        >
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h3 className="flex items-center gap-2 font-display text-sm font-semibold text-[#0F172A] dark:text-[#F1F5F9]">
                <Film className="h-4 w-4 text-[#1D4ED8] dark:text-[#60A5FA]" aria-hidden="true" />
                <span>Video Multi-Frame &amp; Temporal Forensics</span>
              </h3>
              <p className="mt-1 font-mono text-[11px] text-[#475569] tabular dark:text-[#94A3B8]">
                {videoForensics.framesAnalyzed} frames analyzed · {videoForensics.sceneChangesDetected} scene cut(s) ·{' '}
                {videoForensics.samplingStrategy === 'adaptive_scene_and_uniform' ? 'adaptive sampling' : 'uniform sampling'} ·{' '}
                A/V sync: {videoForensics.avSync.status.replace('_', ' ')}
              </p>
            </div>
            <span className="font-mono text-[11px] text-[#475569] dark:text-[#94A3B8]">
              {videoForensics.temporalConsistency.assessment.replace('_', ' ')}
            </span>
          </div>

          {/* Inline SVG Per-Frame Probability Chart */}
          {videoForensics.frames.length > 0 && (
            <div className="mt-4 rounded-lg border border-[#E2E7EF] bg-[#F8FAFC] p-3 dark:border-[#1F2837] dark:bg-[#0B1018]">
              <div className="mb-2 flex flex-wrap items-center justify-between gap-2 font-mono text-[10px] text-[#64748B] dark:text-[#94A3B8]">
                <span>
                  {videoForensics.modelAvailable
                    ? 'Per-frame AI probability (shaded band = 35–65% inconclusive)'
                    : 'Per-frame noise residual (ONNX classifier unavailable)'}
                </span>
                <span>0% — 100%</span>
              </div>
              <svg
                viewBox="0 0 600 130"
                className="h-32 w-full"
                role="img"
                aria-label="Per-frame video analysis chart"
              >
                {videoForensics.modelAvailable && (
                  <rect x="36" y="38" width="548" height="30" fill="#F59E0B" opacity="0.16" />
                )}
                <line x1="36" y1="108" x2="584" y2="108" stroke="currentColor" className="text-[#CBD5E1] dark:text-[#2A3446]" />
                {videoForensics.frames.map((f, i) => {
                  const n = videoForensics.frames.length;
                  const slot = 548 / Math.max(1, n);
                  const barW = Math.min(40, Math.max(10, slot * 0.6));
                  const cx = 36 + slot * i + slot / 2;
                  const val = videoForensics.modelAvailable
                    ? Math.max(0, Math.min(1, f.aiProbability ?? 0))
                    : Math.max(0, Math.min(1, (f.noiseResidualStd ?? 0) / 40));
                  const barH = Math.max(3, val * 92);
                  const fill = !videoForensics.modelAvailable
                    ? '#3B82F6'
                    : (f.aiProbability ?? 0) > 0.65
                      ? '#E11D48'
                      : (f.aiProbability ?? 0) >= 0.35
                        ? '#D97706'
                        : '#64748B';
                  return (
                    <g key={`${f.frameIndex}-${f.timestampSec}`}>
                      <rect x={cx - barW / 2} y={108 - barH} width={barW} height={barH} rx="2" fill={fill} opacity="0.88" />
                      {f.reason === 'scene_change' && (
                        <circle cx={cx} cy={10} r="3" fill="#1D4ED8" />
                      )}
                      <text
                        x={cx}
                        y={122}
                        textAnchor="middle"
                        className="fill-[#64748B] font-mono text-[9px] dark:fill-[#94A3B8]"
                      >
                        {f.timestampSec.toFixed(1)}s
                      </text>
                    </g>
                  );
                })}
              </svg>
            </div>
          )}

          {/* Suspicious Intervals */}
          {videoForensics.suspiciousIntervals.length > 0 && (
            <div className="mt-3 rounded-lg border border-amber-300 bg-amber-50/70 p-3 text-xs text-amber-950 dark:border-amber-800/60 dark:bg-amber-950/30 dark:text-amber-100">
              <p className="font-semibold">Flagged intervals (review frames individually)</p>
              <ul className="mt-1 space-y-1 font-mono text-[11px] tabular">
                {videoForensics.suspiciousIntervals.map((iv) => (
                  <li key={`${iv.startSec}-${iv.endSec}`}>
                    {iv.startSec.toFixed(1)}s – {iv.endSec.toFixed(1)}s · peak {fmtPct(iv.peakProbability)} · {iv.reason}
                  </li>
                ))}
              </ul>
            </div>
          )}

          {/* Frame-level table */}
          {videoForensics.frames.length > 0 && (
            <div className="mt-3 overflow-x-auto rounded-lg border border-[#E2E7EF] dark:border-[#1F2837]">
              <table className="w-full text-left font-mono text-[11px] tabular">
                <thead className="bg-[#F8FAFC] text-[#64748B] dark:bg-[#0B1018] dark:text-[#94A3B8]">
                  <tr>
                    <th className="px-2.5 py-1.5 font-medium">Time</th>
                    <th className="px-2.5 py-1.5 font-medium">Sample</th>
                    <th className="px-2.5 py-1.5 font-medium">AI Prob</th>
                    <th className="px-2.5 py-1.5 font-medium">Luma</th>
                    <th className="px-2.5 py-1.5 font-medium">Noise σ</th>
                    <th className="px-2.5 py-1.5 font-medium">Sharpness</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#EEF2F6] text-[#334155] dark:divide-[#192130] dark:text-[#CBD5E1]">
                  {videoForensics.frames.map((f) => (
                    <tr key={`${f.frameIndex}-${f.timestampSec}`}>
                      <td className="px-2.5 py-1.5">{f.timestampSec.toFixed(2)}s</td>
                      <td className="px-2.5 py-1.5">{f.reason === 'scene_change' ? 'scene cut' : 'uniform'}</td>
                      <td className="px-2.5 py-1.5">{fmtPct(f.aiProbability)}</td>
                      <td className="px-2.5 py-1.5">{fmtNum(f.meanLuma, 1)}</td>
                      <td className="px-2.5 py-1.5">{fmtNum(f.noiseResidualStd, 2)}</td>
                      <td className="px-2.5 py-1.5">{fmtNum(f.sharpnessScore, 1)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          <div className="mt-3 grid grid-cols-1 gap-2 text-xs text-[#475569] sm:grid-cols-2 dark:text-[#94A3B8]">
            <p><strong className="text-[#0F172A] dark:text-[#F1F5F9]">Temporal:</strong> {videoForensics.temporalConsistency.note}</p>
            <p><strong className="text-[#0F172A] dark:text-[#F1F5F9]">A/V Sync:</strong> {videoForensics.avSync.note}</p>
          </div>
        </section>
      )}

      {/* === Audio Multi-Segment Spectral & Codec Forensics === */}
      {audioForensics && (
        <section
          aria-label="Audio multi-segment forensic analysis"
          className="rounded-xl border border-[#E2E7EF] bg-white p-4 sm:p-5 dark:border-[#1F2837] dark:bg-[#10151E]"
        >
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h3 className="flex items-center gap-2 font-display text-sm font-semibold text-[#0F172A] dark:text-[#F1F5F9]">
                <Music className="h-4 w-4 text-[#1D4ED8] dark:text-[#60A5FA]" aria-hidden="true" />
                <span>Audio Spectral &amp; Multi-Segment Forensics</span>
              </h3>
              <p className="mt-1 font-mono text-[11px] text-[#475569] tabular dark:text-[#94A3B8]">
                {audioForensics.segmentsAnalyzed} segment(s) at {audioForensics.sampleRateAnalyzedHz / 1000} kHz ·{' '}
                profile: {audioForensics.acousticSummary.profile.replace('_', ' ')} ·{' '}
                neural speech/voice-clone model: unsupported
              </p>
            </div>
          </div>

          <div className="mt-3 grid grid-cols-2 gap-2 font-mono text-xs tabular sm:grid-cols-4">
            <div className="rounded-lg border border-[#E2E7EF] bg-[#F8FAFC] px-3 py-2 dark:border-[#1F2837] dark:bg-[#0B1018]">
              <p className="text-[10px] text-[#64748B] dark:text-[#94A3B8]">Effective Bandwidth</p>
              <p className="mt-0.5 font-semibold text-[#0F172A] dark:text-[#F1F5F9]">
                {audioForensics.acousticSummary.effectiveBandwidthHz ? `${Math.round(audioForensics.acousticSummary.effectiveBandwidthHz)} Hz` : '—'}
              </p>
            </div>
            <div className="rounded-lg border border-[#E2E7EF] bg-[#F8FAFC] px-3 py-2 dark:border-[#1F2837] dark:bg-[#0B1018]">
              <p className="text-[10px] text-[#64748B] dark:text-[#94A3B8]">Spectral Centroid</p>
              <p className="mt-0.5 font-semibold text-[#0F172A] dark:text-[#F1F5F9]">
                {audioForensics.acousticSummary.meanSpectralCentroidHz ? `${Math.round(audioForensics.acousticSummary.meanSpectralCentroidHz)} Hz` : '—'}
              </p>
            </div>
            <div className="rounded-lg border border-[#E2E7EF] bg-[#F8FAFC] px-3 py-2 dark:border-[#1F2837] dark:bg-[#0B1018]">
              <p className="text-[10px] text-[#64748B] dark:text-[#94A3B8]">Dynamic Range</p>
              <p className="mt-0.5 font-semibold text-[#0F172A] dark:text-[#F1F5F9]">
                {audioForensics.acousticSummary.dynamicRangeDb !== null ? `${audioForensics.acousticSummary.dynamicRangeDb.toFixed(1)} dB` : '—'}
              </p>
            </div>
            <div className="rounded-lg border border-[#E2E7EF] bg-[#F8FAFC] px-3 py-2 dark:border-[#1F2837] dark:bg-[#0B1018]">
              <p className="text-[10px] text-[#64748B] dark:text-[#94A3B8]">Max Centroid Jump</p>
              <p className="mt-0.5 font-semibold text-[#0F172A] dark:text-[#F1F5F9]">
                {audioForensics.acousticSummary.maxSpliceDiscontinuity !== null ? `${Math.round(audioForensics.acousticSummary.maxSpliceDiscontinuity)} Hz` : '—'}
              </p>
            </div>
          </div>

          {audioForensics.segments.length > 0 && (
            <div className="mt-3 rounded-lg border border-[#E2E7EF] bg-[#F8FAFC] p-3 dark:border-[#1F2837] dark:bg-[#0B1018]">
              <div className="mb-1 flex items-center justify-between font-mono text-[10px] text-[#64748B] dark:text-[#94A3B8]">
                <span>Segment spectral centroid (Hz) across timeline</span>
                <span>0 – 8 kHz</span>
              </div>
              <svg viewBox="0 0 600 100" className="h-24 w-full" role="img" aria-label="Audio segment centroid chart">
                <line x1="20" y1="82" x2="580" y2="82" stroke="currentColor" className="text-[#CBD5E1] dark:text-[#2A3446]" />
                {audioForensics.segments.map((s, idx) => {
                  const slot = 560 / Math.max(1, audioForensics.segments.length);
                  const w = Math.min(48, Math.max(14, slot * 0.6));
                  const cx = 20 + slot * idx + slot / 2;
                  const h = Math.max(4, Math.min(1, s.spectralCentroidHz / 8000) * 68);
                  return (
                    <g key={s.segmentIndex}>
                      <rect x={cx - w / 2} y={82 - h} width={w} height={h} rx="2" fill="#1D4ED8" opacity="0.82" />
                      <text x={cx} y={95} textAnchor="middle" className="fill-[#64748B] font-mono text-[9px] dark:fill-[#94A3B8]">
                        {s.startSec.toFixed(1)}s
                      </text>
                    </g>
                  );
                })}
              </svg>
            </div>
          )}

          <p className="mt-3 text-xs leading-relaxed text-[#475569] dark:text-[#94A3B8]">
            {audioForensics.acousticSummary.compressionCue} {audioForensics.neuralClassification.note}
          </p>
        </section>
      )}

      {/* === Document Embedded-Image Scan & Structure Forensics === */}
      {documentForensics && (
        <section
          aria-label="Document embedded media and structural forensics"
          className="rounded-xl border border-[#E2E7EF] bg-white p-4 sm:p-5 dark:border-[#1F2837] dark:bg-[#10151E]"
        >
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div>
              <h3 className="flex items-center gap-2 font-display text-sm font-semibold text-[#0F172A] dark:text-[#F1F5F9]">
                <FileSearch className="h-4 w-4 text-[#1D4ED8] dark:text-[#60A5FA]" aria-hidden="true" />
                <span>Document Embedded Media &amp; Structure Forensics</span>
              </h3>
              <p className="mt-1 font-mono text-[11px] text-[#475569] tabular dark:text-[#94A3B8]">
                {documentForensics.embeddedImagesScanned}/{documentForensics.embeddedImagesFound} embedded image(s) scanned ·{' '}
                {documentForensics.structure.fontCount} font(s) · {documentForensics.structure.externalLinksCount} external link(s) ·{' '}
                OCR: {documentForensics.ocr.status.replace(/_/g, ' ')}
              </p>
            </div>
          </div>

          {documentForensics.embeddedImages.length > 0 && (
            <div className="mt-3 overflow-x-auto rounded-lg border border-[#E2E7EF] dark:border-[#1F2837]">
              <table className="w-full text-left font-mono text-[11px] tabular">
                <thead className="bg-[#F8FAFC] text-[#64748B] dark:bg-[#0B1018] dark:text-[#94A3B8]">
                  <tr>
                    <th className="px-2.5 py-1.5 font-medium">Embedded Image</th>
                    <th className="px-2.5 py-1.5 font-medium">C2PA</th>
                    <th className="px-2.5 py-1.5 font-medium">ONNX Prob</th>
                    <th className="px-2.5 py-1.5 font-medium">Edit Index</th>
                    <th className="px-2.5 py-1.5 font-medium">Watermark</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#EEF2F6] text-[#334155] dark:divide-[#192130] dark:text-[#CBD5E1]">
                  {documentForensics.embeddedImages.map((im) => (
                    <tr key={im.entryName}>
                      <td className="px-2.5 py-1.5">{hideSensitive ? 'embedded-image [redacted]' : im.entryName}</td>
                      <td className="px-2.5 py-1.5">
                        {im.c2paStatus === 'verified' ? (
                          <span className="inline-flex items-center gap-1">
                            {im.c2paIsAiDeclared ? (
                              <ShieldAlert className="h-3.5 w-3.5 text-rose-600" aria-hidden="true" />
                            ) : (
                              <ShieldCheck className="h-3.5 w-3.5 text-sky-600" aria-hidden="true" />
                            )}
                            verified
                          </span>
                        ) : (
                          im.c2paStatus
                        )}
                      </td>
                      <td className="px-2.5 py-1.5">{fmtPct(im.calibratedProbability)}</td>
                      <td className="px-2.5 py-1.5">{im.pixelAnomalyScore !== null ? `${im.pixelAnomalyScore}/100` : '—'}</td>
                      <td className="px-2.5 py-1.5">{im.watermarkStatus}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {documentForensics.structure.xmlAnomalies.length > 0 && (
            <ul className="mt-3 space-y-1 text-xs text-amber-800 dark:text-amber-300">
              {documentForensics.structure.xmlAnomalies.map((a) => (
                <li key={a}>• {a}</li>
              ))}
            </ul>
          )}

          <p className="mt-3 text-xs leading-relaxed text-[#475569] dark:text-[#94A3B8]">
            {documentForensics.textAiDetection.note} {documentForensics.ocr.note}
          </p>
        </section>
      )}

      {/* === Source Code Explicit Provenance & Generation Markers === */}
      {codeProvenance && (
        <section
          aria-label="Source code provenance analysis"
          className="rounded-xl border border-[#E2E7EF] bg-white p-4 sm:p-5 dark:border-[#1F2837] dark:bg-[#10151E]"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="flex items-center gap-2 font-display text-sm font-semibold text-[#0F172A] dark:text-[#F1F5F9]">
              <FileCode className="h-4 w-4 text-[#1D4ED8] dark:text-[#60A5FA]" aria-hidden="true" />
              <span>Source Code Provenance &amp; Generation Signatures</span>
            </h3>
            <span className="font-mono text-[11px] text-[#475569] tabular dark:text-[#94A3B8]">
              {codeProvenance.findings.length} finding(s)
            </span>
          </div>

          {codeProvenance.findings.length === 0 ? (
            <p className="mt-2.5 flex items-center gap-2 text-xs text-[#475569] dark:text-[#94A3B8]">
              <Activity className="h-4 w-4 shrink-0 opacity-60" aria-hidden="true" />
              <span>No explicit generator headers, AI attribution notices, or git trailers found.</span>
            </p>
          ) : (
            <ul className="mt-3 divide-y divide-[#EEF2F6] dark:divide-[#192130]">
              {codeProvenance.findings.map((f) => (
                <li key={f.id} className="py-2.5 first:pt-0 last:pb-0">
                  <p className="text-xs font-semibold text-[#0F172A] dark:text-[#F1F5F9]">
                    {f.label}
                    {f.line ? <span className="ml-2 font-mono text-[10px] font-normal text-[#64748B]">line {f.line}</span> : null}
                  </p>
                  <p className="mt-0.5 text-xs text-[#475569] dark:text-[#94A3B8]">{f.detail}</p>
                  {!hideSensitive && (
                    <p className="mt-1 truncate font-mono text-[11px] text-[#64748B] dark:text-[#7C8CA4]">{f.evidence}</p>
                  )}
                </li>
              ))}
            </ul>
          )}

          <p className="mt-3 text-[11px] leading-relaxed text-[#64748B] dark:text-[#94A3B8]">
            {codeProvenance.styleNotice}
          </p>
        </section>
      )}
    </div>
  );
}
