import { AlertTriangle, CheckCircle2, Info, ShieldCheck } from 'lucide-react';
import type { IntegrityReport } from '../types/metadata';

interface IntegrityPanelProps {
  report: IntegrityReport;
}

export function IntegrityPanel({ report }: IntegrityPanelProps) {
  const scoreColor =
    report.score >= 90
      ? 'text-emerald-700 dark:text-emerald-400'
      : report.score >= 75
        ? 'text-[#1D4ED8] dark:text-[#60A5FA]'
        : report.score >= 50
          ? 'text-amber-700 dark:text-amber-400'
          : 'text-red-700 dark:text-red-400';

  return (
    <div className="space-y-4">
      <section className="rounded-xl border border-[#E2E7EF] bg-white p-5 dark:border-[#1F2837] dark:bg-[#10151E]">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h3 className="flex items-center gap-2 font-display text-sm font-semibold text-[#0F172A] dark:text-[#F1F5F9]">
              <ShieldCheck className="h-4 w-4 text-[#1D4ED8] dark:text-[#60A5FA]" aria-hidden="true" />
              <span>Metadata Integrity Score &amp; Checklist</span>
            </h3>
            <p className="mt-1 text-xs text-[#64748B] dark:text-[#94A3B8]">{report.methodologyNote}</p>
          </div>
          <div className="text-right">
            <p className={`font-mono text-3xl font-bold tabular ${scoreColor}`}>
              {report.score}
              <span className="text-sm font-normal text-[#64748B]">/100</span>
            </p>
            <p className="text-xs font-medium text-[#475569] dark:text-[#CBD5E1]">{report.grade}</p>
          </div>
        </div>

        <div className="mt-4 divide-y divide-[#EEF2F6] border-t border-[#E2E7EF] dark:divide-[#192130] dark:border-[#1F2837]">
          {report.checks.map((c) => (
            <div key={c.id} className="flex items-start justify-between gap-3 py-2.5 text-xs">
              <div className="flex items-start gap-2">
                {c.status === 'pass' ? (
                  <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
                ) : c.status === 'notice' || c.status === 'na' ? (
                  <Info className="mt-0.5 h-4 w-4 shrink-0 text-[#64748B]" aria-hidden="true" />
                ) : c.status === 'fail' ? (
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-red-600 dark:text-red-400" aria-hidden="true" />
                ) : (
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" aria-hidden="true" />
                )}
                <div>
                  <p className="font-medium text-[#0F172A] dark:text-[#F1F5F9]">{c.label}</p>
                  <p className="text-[#64748B] dark:text-[#94A3B8]">{c.detail}</p>
                </div>
              </div>
              <span
                className={`shrink-0 font-mono text-[11px] uppercase ${
                  c.status === 'fail'
                    ? 'font-semibold text-red-600 dark:text-red-400'
                    : 'text-[#64748B]'
                }`}
              >
                {c.status}
              </span>
            </div>
          ))}
        </div>
      </section>

      {/* Trailing data classification */}
      {report.trailingFindings.length > 0 && (
        <section className="rounded-xl border border-[#E2E7EF] bg-white p-4 dark:border-[#1F2837] dark:bg-[#10151E]">
          <h4 className="font-display text-sm font-semibold text-[#0F172A] dark:text-[#F1F5F9]">
            Trailing / Appended Data Classification
          </h4>
          <div className="mt-3 space-y-3">
            {report.trailingFindings.map((t, idx) => (
              <div
                key={idx}
                className={`rounded-lg border p-3 text-xs ${
                  t.severity === 'info' || t.severity === 'notice'
                    ? 'border-[#CBD5E1] bg-[#F8FAFC] dark:border-[#2A3446] dark:bg-[#0D121A]'
                    : 'border-amber-300 bg-amber-50/50 dark:border-amber-900/60 dark:bg-amber-950/20'
                }`}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-semibold text-[#0F172A] dark:text-[#F1F5F9]">{t.classification}</span>
                  <span className="font-mono text-[10px] font-semibold uppercase text-[#475569] dark:text-[#CBD5E1]">
                    {t.severity} · {t.sizeBytes.toLocaleString()} B ({t.percentOfFile}%)
                  </span>
                </div>
                <p className="mt-1 text-[#475569] dark:text-[#CBD5E1]">{t.explanation}</p>
                <p className="mt-2 font-mono text-[11px] text-[#64748B]">Offset: 0x{t.offset.toString(16).toUpperCase()} · Hex: {t.hexPreview}</p>
                <p className="font-mono text-[11px] text-[#64748B]">ASCII: {t.asciiPreview}</p>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* C2PA, MPF, Ultra HDR & PDF Signatures */}
      <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
        <div className="rounded-xl border border-[#E2E7EF] bg-white p-4 text-xs dark:border-[#1F2837] dark:bg-[#10151E]">
          <p className="font-display text-sm font-semibold text-[#0F172A] dark:text-[#F1F5F9]">C2PA &amp; Multi-Picture Containers</p>
          <p className="mt-1.5 text-[#475569] dark:text-[#CBD5E1]">{report.c2pa.note}</p>
          <p className="mt-2 font-mono text-[11px] text-[#64748B]">
            MPF: {report.mpfDetected ? 'Yes' : 'No'} · Ultra HDR: {report.ultraHdrDetected ? 'Yes' : 'No'} · Motion Photo: {report.motionPhotoDetected ? 'Yes' : 'No'}
          </p>
        </div>

        {report.pdfSignatures && (
          <div className="rounded-xl border border-[#E2E7EF] bg-white p-4 text-xs dark:border-[#1F2837] dark:bg-[#10151E]">
            <p className="font-display text-sm font-semibold text-[#0F172A] dark:text-[#F1F5F9]">PDF Digital Signatures</p>
            <p className="mt-1.5 text-[#475569] dark:text-[#CBD5E1]">{report.pdfSignatures.note}</p>
            {report.pdfSignatures.present && (
              <p className="mt-2 font-mono text-[11px] text-[#64748B]">
                Signatures: {report.pdfSignatures.count} · Covers whole file: {String(report.pdfSignatures.coversWholeFile ?? 'unknown')}
              </p>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
