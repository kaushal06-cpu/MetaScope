import {
  AlertTriangle,
  BookOpen,
  Bot,
  Camera,
  CheckCircle2,
  Cpu,
  FileSearch,
  HelpCircle,
  Info,
  KeyRound,
  ScanLine,
  ShieldAlert,
  ShieldCheck,
  ShieldX,
  XCircle,
} from 'lucide-react';
import type {
  AiDetectionReport,
  AudioForensicsReport,
  CodeProvenanceReport,
  DocumentForensicsExtended,
  FinalVerdictState,
  PixelAnalysisReport,
  VideoForensicsReport,
} from '../types/metadata';
import { MultimodalForensicsPanel } from './MultimodalForensicsPanel';

interface AiDetectionPanelProps {
  report: AiDetectionReport;
  pixelAnalysis?: PixelAnalysisReport | null;
  videoForensics?: VideoForensicsReport | null;
  audioForensics?: AudioForensicsReport | null;
  documentForensics?: DocumentForensicsExtended | null;
  codeProvenance?: CodeProvenanceReport | null;
  hideSensitive: boolean;
}

const FINAL_VERDICT_PALETTE: Record<
  FinalVerdictState,
  {
    wrap: string;
    badge: string;
    title: string;
    sub: string;
    icon: React.ReactNode;
  }
> = {
  ai_verified_provenance: {
    wrap: 'border-rose-200 bg-rose-50/75 dark:border-rose-900/60 dark:bg-rose-950/30',
    badge: 'bg-rose-100 text-rose-800 dark:bg-rose-950/80 dark:text-rose-300',
    title: 'text-rose-950 dark:text-rose-100',
    sub: 'text-rose-800 dark:text-rose-300/90',
    icon: <ShieldAlert className="h-6 w-6 text-rose-600 dark:text-rose-400" aria-hidden="true" />,
  },
  likely_ai_classifier: {
    wrap: 'border-amber-300 bg-amber-50/80 dark:border-amber-800/70 dark:bg-amber-950/35',
    badge: 'bg-amber-100 text-amber-900 dark:bg-amber-950/80 dark:text-amber-200',
    title: 'text-amber-950 dark:text-amber-100',
    sub: 'text-amber-900 dark:text-amber-300/90',
    icon: <Bot className="h-6 w-6 text-amber-600 dark:text-amber-400" aria-hidden="true" />,
  },
  inconclusive: {
    wrap: 'border-amber-200 bg-amber-50/60 dark:border-amber-900/60 dark:bg-amber-950/25',
    badge: 'bg-amber-100 text-amber-900 dark:bg-amber-950/80 dark:text-amber-200',
    title: 'text-amber-950 dark:text-amber-100',
    sub: 'text-amber-900 dark:text-amber-300/90',
    icon: <AlertTriangle className="h-6 w-6 text-amber-600 dark:text-amber-400" aria-hidden="true" />,
  },
  ai_manipulated: {
    wrap: 'border-rose-200 bg-rose-50/65 dark:border-rose-900/60 dark:bg-rose-950/25',
    badge: 'bg-rose-100 text-rose-800 dark:bg-rose-950/80 dark:text-rose-300',
    title: 'text-rose-950 dark:text-rose-100',
    sub: 'text-rose-800 dark:text-rose-300/90',
    icon: <ShieldAlert className="h-6 w-6 text-rose-600 dark:text-rose-400" aria-hidden="true" />,
  },
  human_origin_evidence: {
    wrap: 'border-sky-200 bg-sky-50/70 dark:border-sky-900/60 dark:bg-sky-950/25',
    badge: 'bg-sky-100 text-sky-900 dark:bg-sky-950/80 dark:text-sky-200',
    title: 'text-sky-950 dark:text-sky-100',
    sub: 'text-sky-800 dark:text-sky-300/90',
    icon: <ShieldCheck className="h-6 w-6 text-sky-600 dark:text-sky-400" aria-hidden="true" />,
  },
  unsupported: {
    wrap: 'border-[#CBD5E1] bg-[#F8FAFC] dark:border-[#334155] dark:bg-[#111722]',
    badge: 'bg-slate-200 text-slate-700 dark:bg-slate-800 dark:text-slate-300',
    title: 'text-[#0F172A] dark:text-[#F1F5F9]',
    sub: 'text-[#475569] dark:text-[#94A3B8]',
    icon: <Info className="h-6 w-6 text-[#64748B] dark:text-[#94A3B8]" aria-hidden="true" />,
  },
  // Neutral grey only — NEVER green/"safe" for "No AI evidence found"
  no_ai_evidence: {
    wrap: 'border-[#CBD5E1] bg-[#F1F5F9] dark:border-[#334155] dark:bg-[#141B26]',
    badge: 'bg-slate-200 text-slate-800 dark:bg-slate-800 dark:text-slate-200',
    title: 'text-[#0F172A] dark:text-[#F1F5F9]',
    sub: 'text-[#475569] dark:text-[#94A3B8]',
    icon: <HelpCircle className="h-6 w-6 text-[#64748B] dark:text-[#94A3B8]" aria-hidden="true" />,
  },
};

function formatPct(p: number | null | undefined): string {
  if (typeof p !== 'number' || !Number.isFinite(p)) return '—';
  return `${(p * 100).toFixed(1)}%`;
}

