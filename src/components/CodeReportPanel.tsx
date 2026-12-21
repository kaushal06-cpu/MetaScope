import { AlertTriangle, Download, KeyRound, Package, ShieldAlert, ShieldCheck } from 'lucide-react';
import type { CodeAnalysisReport } from '../types/metadata';
import { triggerBlobDownload } from '../utils/api';

interface CodeReportPanelProps {
  report: CodeAnalysisReport;
  fileName: string;
  hideSensitive: boolean;
}

export function CodeReportPanel({ report, fileName, hideSensitive }: CodeReportPanelProps) {
  const handleDownloadSbom = () => {
    if (!report.cycloneDxSbom) return;
    const content = JSON.stringify(report.cycloneDxSbom, null, 2);
    const slug = fileName.replace(/[^a-z0-9._-]+/gi, '-').toLowerCase();
    triggerBlobDownload(
      new Blob([content], { type: 'application/json;charset=utf-8' }),
      `metascope-sbom-${slug}.cdx.json`
    );
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-emerald-200 bg-emerald-50/70 px-4 py-3 text-xs text-emerald-950 dark:border-emerald-900/60 dark:bg-emerald-950/30 dark:text-emerald-200">
        <div className="flex items-center gap-2">
          <ShieldCheck className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span>{report.staticOnlyNotice}</span>
        </div>
        <span className="font-mono font-semibold">
          {report.language} ({report.detectionMethod})
        </span>
      </div>

      {/* Metrics grid */}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <div className="rounded-xl border border-[#E2E7EF] bg-white p-3.5 dark:border-[#1F2837] dark:bg-[#10151E]">
          <p className="text-[11px] text-[#64748B] dark:text-[#94A3B8]">Lines (Code / Total)</p>
          <p className="mt-1 font-mono text-lg font-semibold text-[#0F172A] tabular dark:text-[#F1F5F9]">
            {report.codeLines} <span className="text-xs font-normal text-[#64748B]">/ {report.totalLines}</span>
          </p>
          <p className="text-[10px] text-[#64748B]">{report.commentLines} comment · {report.blankLines} blank</p>
        </div>
        <div className="rounded-xl border border-[#E2E7EF] bg-white p-3.5 dark:border-[#1F2837] dark:bg-[#10151E]">
          <p className="text-[11px] text-[#64748B] dark:text-[#94A3B8]">Functions / Classes</p>
          <p className="mt-1 font-mono text-lg font-semibold text-[#0F172A] tabular dark:text-[#F1F5F9]">
            {report.functionsCount} <span className="text-xs font-normal text-[#64748B]">/ {report.classesCount}</span>
          </p>
          <p className="text-[10px] text-[#64748B]">{report.imports.length} imports · {report.todoCount} TODO</p>
        </div>
        <div className="rounded-xl border border-[#E2E7EF] bg-white p-3.5 dark:border-[#1F2837] dark:bg-[#10151E]">
          <p className="text-[11px] text-[#64748B] dark:text-[#94A3B8]">Encoding / Endings</p>
          <p className="mt-1 font-mono text-sm font-semibold text-[#0F172A] dark:text-[#F1F5F9]">
            {report.encoding}
          </p>
          <p className="text-[10px] text-[#64748B]">{report.lineEndings}{report.hasBom ? ' · BOM' : ''}</p>
        </div>
        <div className="rounded-xl border border-[#E2E7EF] bg-white p-3.5 dark:border-[#1F2837] dark:bg-[#10151E]">
          <p className="text-[11px] text-[#64748B] dark:text-[#94A3B8]">Obfuscation Score</p>
          <p className={`mt-1 font-mono text-lg font-semibold tabular ${report.minifiedOrObfuscated ? 'text-amber-600 dark:text-amber-400' : 'text-emerald-700 dark:text-emerald-400'}`}>
            {report.obfuscationScore}/100
          </p>
          <p className="text-[10px] text-[#64748B]">{report.minifiedOrObfuscated ? 'Minified / encoded' : 'Readable source'}</p>
        </div>
      </div>

      {/* Masked Secret Findings */}
      <section className="rounded-xl border border-[#E2E7EF] bg-white p-4 dark:border-[#1F2837] dark:bg-[#10151E]">
        <h3 className="flex items-center gap-2 font-display text-sm font-semibold text-[#0F172A] dark:text-[#F1F5F9]">
          <KeyRound className="h-4 w-4 text-red-600 dark:text-red-400" aria-hidden="true" />
          <span>Secrets &amp; Credentials Screening ({report.secretFindings.length})</span>
        </h3>
        {report.secretFindings.length === 0 ? (
          <p className="mt-2 text-xs text-[#64748B] dark:text-[#94A3B8]">No credential patterns or private key blocks detected.</p>
        ) : (
          <div className="mt-3 overflow-x-auto">
            <table className="w-full min-w-[540px] text-left text-xs">
              <thead className="border-b border-[#E2E7EF] text-[11px] text-[#64748B] dark:border-[#1F2837]">
                <tr>
                  <th className="py-2 pr-3">Line</th>
                  <th className="py-2 pr-3">Type</th>
                  <th className="py-2 pr-3">Severity</th>
                  <th className="py-2 pr-3">Masked Preview</th>
                  <th className="py-2">Note</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#EEF2F6] dark:divide-[#192130]">
                {report.secretFindings.map((s) => (
                  <tr key={s.id}>
                    <td className="py-2 pr-3 font-mono tabular">{s.line}</td>
                    <td className="py-2 pr-3 font-medium">{s.type}</td>
                    <td className="py-2 pr-3 font-mono uppercase text-red-700 dark:text-red-400">{s.severity}</td>
                    <td className="py-2 pr-3 font-mono">{hideSensitive ? '[Redacted]' : s.maskedPreview}</td>
                    <td className="py-2 text-[#64748B] dark:text-[#94A3B8]">{s.note}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Suspicious Calls */}
      {report.suspiciousCalls.length > 0 && (
        <section className="rounded-xl border border-[#E2E7EF] bg-white p-4 dark:border-[#1F2837] dark:bg-[#10151E]">
          <h3 className="flex items-center gap-2 font-display text-sm font-semibold text-[#0F172A] dark:text-[#F1F5F9]">
            <ShieldAlert className="h-4 w-4 text-amber-600 dark:text-amber-400" aria-hidden="true" />
            <span>Sensitive / Dynamic Calls ({report.suspiciousCalls.length})</span>
          </h3>
          <div className="mt-3 space-y-2">
            {report.suspiciousCalls.map((c, idx) => (
              <div key={`${c.pattern}-${c.line}-${idx}`} className="rounded-lg border border-amber-200/70 bg-amber-50/50 p-2.5 text-xs dark:border-amber-900/50 dark:bg-amber-950/20">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold text-[#0F172A] dark:text-[#F1F5F9]">{c.pattern} · line {c.line}</span>
                  <span className="font-mono text-[10px] uppercase text-amber-700 dark:text-amber-400">{c.risk}</span>
                </div>
                <p className="mt-1 font-mono text-[11px] text-[#475569] dark:text-[#CBD5E1]">
                  {hideSensitive ? '[Redacted for privacy]' : c.snippet}
                </p>
                <p className="mt-0.5 text-[11px] text-[#64748B] dark:text-[#94A3B8]">{c.reason}</p>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Manifest & CycloneDX SBOM */}
      {report.manifestType && (
        <section className="rounded-xl border border-[#E2E7EF] bg-white p-4 dark:border-[#1F2837] dark:bg-[#10151E]">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="flex items-center gap-2 font-display text-sm font-semibold text-[#0F172A] dark:text-[#F1F5F9]">
              <Package className="h-4 w-4 text-[#1D4ED8] dark:text-[#60A5FA]" aria-hidden="true" />
              <span>{report.manifestType} Dependencies ({report.dependencies.length})</span>
            </h3>
            {report.cycloneDxSbom && (
              <button
                type="button"
                onClick={handleDownloadSbom}
                className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-[#1D4ED8] px-3 text-xs font-medium text-white hover:bg-[#1E40AF]"
              >
                <Download className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Download CycloneDX SBOM</span>
              </button>
            )}
          </div>
          <div className="mt-3 max-h-72 overflow-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-[#E2E7EF] text-[11px] text-[#64748B] dark:border-[#1F2837]">
                <tr>
                  <th className="py-1.5 pr-3">Package</th>
                  <th className="py-1.5 pr-3">Version</th>
                  <th className="py-1.5 pr-3">Scope</th>
                  <th className="py-1.5">Ecosystem</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#EEF2F6] dark:divide-[#192130]">
                {report.dependencies.map((d, idx) => (
                  <tr key={`${d.name}-${idx}`}>
                    <td className="py-1.5 pr-3 font-mono font-medium">{d.name}</td>
                    <td className="py-1.5 pr-3 font-mono">{d.version}</td>
                    <td className="py-1.5 pr-3">{d.scope ?? 'runtime'}</td>
                    <td className="py-1.5 font-mono text-[#64748B]">{d.ecosystem}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {/* Headers, Imports & Indicators */}
      <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
        <section className="rounded-xl border border-[#E2E7EF] bg-white p-4 text-xs dark:border-[#1F2837] dark:bg-[#10151E]">
          <h3 className="font-display text-sm font-semibold text-[#0F172A] dark:text-[#F1F5F9]">Imports &amp; Symbols</h3>
          <p className="mt-2 text-[#64748B] dark:text-[#94A3B8]">
            <strong className="text-[#0F172A] dark:text-[#F1F5F9]">Imports:</strong>{' '}
            {report.imports.length > 0 ? report.imports.slice(0, 18).join(', ') : 'None detected'}
          </p>
          <p className="mt-1.5 text-[#64748B] dark:text-[#94A3B8]">
            <strong className="text-[#0F172A] dark:text-[#F1F5F9]">Functions:</strong>{' '}
            {report.functionsSample.length > 0 ? report.functionsSample.slice(0, 18).join(', ') : 'None detected'}
          </p>
          <p className="mt-1.5 text-[#64748B] dark:text-[#94A3B8]">
            <strong className="text-[#0F172A] dark:text-[#F1F5F9]">Classes:</strong>{' '}
            {report.classesSample.length > 0 ? report.classesSample.slice(0, 12).join(', ') : 'None detected'}
          </p>
        </section>

        <section className="rounded-xl border border-[#E2E7EF] bg-white p-4 text-xs dark:border-[#1F2837] dark:bg-[#10151E]">
          <h3 className="font-display text-sm font-semibold text-[#0F172A] dark:text-[#F1F5F9]">Headers &amp; Endpoints</h3>
          <p className="mt-2 text-[#64748B] dark:text-[#94A3B8]">
            <strong className="text-[#0F172A] dark:text-[#F1F5F9]">License:</strong> {report.licenseHint ?? 'Not specified'}
          </p>
          <p className="mt-1.5 text-[#64748B] dark:text-[#94A3B8]">
            <strong className="text-[#0F172A] dark:text-[#F1F5F9]">Authors:</strong>{' '}
            {hideSensitive ? '[Redacted]' : report.authorsDetected.join(', ') || 'None'}
          </p>
          <p className="mt-1.5 text-[#64748B] dark:text-[#94A3B8]">
            <strong className="text-[#0F172A] dark:text-[#F1F5F9]">Copyright:</strong>{' '}
            {hideSensitive ? '[Redacted]' : report.copyrightHeaders.slice(0, 2).join(' | ') || 'None'}
          </p>
          <p className="mt-1.5 text-[#64748B] dark:text-[#94A3B8]">
            <strong className="text-[#0F172A] dark:text-[#F1F5F9]">Emails:</strong>{' '}
            {hideSensitive ? '[Redacted]' : report.emailsDetected.slice(0, 6).join(', ') || 'None'}
          </p>
          <p className="mt-1.5 text-[#64748B] dark:text-[#94A3B8]">
            <strong className="text-[#0F172A] dark:text-[#F1F5F9]">URLs / IPs:</strong>{' '}
            {hideSensitive
              ? '[Redacted]'
              : `${report.urlsDetected.length} URL(s) · ${report.ipsDetected.length} IP(s)`}
          </p>
        </section>
      </div>

      {report.highEntropyStrings.length > 0 && (
        <section className="rounded-xl border border-[#E2E7EF] bg-white p-4 text-xs dark:border-[#1F2837] dark:bg-[#10151E]">
          <h3 className="flex items-center gap-2 font-display text-sm font-semibold text-[#0F172A] dark:text-[#F1F5F9]">
            <AlertTriangle className="h-4 w-4 text-amber-500" aria-hidden="true" />
            <span>High-Entropy Quoted Strings ({report.highEntropyStrings.length})</span>
          </h3>
          <div className="mt-2 flex flex-wrap gap-2">
            {report.highEntropyStrings.slice(0, 10).map((item, idx) => (
              <span key={idx} className="rounded border border-[#CBD5E1] bg-[#F8FAFC] px-2 py-1 font-mono text-[11px] dark:border-[#2A3446] dark:bg-[#0D121A]">
                L{item.line} · {item.entropy}b/c · {hideSensitive ? '[Redacted]' : item.maskedPreview}
              </span>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
