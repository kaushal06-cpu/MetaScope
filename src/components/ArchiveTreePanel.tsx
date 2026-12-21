import { AlertTriangle, Archive, Download, File, Folder, Search } from 'lucide-react';
import { useMemo, useState } from 'react';
import type { ArchiveAnalysisReport } from '../types/metadata';
import { triggerBlobDownload } from '../utils/api';
import { formatBytesClient } from '../utils/validation';

interface ArchiveTreePanelProps {
  report: ArchiveAnalysisReport;
  fileName: string;
}

const ROW_HEIGHT = 34;
const VIEWPORT_HEIGHT = 420;

export function ArchiveTreePanel({ report, fileName }: ArchiveTreePanelProps) {
  const [query, setQuery] = useState('');
  const [onlyAnomalies, setOnlyAnomalies] = useState(false);
  const [scrollTop, setScrollTop] = useState(0);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return report.entries.filter((e) => {
      if (onlyAnomalies && e.anomalies.length === 0) return false;
      if (!q) return true;
      return e.path.toLowerCase().includes(q) || e.detectedTypeHint.toLowerCase().includes(q);
    });
  }, [report.entries, query, onlyAnomalies]);

  const totalHeight = filtered.length * ROW_HEIGHT;
  const startIndex = Math.max(0, Math.floor(scrollTop / ROW_HEIGHT) - 4);
  const visibleCount = Math.ceil(VIEWPORT_HEIGHT / ROW_HEIGHT) + 10;
  const slice = filtered.slice(startIndex, startIndex + visibleCount);

  const exportCsv = () => {
    const esc = (s: string) => `"${(/^[=+\-@\t\r]/.test(s) ? `'${s}` : s).replace(/"/g, '""')}"`;
    const rows = [
      ['Path', 'Type', 'UncompressedBytes', 'CompressedBytes', 'Ratio', 'CRC32', 'Method', 'Modified', 'Encrypted', 'Anomalies'].join(','),
      ...filtered.map((e) =>
        [
          esc(e.path),
          esc(e.detectedTypeHint),
          e.uncompressedSize,
          e.compressedSize,
          e.ratio,
          esc(e.crc32Hex),
          esc(e.method),
          esc(e.modifiedAt ?? ''),
          e.encrypted ? 'yes' : 'no',
          esc(e.anomalies.join(';')),
        ].join(',')
      ),
    ];
    triggerBlobDownload(
      new Blob([rows.join('\n')], { type: 'text/csv;charset=utf-8' }),
      `metascope-archive-${fileName.replace(/[^a-z0-9._-]+/gi, '-')}.csv`
    );
  };

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <div className="rounded-xl border border-[#E2E7EF] bg-white p-3.5 dark:border-[#1F2837] dark:bg-[#10151E]">
          <p className="text-[11px] text-[#64748B]">Format / Entries</p>
          <p className="mt-1 font-mono text-lg font-semibold tabular">{report.totalEntries.toLocaleString()}</p>
          <p className="text-[10px] text-[#64748B]">{report.format} · {report.fileCount} files, {report.directoryCount} dirs</p>
        </div>
        <div className="rounded-xl border border-[#E2E7EF] bg-white p-3.5 dark:border-[#1F2837] dark:bg-[#10151E]">
          <p className="text-[11px] text-[#64748B]">Compression Ratio</p>
          <p className="mt-1 font-mono text-lg font-semibold tabular">{report.overallRatio}:1</p>
          <p className="text-[10px] text-[#64748B]">
            {formatBytesClient(report.totalCompressedBytes)} → {formatBytesClient(report.totalUncompressedBytes)}
          </p>
        </div>
        <div className="rounded-xl border border-[#E2E7EF] bg-white p-3.5 dark:border-[#1F2837] dark:bg-[#10151E]">
          <p className="text-[11px] text-[#64748B]">Anomalies Found</p>
          <p className={`mt-1 font-mono text-lg font-semibold tabular ${report.anomalies.length > 0 ? 'text-amber-600 dark:text-amber-400' : 'text-emerald-600 dark:text-emerald-400'}`}>
            {report.anomalies.length}
          </p>
          <p className="text-[10px] text-[#64748B]">{report.nestedArchivesFound.length} nested · {report.encryptedCount} encrypted</p>
        </div>
        <div className="rounded-xl border border-[#E2E7EF] bg-white p-3.5 dark:border-[#1F2837] dark:bg-[#10151E]">
          <p className="text-[11px] text-[#64748B]">Boundary Bytes</p>
          <p className="mt-1 font-mono text-sm font-semibold tabular">
            L: {report.leadingBytes} B · T: {report.trailingBytes} B
          </p>
          <p className="text-[10px] text-[#64748B]">Depth reached: {report.maxDepthReached}</p>
        </div>
      </div>

      {report.anomalies.length > 0 && (
        <section className="rounded-xl border border-amber-200 bg-amber-50/60 p-4 dark:border-amber-900/60 dark:bg-amber-950/20">
          <h3 className="flex items-center gap-2 font-display text-sm font-semibold text-amber-950 dark:text-amber-200">
            <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>Archive Security &amp; Structural Anomalies ({report.anomalies.length})</span>
          </h3>
          <div className="mt-2 max-h-44 space-y-1.5 overflow-auto text-xs">
            {report.anomalies.slice(0, 30).map((a, idx) => (
              <div key={idx} className="flex flex-wrap items-baseline gap-2 border-b border-amber-200/50 pb-1 last:border-0 dark:border-amber-900/40">
                <span className={`font-mono text-[10px] font-semibold uppercase ${a.severity === 'critical' ? 'text-red-700 dark:text-red-400' : 'text-amber-800 dark:text-amber-300'}`}>
                  {a.severity} · {a.type}
                </span>
                <span className="font-mono font-medium text-[#0F172A] dark:text-[#F1F5F9]">{a.path}</span>
                <span className="text-[#475569] dark:text-[#CBD5E1]">{a.detail}</span>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Virtualized Tree / Entry Table (handles 100k+ entries cleanly) */}
      <section className="rounded-xl border border-[#E2E7EF] bg-white p-4 dark:border-[#1F2837] dark:bg-[#10151E]">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <Archive className="h-4 w-4 text-[#1D4ED8] dark:text-[#60A5FA]" aria-hidden="true" />
            <h3 className="font-display text-sm font-semibold text-[#0F172A] dark:text-[#F1F5F9]">
              Archive Entries ({filtered.length.toLocaleString()})
            </h3>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#94A3B8]" aria-hidden="true" />
              <input
                type="search"
                value={query}
                onChange={(e) => {
                  setQuery(e.target.value);
                  setScrollTop(0);
                }}
                placeholder="Search archive paths…"
                className="h-8 w-48 rounded-lg border border-[#CBD5E1] bg-white pl-8 pr-2.5 text-xs dark:border-[#2A3446] dark:bg-[#0D121A]"
              />
            </div>
            <label className="inline-flex cursor-pointer items-center gap-1.5 text-xs text-[#475569] dark:text-[#CBD5E1]">
              <input
                type="checkbox"
                checked={onlyAnomalies}
                onChange={(e) => {
                  setOnlyAnomalies(e.target.checked);
                  setScrollTop(0);
                }}
              />
              <span>Only flagged</span>
            </label>
            <button
              type="button"
              onClick={exportCsv}
              className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-[#CBD5E1] px-2.5 text-xs font-medium hover:bg-[#F8FAFC] dark:border-[#2A3446] dark:hover:bg-[#1A2232]"
            >
              <Download className="h-3.5 w-3.5" aria-hidden="true" />
              <span>CSV</span>
            </button>
          </div>
        </div>

        <p className="mt-1.5 text-[11px] text-[#64748B] dark:text-[#94A3B8]">{report.notice}</p>

        <div
          onScroll={(e) => setScrollTop(e.currentTarget.scrollTop)}
          style={{ height: Math.min(VIEWPORT_HEIGHT, Math.max(120, filtered.length * ROW_HEIGHT)) }}
          className="mt-3 overflow-auto rounded-lg border border-[#E2E7EF] dark:border-[#1F2837]"
        >
          <div style={{ height: totalHeight, position: 'relative' }}>
            {slice.map((entry, i) => {
              const idx = startIndex + i;
              const isFlagged = entry.anomalies.some((a) => a === 'zip_slip' || a === 'zip_bomb' || a === 'symlink_escape' || a === 'crc_mismatch');
              return (
                <div
                  key={`${entry.index}-${idx}`}
                  style={{
                    position: 'absolute',
                    top: idx * ROW_HEIGHT,
                    left: 0,
                    right: 0,
                    height: ROW_HEIGHT,
                    paddingLeft: `${10 + entry.depth * 14}px`,
                  }}
                  className={`flex items-center justify-between gap-3 border-b border-[#EEF2F6] pr-3 text-xs dark:border-[#192130] ${
                    isFlagged ? 'bg-red-50/70 dark:bg-red-950/30' : ''
                  }`}
                >
                  <div className="flex min-w-0 flex-1 items-center gap-2">
                    {entry.isDirectory ? (
                      <Folder className="h-3.5 w-3.5 shrink-0 text-[#64748B]" aria-hidden="true" />
                    ) : (
                      <File className="h-3.5 w-3.5 shrink-0 text-[#1D4ED8] dark:text-[#60A5FA]" aria-hidden="true" />
                    )}
                    <span className="truncate font-mono text-[11px] text-[#0F172A] dark:text-[#F1F5F9]">
                      {entry.path}
                    </span>
                    {entry.anomalies.length > 0 && (
                      <span className="shrink-0 font-mono text-[10px] font-semibold uppercase text-amber-700 dark:text-amber-400">
                        [{entry.anomalies[0]}]
                      </span>
                    )}
                  </div>
                  <div className="flex shrink-0 items-center gap-4 font-mono text-[11px] text-[#64748B] tabular dark:text-[#94A3B8]">
                    <span className="hidden sm:inline">{entry.detectedTypeHint}</span>
                    <span>{formatBytesClient(entry.uncompressedSize)}</span>
                    <span className="hidden md:inline">{entry.ratio}:1</span>
                    <span className="hidden lg:inline">{entry.crc32Hex}</span>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </section>

      {/* Type breakdown */}
      {report.typeBreakdown.length > 0 && (
        <section className="rounded-xl border border-[#E2E7EF] bg-white p-4 text-xs dark:border-[#1F2837] dark:bg-[#10151E]">
          <h3 className="font-display text-sm font-semibold text-[#0F172A] dark:text-[#F1F5F9]">File-Type Breakdown</h3>
          <div className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-4">
            {report.typeBreakdown.slice(0, 8).map((t) => (
              <div key={t.type} className="rounded-lg border border-[#E2E7EF] px-3 py-2 dark:border-[#1F2837]">
                <p className="font-medium text-[#0F172A] dark:text-[#F1F5F9]">{t.type}</p>
                <p className="font-mono text-[11px] text-[#64748B]">{t.count} items · {formatBytesClient(t.totalBytes)}</p>
              </div>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
