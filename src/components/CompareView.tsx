import { ArrowLeftRight, X } from 'lucide-react';
import { useMemo, useState } from 'react';
import type { InspectionResult } from '../types/metadata';
import { redactSectionsClient } from '../utils/format';

interface CompareViewProps {
  reports: InspectionResult[];
  hideSensitive?: boolean;
  onClose: () => void;
}

interface DiffRow {
  key: string;
  label: string;
  valA: string;
  valB: string;
  changed: boolean;
}

function flattenForDiff(
  report: InspectionResult,
  hideSensitive: boolean
): Map<string, { label: string; value: string }> {
  const map = new Map<string, { label: string; value: string }>();
  const sections = redactSectionsClient(report.sections, hideSensitive);
  for (const section of sections) {
    if (section.id === 'raw') continue;
    for (const entry of section.entries) {
      map.set(`${section.id}:${entry.key}`, {
        label: `${section.title} · ${entry.label}`,
        value: entry.value,
      });
    }
  }
  return map;
}

export function CompareView({ reports, hideSensitive = false, onClose }: CompareViewProps) {
  const [leftId, setLeftId] = useState(reports[0]?.id ?? '');
  const [rightId, setRightId] = useState(reports[1]?.id ?? reports[0]?.id ?? '');
  const [onlyChanged, setOnlyChanged] = useState(true);

  const leftReport = reports.find((r) => r.id === leftId) ?? reports[0];
  const rightReport = reports.find((r) => r.id === rightId) ?? reports[1] ?? reports[0];

  const rows: DiffRow[] = useMemo(() => {
    if (!leftReport || !rightReport) return [];
    const mapA = flattenForDiff(leftReport, hideSensitive);
    const mapB = flattenForDiff(rightReport, hideSensitive);
    const allKeys = Array.from(new Set([...mapA.keys(), ...mapB.keys()]));

    return allKeys
      .map((key) => {
        const a = mapA.get(key);
        const b = mapB.get(key);
        const valA = a?.value ?? '—';
        const valB = b?.value ?? '—';
        return {
          key,
          label: a?.label ?? b?.label ?? key,
          valA,
          valB,
          changed: valA !== valB,
        };
      })
      .filter((row) => (!onlyChanged ? true : row.changed));
  }, [leftReport, rightReport, onlyChanged, hideSensitive]);

  if (reports.length < 2) {
    return (
      <div className="rounded-xl border border-[#E2E7EF] bg-white p-8 text-center dark:border-[#1F2837] dark:bg-[#10151E]">
        <ArrowLeftRight className="mx-auto h-7 w-7 text-[#64748B]" aria-hidden="true" />
        <h2 className="mt-3 font-display text-lg font-semibold text-[#0F172A] dark:text-[#F1F5F9]">
          Upload at least two files to compare
        </h2>
        <p className="mx-auto mt-1 max-w-md text-sm text-[#475569] dark:text-[#94A3B8]">
          Select multiple files in the dropzone or inspect another file from your history to view a
          side-by-side metadata diff.
        </p>
        <button
          type="button"
          onClick={onClose}
          className="mt-5 inline-flex min-h-[40px] items-center rounded-lg bg-[#1D4ED8] px-5 py-2 text-xs font-semibold text-white hover:bg-[#1E40AF]"
        >
          Back to Inspector
        </button>
      </div>
    );
  }

  return (
    <div className="animate-scope-in space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#E2E7EF] bg-white p-4 sm:gap-4 sm:p-5 dark:border-[#1F2837] dark:bg-[#10151E]">
        <div>
          <h1 className="font-display text-xl font-bold tracking-tight text-[#0F172A] dark:text-[#F1F5F9]">
            Compare Files Side-by-Side
          </h1>
          <p className="mt-0.5 text-xs text-[#64748B] dark:text-[#94A3B8]">
            {rows.length} {onlyChanged ? 'differing' : 'total'} metadata fields across selected files
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <label className="inline-flex cursor-pointer items-center gap-2 text-xs font-medium text-[#334155] dark:text-[#CBD5E1]">
            <input
              type="checkbox"
              checked={onlyChanged}
              onChange={(e) => setOnlyChanged(e.target.checked)}
              className="h-4 w-4 rounded border-[#CBD5E1] text-[#1D4ED8] focus:ring-[#1D4ED8]"
            />
            <span>Show only changed</span>
          </label>
          <button
            type="button"
            onClick={onClose}
            className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-[#CBD5E1] bg-white px-3.5 py-1.5 text-xs font-medium text-[#0F172A] hover:bg-[#F8FAFC] dark:border-[#2A3446] dark:bg-[#1A2232] dark:text-[#F1F5F9]"
          >
            <X className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Close</span>
          </button>
        </div>
      </div>

      {/* File selectors */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <div className="rounded-xl border border-[#E2E7EF] bg-white p-4 dark:border-[#1F2837] dark:bg-[#10151E]">
          <label htmlFor="compare-left" className="block text-[11px] font-semibold text-[#64748B] dark:text-[#94A3B8]">
            File A
          </label>
          <select
            id="compare-left"
            value={leftId}
            onChange={(e) => setLeftId(e.target.value)}
            className="mt-1.5 h-10 w-full rounded-lg border border-[#CBD5E1] bg-white px-3 text-[16px] text-[#0F172A] sm:text-sm dark:border-[#2A3446] dark:bg-[#151C28] dark:text-[#F1F5F9]"
          >
            {reports.map((r) => (
              <option key={r.id} value={r.id}>
                {r.file.name} ({r.file.sizeFormatted})
              </option>
            ))}
          </select>
        </div>

        <div className="rounded-xl border border-[#E2E7EF] bg-white p-4 dark:border-[#1F2837] dark:bg-[#10151E]">
          <label htmlFor="compare-right" className="block text-[11px] font-semibold text-[#64748B] dark:text-[#94A3B8]">
            File B
          </label>
          <select
            id="compare-right"
            value={rightId}
            onChange={(e) => setRightId(e.target.value)}
            className="mt-1.5 h-10 w-full rounded-lg border border-[#CBD5E1] bg-white px-3 text-[16px] text-[#0F172A] sm:text-sm dark:border-[#2A3446] dark:bg-[#151C28] dark:text-[#F1F5F9]"
          >
            {reports.map((r) => (
              <option key={r.id} value={r.id}>
                {r.file.name} ({r.file.sizeFormatted})
              </option>
            ))}
          </select>
        </div>
      </div>

      {/* Diff Table */}
      <div className="overflow-x-auto rounded-xl border border-[#E2E7EF] bg-white scope-scroll dark:border-[#1F2837] dark:bg-[#10151E]">
        <table className="w-full min-w-[520px] text-left text-xs">
          <thead className="border-b border-[#E2E7EF] bg-[#F8FAFC] dark:border-[#1F2837] dark:bg-[#141B26]">
            <tr>
              <th className="w-[180px] px-3 py-3 font-semibold text-[#475569] sm:w-[240px] sm:px-4 dark:text-[#94A3B8]">Field</th>
              <th className="px-3 py-3 font-semibold text-[#0F172A] sm:px-4 dark:text-[#F1F5F9]">{leftReport.file.name}</th>
              <th className="px-3 py-3 font-semibold text-[#0F172A] sm:px-4 dark:text-[#F1F5F9]">{rightReport.file.name}</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[#EEF2F6] dark:divide-[#192130]">
            {rows.map((row) => (
              <tr
                key={row.key}
                className={
                  !onlyChanged && row.changed
                    ? 'bg-amber-50/50 dark:bg-amber-950/25'
                    : ''
                }
              >
                <td className="px-4 py-2.5 font-medium text-[#475569] dark:text-[#94A3B8]">{row.label}</td>
                <td className="break-all px-4 py-2.5 font-mono text-[11px] text-[#0F172A] dark:text-[#F1F5F9]">
                  {row.valA}
                </td>
                <td className="break-all px-4 py-2.5 font-mono text-[11px] text-[#0F172A] dark:text-[#F1F5F9]">
                  {row.valB}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
