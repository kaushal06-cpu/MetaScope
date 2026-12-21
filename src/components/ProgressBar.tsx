import { Loader2, X } from 'lucide-react';
import { formatBytesClient } from '../utils/validation';

interface ProgressBarProps {
  fileName: string;
  fileSize: number;
  phase: 'uploading' | 'verifying' | 'extracting' | 'analyzing' | 'building';
  percent: number;
  detail?: string;
  batchLabel?: string;
  etaSeconds?: number | null;
  onCancel?: () => void;
}

const STEPS: Array<{ id: ProgressBarProps['phase']; label: string }> = [
  { id: 'uploading', label: 'Uploading' },
  { id: 'verifying', label: 'Verifying' },
  { id: 'extracting', label: 'Extracting' },
  { id: 'analyzing', label: 'Analyzing' },
  { id: 'building', label: 'Building' },
];

function formatEta(seconds: number): string {
  if (seconds < 60) return `~${seconds}s left`;
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return s > 0 ? `~${m}m ${s}s left` : `~${m}m left`;
}

export function ProgressBar({
  fileName,
  fileSize,
  phase,
  percent,
  detail,
  batchLabel,
  etaSeconds,
  onCancel,
}: ProgressBarProps) {
  const activeIdx = Math.max(0, STEPS.findIndex((s) => s.id === phase));
  const clamped =
    phase === 'uploading'
      ? Math.max(4, Math.min(100, percent))
      : Math.max(55, Math.min(99, 55 + activeIdx * 11));

  return (
    <div
      role="status"
      aria-live="polite"
      className="animate-scope-in rounded-xl border border-[#E2E7EF] bg-white p-6 sm:p-8 dark:border-[#1F2837] dark:bg-[#10151E]"
    >
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0">
          <div className="flex items-center gap-2.5 text-sm font-medium text-[#1D4ED8] dark:text-[#60A5FA]">
            <Loader2 className="h-4 w-4 animate-spin shrink-0" aria-hidden="true" />
            <span>
              {STEPS[activeIdx]?.label ?? 'Processing'}
              {batchLabel ? ` (${batchLabel})` : '…'}
            </span>
          </div>
          <p className="mt-1.5 truncate font-display text-base font-semibold text-[#0F172A] dark:text-[#F1F5F9]">
            {fileName}
          </p>
          <p className="mt-0.5 font-mono text-xs text-[#64748B] tabular dark:text-[#94A3B8]">
            {formatBytesClient(fileSize)}
            {detail ? ` · ${detail}` : ''}
            {typeof etaSeconds === 'number' && etaSeconds > 0 ? ` · ${formatEta(etaSeconds)}` : ''}
          </p>
        </div>
        <div className="flex items-center gap-3 shrink-0">
          <span className="font-mono text-xl font-semibold text-[#0F172A] tabular dark:text-[#F1F5F9]">
            {Math.round(clamped)}%
          </span>
          {onCancel && (
            <button
              type="button"
              onClick={onCancel}
              aria-label="Cancel inspection"
              className="inline-flex h-8 items-center gap-1 rounded-lg border border-[#CBD5E1] px-2.5 text-xs font-medium text-[#475569] hover:bg-[#F1F5F9] dark:border-[#2A3446] dark:text-[#CBD5E1] dark:hover:bg-[#1A2232]"
            >
              <X className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Cancel</span>
            </button>
          )}
        </div>
      </div>

      <div
        className="mt-5 h-2 w-full overflow-hidden rounded-full bg-[#E2E8F0] dark:bg-[#1E293B]"
        role="progressbar"
        aria-valuenow={Math.round(clamped)}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-label="Forensic inspection progress"
      >
        <div
          className="h-full origin-left rounded-full bg-[#1D4ED8] transition-transform duration-200 ease-out dark:bg-[#3B82F6]"
          style={{ transform: `scaleX(${clamped / 100})` }}
        />
      </div>

      <div className="mt-4 grid grid-cols-2 gap-2 text-xs sm:grid-cols-5">
        {STEPS.map((step, i) => (
          <span
            key={step.id}
            className={
              i <= activeIdx
                ? 'font-medium text-[#1D4ED8] dark:text-[#60A5FA]'
                : 'text-[#94A3B8] dark:text-[#64748B]'
            }
          >
            {i + 1}. {step.label}
          </span>
        ))}
      </div>

      <div className="mt-6 space-y-2.5 border-t border-[#E2E7EF] pt-5 dark:border-[#1F2837]">
        <div className="h-3 w-3/4 rounded bg-[#E2E8F0] animate-scope-pulse dark:bg-[#1E293B]" />
        <div className="h-3 w-1/2 rounded bg-[#E2E8F0] animate-scope-pulse dark:bg-[#1E293B]" />
        <div className="h-3 w-2/3 rounded bg-[#E2E8F0] animate-scope-pulse dark:bg-[#1E293B]" />
      </div>
    </div>
  );
}
