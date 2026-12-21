import { Check, Copy, Download } from 'lucide-react';
import { useMemo, useState } from 'react';
import type { InspectionResult } from '../types/metadata';
import { triggerBlobDownload } from '../utils/api';
import {
  buildCsvExportPayload,
  buildExportFilename,
  buildHtmlExportPayload,
  buildJsonExportPayload,
} from '../utils/format';

interface JsonPanelProps {
  report: InspectionResult;
  hideSensitive: boolean;
  valueMode: 'interpreted' | 'raw';
}

export function JsonPanel({ report, hideSensitive, valueMode }: JsonPanelProps) {
  const [copied, setCopied] = useState(false);
  const formatted = useMemo(
    () => buildJsonExportPayload(report, hideSensitive),
    [report, hideSensitive]
  );

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(formatted);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      // Ignore
    }
  };

  const downloadJson = () => {
    triggerBlobDownload(
      new Blob([formatted], { type: 'application/json;charset=utf-8' }),
      buildExportFilename(report.file.name, 'json', hideSensitive)
    );
  };

  const downloadCsv = () => {
    const csv = buildCsvExportPayload(report, hideSensitive, valueMode);
    triggerBlobDownload(
      new Blob([csv], { type: 'text/csv;charset=utf-8' }),
      buildExportFilename(report.file.name, 'csv', hideSensitive)
    );
  };

  const downloadHtml = () => {
    const html = buildHtmlExportPayload(report, hideSensitive, valueMode);
    triggerBlobDownload(
      new Blob([html], { type: 'text/html;charset=utf-8' }),
      buildExportFilename(report.file.name, 'html', hideSensitive)
    );
  };

  return (
    <section className="overflow-hidden rounded-xl border border-[#E2E7EF] bg-white dark:border-[#1F2837] dark:bg-[#10151E]">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#E2E7EF] px-5 py-4 dark:border-[#1F2837]">
        <div>
          <h3 className="font-display text-sm font-semibold text-[#0F172A] dark:text-[#F1F5F9]">
            Raw JSON &amp; Structured Exports
          </h3>
          <p className="mt-0.5 text-xs text-[#64748B] dark:text-[#94A3B8]">
            {hideSensitive
              ? 'Redacted export: raw ExifTool maps, IPTC, XMP packets, and GPS fields are scrubbed.'
              : 'Full forensic output including ExifTool raw/interpreted tags, hashes, conflicts, and insights.'}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => void handleCopy()}
            className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border border-[#CBD5E1] bg-white px-3 py-1.5 text-xs font-medium text-[#0F172A] hover:bg-[#F8FAFC] dark:border-[#2A3446] dark:bg-[#1A2232] dark:text-[#F1F5F9]"
          >
            {copied ? <Check className="h-3.5 w-3.5 text-emerald-600" /> : <Copy className="h-3.5 w-3.5" />}
            <span>{copied ? 'Copied' : 'Copy JSON'}</span>
          </button>
          <button
            type="button"
            onClick={downloadJson}
            className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border border-[#CBD5E1] bg-white px-3 py-1.5 text-xs font-medium text-[#0F172A] hover:bg-[#F8FAFC] dark:border-[#2A3446] dark:bg-[#1A2232] dark:text-[#F1F5F9]"
          >
            <Download className="h-3.5 w-3.5" />
            <span>JSON</span>
          </button>
          <button
            type="button"
            onClick={downloadCsv}
            className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border border-[#CBD5E1] bg-white px-3 py-1.5 text-xs font-medium text-[#0F172A] hover:bg-[#F8FAFC] dark:border-[#2A3446] dark:bg-[#1A2232] dark:text-[#F1F5F9]"
          >
            <Download className="h-3.5 w-3.5" />
            <span>CSV</span>
          </button>
          <button
            type="button"
            onClick={downloadHtml}
            className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border border-[#CBD5E1] bg-white px-3 py-1.5 text-xs font-medium text-[#0F172A] hover:bg-[#F8FAFC] dark:border-[#2A3446] dark:bg-[#1A2232] dark:text-[#F1F5F9]"
          >
            <Download className="h-3.5 w-3.5" />
            <span>HTML</span>
          </button>
        </div>
      </div>

      <pre className="scope-scroll max-h-[540px] overflow-auto bg-[#0B0F17] p-5 font-mono text-xs leading-relaxed text-[#E2E8F0]">
        <code>{formatted}</code>
      </pre>
    </section>
  );
}