export function AiDetectionPanel({
  report,
  pixelAnalysis,
  videoForensics,
  audioForensics,
  documentForensics,
  codeProvenance,
  hideSensitive,
}: AiDetectionPanelProps) {
  const layers = report.layers;
  const finalVerdict: FinalVerdictState = layers?.finalVerdict ?? (
    report.verdict === 'ai_markers_found' || report.verdict === 'conflicting_signals'
      ? 'inconclusive'
      : 'no_ai_evidence'
  );
  const palette = FINAL_VERDICT_PALETTE[finalVerdict];
  const finalTitleRaw = layers?.finalVerdictLabel ?? report.verdictLabel ?? (
    finalVerdict === 'inconclusive'
      ? 'Inconclusive'
      : 'No AI evidence found (this is NOT proof of authenticity)'
  );
  const finalTitle =
    hideSensitive && report.detectedTool
      ? finalTitleRaw.replace(report.detectedTool, 'Detected Tool')
      : finalTitleRaw;
  const finalConfidence = layers?.confidence ?? report.confidence;
  const metadataSubResultLabel = report.metadataVerdictLabel
    ? hideSensitive && report.detectedTool
      ? report.metadataVerdictLabel.replace(report.detectedTool, 'Detected Tool')
      : report.metadataVerdictLabel
    : null;

  const aiSignals = report.signals.filter((s) => s.direction === 'ai');
  const humanSignals = report.signals.filter((s) => s.direction === 'human');
  const neutralSignals = report.signals.filter((s) => s.direction === 'neutral');
  const infoMentions = report.signals.filter((s) => s.category === 'text_mention' || s.category === 'raw_bytes');

  const content = layers?.contentAnalysis;
  const crypto = layers?.cryptoProvenance;
  const prov = layers?.provenance;

  const calProb = content?.calibratedProbability ?? null;
  const uncertainLow = content?.uncertainBand?.[0] ?? 0.35;
  const uncertainHigh = content?.uncertainBand?.[1] ?? 0.65;

  return (
    <div className="space-y-4">
      {/* Top 4-State Final Verdict Banner (neutral grey for no_ai_evidence — never green) */}
      <section aria-label="Final AI detection verdict" className={`rounded-xl border p-4 sm:p-6 ${palette.wrap}`}>
        <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between sm:gap-5">
          <div className="flex items-start gap-3.5">
            <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-white/80 shadow-xs dark:bg-[#0B1018]/70">
              {palette.icon}
            </div>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 font-mono text-[11px] text-[#475569] dark:text-[#94A3B8]">
                <span className="font-semibold text-[#334155] dark:text-[#CBD5E1]">
                  7-State Evidence Fusion
                </span>
                <span aria-hidden="true">·</span>
                <span>{finalConfidence} confidence</span>
                {layers?.evidenceFusion && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span>strength: {layers.evidenceFusion.evidenceStrength.replace('_', ' ')}</span>
                    <span aria-hidden="true">·</span>
                    <span>provenance: {layers.evidenceFusion.provenanceStatus.replace(/_/g, ' ')}</span>
                  </>
                )}
                {layers?.hasConflict && (
                  <span className="rounded bg-amber-200 px-1.5 py-0.5 text-[10px] font-semibold text-amber-950 dark:bg-amber-900/70 dark:text-amber-100">
                    Conflicting signals
                  </span>
                )}
              </div>
              <h2 className={`mt-1.5 font-display text-lg font-bold tracking-tight sm:text-xl ${palette.title}`}>
                {finalTitle}
              </h2>
              <p className={`mt-1.5 max-w-2xl text-xs leading-relaxed ${palette.sub}`}>
                {hideSensitive
                  ? 'Detailed generator, issuer, or hardware traces are masked while privacy redaction mode is enabled.'
                  : layers?.limitsNote ?? report.summary}
              </p>
              <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1 font-mono text-[11px] text-[#475569] tabular dark:text-[#94A3B8]">
                <span>Scope: {report.analyzedScope}</span>
                {crypto && (
                  <span>
                    C2PA: <strong className="font-semibold">{crypto.label}</strong>
                    {crypto.trustListDate ? ` (list ${crypto.trustListDate})` : ''}
                  </span>
                )}
              </div>
            </div>
          </div>

          {/* Advisory Metadata Evidence Score (NOT an AI probability) */}
          <div
            title={report.scoreTooltip}
            className="flex shrink-0 items-center justify-between gap-3 rounded-xl border border-black/10 bg-white/85 px-4 py-2.5 sm:block sm:min-w-[164px] sm:py-3 sm:text-center dark:border-white/10 dark:bg-[#0B1018]/80"
          >
            <p className="flex items-center justify-center gap-1 text-[10px] font-semibold uppercase tracking-wider text-[#64748B] dark:text-[#94A3B8]">
              <span>{report.scoreLabel}</span>
              <Info className="h-3 w-3 opacity-70" aria-hidden="true" />
            </p>
            <p className={`font-display text-2xl font-bold tabular sm:mt-0.5 sm:text-3xl ${palette.title}`}>
              {report.score === null ? '—' : report.score}
              {report.score !== null && (
                <span className="text-sm font-medium opacity-60">/100</span>
              )}
            </p>
            <p className="hidden text-[10px] text-[#64748B] sm:mt-0.5 sm:block dark:text-[#94A3B8]">
              Not AI probability
            </p>
          </div>
        </div>

        {/* Explicit Conflicting Signals Callout */}
        {layers?.hasConflict && layers.conflictDetails.length > 0 && (
          <div className="mt-4 rounded-lg border border-amber-300 bg-amber-100/70 p-3 text-xs text-amber-950 dark:border-amber-700/70 dark:bg-amber-950/50 dark:text-amber-100">
            <p className="flex items-center gap-1.5 font-semibold">
              <AlertTriangle className="h-4 w-4 shrink-0 text-amber-700 dark:text-amber-400" aria-hidden="true" />
              <span>Conflicting signals — review both sides</span>
            </p>
            <ul className="mt-1.5 space-y-1 text-[11px] leading-relaxed">
              {(hideSensitive ? ['Details redacted while privacy mode is enabled.'] : layers.conflictDetails).map((detail) => (
                <li key={detail}>• {detail}</li>
              ))}
            </ul>
          </div>
        )}

        {/* Evidence List for Final Verdict */}
        {layers && layers.evidence.length > 0 && !hideSensitive && (
          <div className="mt-4 border-t border-black/10 pt-3 dark:border-white/10">
            <p className="text-[10px] font-semibold uppercase tracking-wider text-[#475569] dark:text-[#94A3B8]">
              Verdict Evidence Summary
            </p>
            <ul className="mt-1.5 space-y-1 text-xs text-[#334155] dark:text-[#CBD5E1]">
              {layers.evidence.map((item) => (
                <li key={item}>• {item}</li>
              ))}
            </ul>
          </div>
        )}
      </section>

      {/* Three Independent Layers Grid */}
      {layers && (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
          {/* Layer A: Provenance Metadata */}
          <section
            aria-label="Layer A provenance metadata"
            className="flex flex-col rounded-xl border border-[#E2E7EF] bg-white p-4 dark:border-[#1F2837] dark:bg-[#10151E]"
          >
            <div className="flex flex-col items-start gap-2">
              <h3 className="flex items-center gap-2 font-display text-xs font-semibold uppercase tracking-wide text-[#0F172A] dark:text-[#F1F5F9]">
                <FileSearch className="h-4 w-4 shrink-0 text-sky-600 dark:text-sky-400" aria-hidden="true" />
                <span>Layer A · Provenance</span>
              </h3>
              <span
                className={`whitespace-nowrap rounded px-2 py-0.5 font-mono text-[10px] font-semibold ${
                  prov?.status === 'ai_markers_found'
                    ? 'bg-rose-100 text-rose-800 dark:bg-rose-950/70 dark:text-rose-300'
                    : 'bg-slate-200 text-slate-700 dark:bg-slate-800 dark:text-slate-300'
                }`}
              >
                {prov?.label ?? 'None found'}
              </span>
            </div>
            <p className="mt-2.5 text-xs leading-relaxed text-[#475569] dark:text-[#94A3B8]">
              {hideSensitive
                ? 'Authoritative metadata evidence is masked in privacy mode.'
                : prov?.note}
            </p>
            {metadataSubResultLabel && (
              <p className="mt-2 rounded bg-[#F8FAFC] px-2 py-1 font-mono text-[10px] text-[#334155] dark:bg-[#0B1018] dark:text-[#CBD5E1]">
                Sub-result: <strong>{metadataSubResultLabel}</strong>
              </p>
            )}
            <div className="mt-3 grid grid-cols-3 gap-1.5 text-center font-mono text-[11px]">
              <div className="rounded-lg bg-[#F8FAFC] p-2 dark:bg-[#0B1018]">
                <p className="text-[9px] uppercase text-[#64748B]">AI</p>
                <p className="font-semibold text-rose-700 dark:text-rose-400">{aiSignals.length}</p>
              </div>
              <div className="rounded-lg bg-[#F8FAFC] p-2 dark:bg-[#0B1018]">
                <p className="text-[9px] uppercase text-[#64748B]">Camera*</p>
                <p className="font-semibold text-sky-700 dark:text-sky-400">{humanSignals.length}</p>
              </div>
              <div className="rounded-lg bg-[#F8FAFC] p-2 dark:bg-[#0B1018]">
                <p className="text-[9px] uppercase text-[#64748B]">Info</p>
                <p className="font-semibold text-slate-700 dark:text-slate-300">{infoMentions.length}</p>
              </div>
            </div>
            <p className="mt-auto pt-2 text-[10px] text-[#64748B] dark:text-[#7C8CA4]">
              *Camera EXIF is unverified &amp; advisory only. {infoMentions.length} free-text/body/raw-byte mention(s) shown separately below (weight = 0).
            </p>
          </section>

          {/* Layer B: Cryptographic Provenance (C2PA) */}
          <section
            aria-label="Layer B cryptographic C2PA provenance"
            className="flex flex-col rounded-xl border border-[#E2E7EF] bg-white p-4 dark:border-[#1F2837] dark:bg-[#10151E]"
          >
            <div className="flex flex-col items-start gap-2">
              <h3 className="flex items-center gap-2 font-display text-xs font-semibold uppercase tracking-wide text-[#0F172A] dark:text-[#F1F5F9]">
                {crypto?.status === 'verified' ? (
                  <ShieldCheck className="h-4 w-4 shrink-0 text-sky-600 dark:text-sky-400" aria-hidden="true" />
                ) : crypto?.status === 'present_invalid_or_untrusted' ? (
                  <ShieldX className="h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" aria-hidden="true" />
                ) : (
                  <KeyRound className="h-4 w-4 shrink-0 text-[#64748B] dark:text-[#94A3B8]" aria-hidden="true" />
                )}
                <span>Layer B · C2PA Crypto</span>
              </h3>
              <span
                className={`whitespace-nowrap rounded px-2 py-0.5 font-mono text-[10px] font-semibold ${
                  crypto?.status === 'verified'
                    ? 'bg-sky-100 text-sky-900 dark:bg-sky-950/70 dark:text-sky-200'
                    : crypto?.status === 'present_invalid_or_untrusted'
                      ? 'bg-amber-100 text-amber-900 dark:bg-amber-950/70 dark:text-amber-200'
                      : 'bg-slate-200 text-slate-700 dark:bg-slate-800 dark:text-slate-300'
                }`}
              >
                {crypto?.label ?? 'absent'}
              </span>
            </div>
            <p className="mt-2.5 text-xs leading-relaxed text-[#475569] dark:text-[#94A3B8]">
              {hideSensitive && crypto?.status !== 'absent'
                ? 'C2PA signer details are masked in privacy mode.'
                : crypto?.note}
            </p>
            <dl className="mt-3 space-y-1.5 font-mono text-[10px] text-[#334155] dark:text-[#CBD5E1]">
              <div className="rounded bg-[#F8FAFC] px-2 py-1 dark:bg-[#0B1018]">
                <dt className="text-[9px] uppercase text-[#64748B]">Checks</dt>
                <dd className="mt-0.5">
                  {crypto?.signatureValid ? 'sig ok' : 'no/bad sig'} ·{' '}
                  {crypto?.hashesMatch ? 'hash ok' : 'no/bad hash'} ·{' '}
                  {crypto?.trustedIssuer ? 'trusted CA' : 'untrusted/none'}
                </dd>
              </div>
              {crypto?.issuer && !hideSensitive && (
                <div className="rounded bg-[#F8FAFC] px-2 py-1 dark:bg-[#0B1018]">
                  <dt className="text-[9px] uppercase text-[#64748B]">Issuer</dt>
                  <dd className="mt-0.5 truncate">{crypto.issuer}</dd>
                </div>
              )}
              {crypto?.claimGenerator && !hideSensitive && (
                <div className="rounded bg-[#F8FAFC] px-2 py-1 dark:bg-[#0B1018]">
                  <dt className="text-[9px] uppercase text-[#64748B]">Claim Generator</dt>
                  <dd className="mt-0.5 truncate" title={crypto.claimGenerator}>{crypto.claimGenerator}</dd>
                </div>
              )}
              {crypto && crypto.failureCodes.length > 0 && (
                <div className="rounded bg-amber-50 px-2 py-1 text-amber-800 dark:bg-amber-950/40 dark:text-amber-300">
                  <dt className="text-[9px] uppercase">Failures</dt>
                  <dd className="mt-0.5 break-all">{crypto.failureCodes.join(', ')}</dd>
                </div>
              )}
            </dl>
            <p className="mt-auto pt-2 text-[10px] text-[#64748B] dark:text-[#7C8CA4]">
              {crypto?.onlineChecksEnabled
                ? `Verified against bundled C2PA trust list${crypto?.trustListDate ? ` (${crypto.trustListDate})` : ''}. Online OCSP & remote manifests enabled.`
                : `Offline verification against bundled C2PA trust list${crypto?.trustListDate ? ` (${crypto.trustListDate})` : ''}. Online OCSP disabled.`}
            </p>
          </section>

          {/* Layer C: Content Analysis (Classifier + Watermark) */}
          <section
            aria-label="Layer C content analysis"
            className="flex flex-col rounded-xl border border-[#E2E7EF] bg-white p-4 dark:border-[#1F2837] dark:bg-[#10151E]"
          >
            <div className="flex flex-col items-start gap-2">
              <h3 className="flex items-center gap-2 font-display text-xs font-semibold uppercase tracking-wide text-[#0F172A] dark:text-[#F1F5F9]">
                <Cpu className="h-4 w-4 shrink-0 text-[#1D4ED8] dark:text-[#60A5FA]" aria-hidden="true" />
                <span>Layer C · Content</span>
              </h3>
              <span
                className={`whitespace-nowrap rounded px-2 py-0.5 font-mono text-[10px] font-semibold ${
                  content?.advisoryOnly && content.band === 'likely_ai'
                    ? 'bg-amber-100 text-amber-900 dark:bg-amber-950/70 dark:text-amber-200'
                    : content?.band === 'likely_ai'
                      ? 'bg-rose-100 text-rose-800 dark:bg-rose-950/70 dark:text-rose-300'
                      : content?.band === 'inconclusive'
                        ? 'bg-amber-100 text-amber-900 dark:bg-amber-950/70 dark:text-amber-200'
                        : 'bg-slate-200 text-slate-700 dark:bg-slate-800 dark:text-slate-300'
                }`}
              >
                {content?.advisoryOnly && content.status !== 'unsupported' && content.status !== 'unavailable'
                  ? 'advisory only'
                  : content?.status ?? 'unavailable'}
              </span>
            </div>

            <p className="mt-2 text-xs font-medium text-[#0F172A] dark:text-[#F1F5F9]">
              {content?.label ?? 'Content classifier unavailable'}
            </p>

            {/* Calibrated probability gauge with 0.35–0.65 uncertain band shaded */}
            {content?.kind === 'image_classifier' && calProb !== null && (
              <div className="mt-3">
                <div className="flex justify-between font-mono text-[10px] text-[#64748B] dark:text-[#94A3B8]">
                  <span>0%</span>
                  <span>Uncertain ({Math.round(uncertainLow * 100)}–{Math.round(uncertainHigh * 100)}%)</span>
                  <span>100%</span>
                </div>
                <div className="relative mt-1 h-3 w-full overflow-hidden rounded-full bg-slate-200 dark:bg-slate-800">
                  <div
                    className="absolute top-0 bottom-0 bg-amber-300/60 dark:bg-amber-600/40"
                    style={{
                      left: `${uncertainLow * 100}%`,
                      width: `${(uncertainHigh - uncertainLow) * 100}%`,
                    }}
                    title="Uncertain band maps to Inconclusive"
                  />
                  <div
                    className="absolute top-0 bottom-0 w-1.5 -translate-x-1/2 rounded-full bg-[#0F172A] dark:bg-white"
                    style={{ left: `${Math.max(1, Math.min(99, calProb * 100))}%` }}
                  />
                </div>
                <p className="mt-1 font-mono text-[10px] text-[#475569] dark:text-[#94A3B8]">
                  Calibrated: <strong>{formatPct(calProb)}</strong> · Raw: {formatPct(content.rawProbability)} · T={content.temperature?.toFixed(2) ?? '1.00'}
                </p>
              </div>
            )}

            {/* Video per-frame stats (never a single magic number) */}
            {content?.kind === 'video_frames' && content.videoFrames && content.videoFrames.length > 0 && (
              <div className="mt-3 overflow-x-auto rounded-lg border border-[#E2E7EF] dark:border-[#1F2837]">
                <table className="w-full text-left font-mono text-[10px]">
                  <thead className="bg-[#F8FAFC] text-[#64748B] dark:bg-[#0B1018]">
                    <tr>
                      <th className="px-2 py-1">Time</th>
                      <th className="px-2 py-1">Cal. Prob</th>
                      <th className="px-2 py-1">Band</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#EEF2F6] dark:divide-[#192130]">
                    {content.videoFrames.map((f) => (
                      <tr key={f.frameIndex}>
                        <td className="px-2 py-1">{f.timestampSec.toFixed(1)}s</td>
                        <td className="px-2 py-1">{formatPct(f.calibratedProbability)}</td>
                        <td className="px-2 py-1">{f.band}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            {/* Image tile breakdown for large native-tile images */}
            {content?.tiles && content.tiles.length > 1 && (
              <div className="mt-2 font-mono text-[10px] text-[#64748B] dark:text-[#94A3B8]">
                Tiles ({content.tiles.length}):{' '}
                {content.tiles.map((t) => `${t.label}=${formatPct(t.calibratedProbability)}`).join(' · ')}
              </div>
            )}

            <p className="mt-2 text-[11px] leading-relaxed text-[#475569] dark:text-[#94A3B8]">
              {content?.note}
            </p>

            {/* Watermark status */}
            {content?.watermark && (
              <p className="mt-2 rounded bg-[#F8FAFC] px-2 py-1.5 font-mono text-[10px] text-[#475569] dark:bg-[#0B1018] dark:text-[#94A3B8]">
                Watermark: <strong>{content.watermark.status}</strong> ({content.watermark.decoder})
                {content.watermark.status === 'not_detected'
                  ? ' — no meaning; watermarks are removable.'
                  : ''}
              </p>
            )}

            {content?.modelName && (
              <p className="mt-auto pt-2 font-mono text-[10px] text-[#64748B] dark:text-[#7C8CA4]">
                {content.modelName} v{content.modelVersion ?? 'unknown'} ({content.modelLicense ?? 'open'})
                {content.modelSha256 ? ` · SHA-256 ${content.modelSha256.slice(0, 12)}…` : ''}
              </p>
            )}
          </section>
        </div>
      )}

      {/* Universal 7-Domain Evidence Fusion Matrix (never blindly averaged) */}
      {layers?.evidenceFusion && layers.evidenceFusion.domains.length > 0 && (
        <section
          aria-label="Universal evidence fusion matrix"
          className="rounded-xl border border-[#E2E7EF] bg-white p-4 sm:p-5 dark:border-[#1F2837] dark:bg-[#10151E]"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="font-display text-sm font-semibold text-[#0F172A] dark:text-[#F1F5F9]">
              Evidence Fusion Matrix (Independent Domains)
            </h3>
            <span className="font-mono text-[11px] text-[#64748B] tabular dark:text-[#94A3B8]">
              Model prob: {formatPct(layers.evidenceFusion.modelProbability)} · Confidence: {layers.evidenceFusion.calibratedConfidence} · Strength: {layers.evidenceFusion.evidenceStrength.replace('_', ' ')}
            </span>
          </div>
          <div className="mt-3 overflow-x-auto rounded-lg border border-[#E2E7EF] dark:border-[#1F2837]">
            <table className="w-full text-left text-xs">
              <thead className="bg-[#F8FAFC] font-mono text-[10px] text-[#64748B] dark:bg-[#0B1018] dark:text-[#94A3B8]">
                <tr>
                  <th className="px-3 py-2 font-medium">Domain</th>
                  <th className="px-3 py-2 font-medium">Status</th>
                  <th className="px-3 py-2 font-medium">Strength</th>
                  <th className="px-3 py-2 font-medium">Summary</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#EEF2F6] text-[#334155] dark:divide-[#192130] dark:text-[#CBD5E1]">
                {layers.evidenceFusion.domains.map((d) => (
                  <tr key={d.domain}>
                    <td className="px-3 py-2 font-medium text-[#0F172A] dark:text-[#F1F5F9]">{d.label}</td>
                    <td className="px-3 py-2 font-mono text-[11px]">{d.status.replace(/_/g, ' ')}</td>
                    <td className="px-3 py-2 font-mono text-[11px]">{d.strength}</td>
                    <td className="px-3 py-2 text-[11px] text-[#475569] dark:text-[#94A3B8]">
                      {hideSensitive && (d.domain === 'metadata' || d.domain === 'crypto_provenance')
                        ? 'Redacted while privacy mode is enabled.'
                        : d.summary}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="mt-2.5 text-[11px] text-[#64748B] dark:text-[#94A3B8]">
            {layers.evidenceFusion.note}
          </p>
        </section>
      )}

      {/* Multi-Modal Forensics: Video Timeline, Audio Spectra, Document Embedded Media, Code Provenance */}
      <MultimodalForensicsPanel
        videoForensics={videoForensics}
        audioForensics={audioForensics}
        documentForensics={documentForensics}
        codeProvenance={codeProvenance}
        hideSensitive={hideSensitive}
      />

      {/* Detailed Metadata Evidence & Informational Mentions */}
      <section className="rounded-xl border border-[#E2E7EF] bg-white p-4 sm:p-5 dark:border-[#1F2837] dark:bg-[#10151E]">
        <div className="flex items-center justify-between gap-2">
          <h3 className="flex items-center gap-2 font-display text-sm font-semibold text-[#0F172A] dark:text-[#F1F5F9]">
            <Cpu className="h-4 w-4 text-[#1D4ED8] dark:text-[#60A5FA]" aria-hidden="true" />
            <span>Detected Metadata Evidence &amp; Informational Mentions</span>
          </h3>
          <span className="font-mono text-[11px] text-[#64748B] tabular dark:text-[#94A3B8]">
            {report.signals.length} note{report.signals.length === 1 ? '' : 's'} ({neutralSignals.length} neutral)
          </span>
        </div>

        {report.signals.length === 0 ? (
          <div className="mt-4 rounded-lg border border-dashed border-[#CBD5E1] p-6 text-center text-xs text-[#64748B] dark:border-[#2A3446] dark:text-[#94A3B8]">
            <HelpCircle className="mx-auto mb-2 h-5 w-5 opacity-60" aria-hidden="true" />
            <p className="font-medium text-[#0F172A] dark:text-[#F1F5F9]">No AI provenance markers found</p>
            <p className="mx-auto mt-1 max-w-md leading-relaxed">
              No AI evidence found (this is NOT proof of authenticity). Metadata is easily stripped or forged.
            </p>
          </div>
        ) : (
          <ul className="mt-4 divide-y divide-[#EEF2F6] dark:divide-[#192130]">
            {report.signals.map((sig) => {
              const isMasked = hideSensitive && sig.sensitive;
              const rowIcon =
                sig.direction === 'ai' ? (
                  sig.strength === 'strong' ? (
                    <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-rose-600 dark:text-rose-400" aria-hidden="true" />
                  ) : (
                    <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" aria-hidden="true" />
                  )
                ) : sig.direction === 'human' ? (
                  <Camera className="mt-0.5 h-4 w-4 shrink-0 text-sky-600 dark:text-sky-400" aria-hidden="true" />
                ) : (
                  <Info className="mt-0.5 h-4 w-4 shrink-0 text-[#64748B] dark:text-[#94A3B8]" aria-hidden="true" />
                );

              const dirBadge =
                sig.direction === 'ai'
                  ? 'bg-rose-50 text-rose-700 border-rose-200 dark:bg-rose-950/50 dark:text-rose-300 dark:border-rose-900/60'
                  : sig.direction === 'human'
                    ? 'bg-sky-50 text-sky-800 border-sky-200 dark:bg-sky-950/50 dark:text-sky-300 dark:border-sky-900/60'
                    : 'bg-slate-50 text-slate-600 border-slate-200 dark:bg-slate-800/60 dark:text-slate-300 dark:border-slate-700';

              return (
                <li key={sig.id} className="flex items-start justify-between gap-4 py-3.5 first:pt-1 last:pb-1">
                  <div className="flex min-w-0 items-start gap-2.5">
                    {rowIcon}
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <p className="text-xs font-semibold text-[#0F172A] dark:text-[#F1F5F9]">
                          {isMasked ? `${sig.category.toUpperCase()} signal [Redacted]` : sig.label}
                        </p>
                        <span className={`rounded border px-1.5 py-0.5 font-mono text-[10px] font-medium ${dirBadge}`}>
                          {sig.direction === 'ai'
                            ? 'AI Marker'
                            : sig.direction === 'human'
                              ? 'Camera (advisory)'
                              : sig.category === 'text_mention' || sig.category === 'raw_bytes'
                                ? 'Informational (not scored)'
                                : 'Neutral (not scored)'}
                        </span>
                      </div>
                      <p className="mt-1 text-xs leading-relaxed text-[#475569] dark:text-[#94A3B8]">
                        {isMasked ? 'Details hidden while redaction mode is enabled.' : sig.detail}
                      </p>
                      <p className="mt-1 font-mono text-[10px] text-[#64748B] dark:text-[#7C8CA4]">
                        Source: {sig.source} · Strength: {sig.strength}
                      </p>
                    </div>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      {/* Transparency: What was checked vs NOT checked */}
      <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
        <section className="rounded-xl border border-[#E2E7EF] bg-white p-4 sm:p-5 dark:border-[#1F2837] dark:bg-[#10151E]">
          <h3 className="flex items-center gap-2 font-display text-xs font-semibold uppercase tracking-wide text-[#0F172A] dark:text-[#F1F5F9]">
            <CheckCircle2 className="h-4 w-4 text-sky-600 dark:text-sky-400" aria-hidden="true" />
            <span>What was checked</span>
          </h3>
          <ul className="mt-3 space-y-1.5 text-xs text-[#475569] dark:text-[#94A3B8]">
            {report.checkedItems.map((item) => (
              <li key={item} className="flex items-start gap-2">
                <span className="mt-1.5 h-1 w-1 shrink-0 rounded-full bg-sky-600 dark:bg-sky-400" aria-hidden="true" />
                <span>{item}</span>
              </li>
            ))}
          </ul>
        </section>

        <section className="rounded-xl border border-[#E2E7EF] bg-white p-4 sm:p-5 dark:border-[#1F2837] dark:bg-[#10151E]">
          <h3 className="flex items-center gap-2 font-display text-xs font-semibold uppercase tracking-wide text-[#0F172A] dark:text-[#F1F5F9]">
            <XCircle className="h-4 w-4 text-[#64748B] dark:text-[#94A3B8]" aria-hidden="true" />
            <span>What was NOT checked</span>
          </h3>
          <ul className="mt-3 space-y-1.5 text-xs text-[#475569] dark:text-[#94A3B8]">
            {report.notCheckedItems.map((item) => (
              <li key={item} className="flex items-start gap-2">
                <span className="mt-1.5 h-1 w-1 shrink-0 rounded-full bg-[#94A3B8]" aria-hidden="true" />
                <span>{item}</span>
              </li>
            ))}
          </ul>
        </section>
      </div>

      {/* How reliable is this? (Replaces vague confidence statements with honest limits + real measured eval stats only) */}
      <section
        aria-label="How reliable is this"
        className="rounded-xl border border-[#E2E7EF] bg-[#F8FAFC] p-4 sm:p-5 dark:border-[#1F2837] dark:bg-[#0D121A]"
      >
        <h3 className="flex items-center gap-2 font-display text-sm font-semibold text-[#0F172A] dark:text-[#F1F5F9]">
          <BookOpen className="h-4 w-4 text-[#1D4ED8] dark:text-[#60A5FA]" aria-hidden="true" />
          <span>How reliable is this?</span>
        </h3>

        {content?.evalSummary && (
          <div className="mt-3 rounded-lg border border-[#CBD5E1] bg-white p-3 text-xs dark:border-[#2A3446] dark:bg-[#10151E]">
            <p className="font-semibold text-[#0F172A] dark:text-[#F1F5F9]">
              Measured local evaluation ({content.evalSummary.datasetDate ?? 'undated'})
            </p>
            <p className="mt-1 font-mono text-[11px] text-[#475569] dark:text-[#94A3B8]">
              Base set: {content.evalSummary.totalBaseSamples} image(s) ({content.evalSummary.realCount} pre-AI photos, {content.evalSummary.aiCount} AI) ·{' '}
              FPR on non-AI photos:{' '}
              {content.evalSummary.fprOnReal === null ? '—' : `${(content.evalSummary.fprOnReal * 100).toFixed(1)}%`} ·{' '}
              Mode: {content.evalSummary.advisoryOnly ? 'Display-only advisory (FPR > 5% or limited sample)' : 'Active probabilistic band'}
            </p>
          </div>
        )}

        <div className="mt-3 grid grid-cols-1 gap-2.5 text-xs sm:grid-cols-2">
          <div className="rounded-lg border border-[#E2E7EF] bg-white p-3 dark:border-[#1F2837] dark:bg-[#10151E]">
            <p className="font-semibold text-[#0F172A] dark:text-[#F1F5F9]">Why metadata fails</p>
            <p className="mt-1 text-[#475569] dark:text-[#94A3B8]">
              Messaging apps, screenshots, and social platforms strip EXIF, XMP, and C2PA. Any tool (e.g., ExifTool) can copy camera tags onto an AI image or inject fake AI tags.
            </p>
          </div>
          <div className="rounded-lg border border-[#E2E7EF] bg-white p-3 dark:border-[#1F2837] dark:bg-[#10151E]">
            <p className="font-semibold text-[#0F172A] dark:text-[#F1F5F9]">Why pixel classifiers fail</p>
            <p className="mt-1 text-[#475569] dark:text-[#94A3B8]">
              JPEG recompression, resizing, crops, screenshots, and new generators reduce accuracy. Classifiers err in both directions (false positives and false negatives).
            </p>
          </div>
        </div>

        <div className="mt-4 border-t border-[#E2E7EF] pt-3 dark:border-[#1F2837]">
          <p className="text-[11px] font-semibold uppercase tracking-wide text-[#475569] dark:text-[#94A3B8]">
            Why this result can be wrong
          </p>
          <ul className="mt-2 space-y-1 text-xs leading-relaxed text-[#475569] dark:text-[#94A3B8]">
            {report.failureReasons.map((reason) => (
              <li key={reason}>• {reason}</li>
            ))}
          </ul>
          <p className="mt-3 text-[11px] leading-relaxed text-[#64748B] dark:text-[#7C8CA4]">
            {report.methodologyNote}
          </p>
        </div>
      </section>

      {/* Separate Pixel Editing / Recompression Indicators Card (never merged into AI verdict) */}
      {pixelAnalysis && (() => {
        const metaVerdict = report.metadataVerdict ?? report.verdict;
        const metaSaysAi = metaVerdict === 'ai_markers_found';
        const metaSaysCameraOrNone =
          metaVerdict === 'camera_markers_found' || metaVerdict === 'no_provenance_data';
        const pixelScore = pixelAnalysis.score;
        const pixelHigh = pixelScore !== null && pixelScore >= 55;
        const pixelLow = pixelScore !== null && pixelScore < 20;
        const disagrees =
          (metaSaysAi && pixelLow) || (metaSaysCameraOrNone && pixelHigh);
        const disagreementReason =
          metaSaysAi && pixelLow
            ? 'Metadata contains AI markers, while pixel editing/compression indicators are low. This is common for unedited direct AI outputs (which often have uniform compression) or injected metadata.'
            : metaSaysCameraOrNone && pixelHigh
              ? 'Metadata shows no AI markers, while pixel editing/compression indicators are elevated. This can indicate editing, heavy re-encoding, screenshots, or stripped provenance — NOT proof of AI generation.'
              : null;

        const isExternal = pixelAnalysis.provider === 'http' && pixelAnalysis.status === 'ok';
        const cardTitle = isExternal
          ? 'Pixel Analysis (External Provider — editing/recompression indicators, not AI detection)'
          : 'Pixel Analysis (editing/recompression indicators, not AI detection)';

        const scoreBadgeClass =
          pixelScore === null
            ? 'bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300'
            : pixelScore >= 55
              ? 'bg-amber-100 text-amber-900 dark:bg-amber-950/70 dark:text-amber-200'
              : pixelScore >= 25
                ? 'bg-sky-100 text-sky-900 dark:bg-sky-950/70 dark:text-sky-200'
                : 'bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300';

        const ind = pixelAnalysis.indicators;
        const formatNum = (n: number | null | undefined): string =>
          typeof n === 'number' && Number.isFinite(n) ? n.toFixed(2) : '—';

        return (
          <section
            aria-label="Pixel analysis"
            className="rounded-xl border border-[#CBD5E1] bg-white p-4 sm:p-5 dark:border-[#2A3446] dark:bg-[#10151E]"
          >
            <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <ScanLine className="h-4 w-4 shrink-0 text-[#1D4ED8] dark:text-[#60A5FA]" aria-hidden="true" />
                  <h3 className="font-display text-sm font-semibold text-[#0F172A] dark:text-[#F1F5F9]">
                    {cardTitle}
                  </h3>
                  <span className="rounded border border-[#E2E7EF] bg-[#F8FAFC] px-1.5 py-0.5 font-mono text-[10px] uppercase text-[#475569] dark:border-[#1F2837] dark:bg-[#0B1018] dark:text-[#94A3B8]">
                    {pixelAnalysis.provider}
                  </span>
                  {pixelAnalysis.status !== 'ok' && (
                    <span className="rounded border border-amber-200 bg-amber-50 px-1.5 py-0.5 font-mono text-[10px] uppercase text-amber-800 dark:border-amber-900/60 dark:bg-amber-950/40 dark:text-amber-300">
                      {pixelAnalysis.status}
                    </span>
                  )}
                </div>
                <p className="mt-1 text-xs font-medium text-[#334155] dark:text-[#CBD5E1]">
                  {pixelAnalysis.label}
                </p>
                <p className="mt-0.5 font-mono text-[10px] text-[#64748B] dark:text-[#7C8CA4]">
                  {pixelAnalysis.modelName} · v{pixelAnalysis.version}
                  {ind.decodedWidth && ind.decodedHeight
                    ? ` · analyzed at ${ind.decodedWidth}×${ind.decodedHeight}`
                    : ''}
                </p>
              </div>

              <div className="shrink-0 rounded-lg border border-black/10 bg-[#F8FAFC] px-3.5 py-2 text-center sm:min-w-[128px] dark:border-white/10 dark:bg-[#0B1018]">
                <p className="text-[10px] font-semibold uppercase tracking-wider text-[#64748B] dark:text-[#94A3B8]">
                  {isExternal ? 'Detector score' : 'Edit indicator'}
                </p>
                <p className={`mt-0.5 inline-block rounded px-2 py-0.5 font-mono text-base font-bold tabular ${scoreBadgeClass}`}>
                  {pixelScore === null ? '—' : `${pixelScore}/100`}
                </p>
              </div>
            </div>

            {disagrees && disagreementReason && (
              <div className="mt-3 rounded-lg border border-amber-300 bg-amber-50/80 p-3 text-xs text-amber-950 dark:border-amber-800/70 dark:bg-amber-950/35 dark:text-amber-200">
                <p className="flex items-center gap-1.5 font-semibold">
                  <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-amber-600 dark:text-amber-400" aria-hidden="true" />
                  <span>Metadata and pixel analysis disagree</span>
                </p>
                <p className="mt-1 leading-relaxed text-amber-900 dark:text-amber-300/90">
                  {disagreementReason}
                </p>
              </div>
            )}

            <div className="mt-4 grid grid-cols-2 gap-2 text-xs sm:grid-cols-3 lg:grid-cols-5">
              <div className="rounded-lg border border-[#E2E7EF] bg-[#F8FAFC] px-3 py-2 dark:border-[#1F2837] dark:bg-[#0B1018]">
                <p className="text-[10px] text-[#64748B] dark:text-[#94A3B8]">ELA Mean</p>
                <p className="mt-0.5 font-mono font-semibold text-[#0F172A] tabular dark:text-[#F1F5F9]">
                  {formatNum(ind.elaMean)}
                </p>
              </div>
              <div className="rounded-lg border border-[#E2E7EF] bg-[#F8FAFC] px-3 py-2 dark:border-[#1F2837] dark:bg-[#0B1018]">
                <p className="text-[10px] text-[#64748B] dark:text-[#94A3B8]">ELA Block Var</p>
                <p className="mt-0.5 font-mono font-semibold text-[#0F172A] tabular dark:text-[#F1F5F9]">
                  {formatNum(ind.elaBlockVariance)}
                </p>
              </div>
              <div className="rounded-lg border border-[#E2E7EF] bg-[#F8FAFC] px-3 py-2 dark:border-[#1F2837] dark:bg-[#0B1018]">
                <p className="text-[10px] text-[#64748B] dark:text-[#94A3B8]">Double-JPEG</p>
                <p className="mt-0.5 font-mono font-semibold text-[#0F172A] dark:text-[#F1F5F9]">
                  {ind.doubleJpegSuspected === null
                    ? '—'
                    : ind.doubleJpegSuspected
                      ? 'Possible'
                      : 'Not flagged'}
                </p>
              </div>
              <div className="rounded-lg border border-[#E2E7EF] bg-[#F8FAFC] px-3 py-2 dark:border-[#1F2837] dark:bg-[#0B1018]">
                <p className="text-[10px] text-[#64748B] dark:text-[#94A3B8]">Noise Std</p>
                <p className="mt-0.5 font-mono font-semibold text-[#0F172A] tabular dark:text-[#F1F5F9]">
                  {formatNum(ind.noiseResidualStd)}
                </p>
              </div>
              <div className="rounded-lg border border-[#E2E7EF] bg-[#F8FAFC] px-3 py-2 dark:border-[#1F2837] dark:bg-[#0B1018]">
                <p className="text-[10px] text-[#64748B] dark:text-[#94A3B8]">Noise Block Var</p>
                <p className="mt-0.5 font-mono font-semibold text-[#0F172A] tabular dark:text-[#F1F5F9]">
                  {formatNum(ind.noiseBlockVariance)}
                </p>
              </div>
              <div className="rounded-lg border border-[#E2E7EF] bg-[#F8FAFC] px-3 py-2 dark:border-[#1F2837] dark:bg-[#0B1018]">
                <p className="text-[10px] text-[#64748B] dark:text-[#94A3B8]">Radial FFT Slope</p>
                <p className="mt-0.5 font-mono font-semibold text-[#0F172A] tabular dark:text-[#F1F5F9]">
                  {formatNum(ind.radialSpectralSlope)}
                </p>
              </div>
              <div className="rounded-lg border border-[#E2E7EF] bg-[#F8FAFC] px-3 py-2 dark:border-[#1F2837] dark:bg-[#0B1018]">
                <p className="text-[10px] text-[#64748B] dark:text-[#94A3B8]">HF/LF Ratio</p>
                <p className="mt-0.5 font-mono font-semibold text-[#0F172A] tabular dark:text-[#F1F5F9]">
                  {typeof ind.frequencyHighLowRatio === 'number' ? ind.frequencyHighLowRatio.toFixed(4) : '—'}
                </p>
              </div>
              <div className="rounded-lg border border-[#E2E7EF] bg-[#F8FAFC] px-3 py-2 dark:border-[#1F2837] dark:bg-[#0B1018]">
                <p className="text-[10px] text-[#64748B] dark:text-[#94A3B8]">Resampling</p>
                <p className="mt-0.5 font-mono font-semibold text-[#0F172A] tabular dark:text-[#F1F5F9]">
                  {typeof ind.resamplingPeriodicityScore === 'number' ? ind.resamplingPeriodicityScore.toFixed(3) : '—'}
                </p>
              </div>
              <div className="rounded-lg border border-[#E2E7EF] bg-[#F8FAFC] px-3 py-2 dark:border-[#1F2837] dark:bg-[#0B1018]">
                <p className="text-[10px] text-[#64748B] dark:text-[#94A3B8]">Chroma Noise Ratio</p>
                <p className="mt-0.5 font-mono font-semibold text-[#0F172A] tabular dark:text-[#F1F5F9]">
                  {typeof ind.chromaNoiseConsistency === 'number' ? ind.chromaNoiseConsistency.toFixed(3) : '—'}
                </p>
              </div>
              <div className="rounded-lg border border-[#E2E7EF] bg-[#F8FAFC] px-3 py-2 dark:border-[#1F2837] dark:bg-[#0B1018]">
                <p className="text-[10px] text-[#64748B] dark:text-[#94A3B8]">Texture Ent Var</p>
                <p className="mt-0.5 font-mono font-semibold text-[#0F172A] tabular dark:text-[#F1F5F9]">
                  {typeof ind.textureEntropyVariance === 'number' ? ind.textureEntropyVariance.toFixed(3) : '—'}
                </p>
              </div>
            </div>

            {pixelAnalysis.note && (
              <p className="mt-3 text-[11px] leading-relaxed text-[#475569] dark:text-[#94A3B8]">
                {pixelAnalysis.note}
              </p>
            )}

            <div className="mt-3 border-t border-[#E2E7EF] pt-3 dark:border-[#1F2837]">
              <p className="text-[10px] font-semibold uppercase tracking-wider text-[#64748B] dark:text-[#94A3B8]">
                Pixel analysis limits
              </p>
              <ul className="mt-1.5 space-y-1 text-[11px] leading-relaxed text-[#64748B] dark:text-[#94A3B8]">
                {pixelAnalysis.limits.map((lim) => (
                  <li key={lim}>• {lim}</li>
                ))}
              </ul>
            </div>
          </section>
        );
      })()}
    </div>
  );
}
