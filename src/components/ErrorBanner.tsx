import { AlertTriangle, RotateCcw } from 'lucide-react';

interface ErrorBannerProps {
  title?: string;
  message: string;
  onRetry: () => void;
}

export function ErrorBanner({
  title = 'Unable to inspect this file',
  message,
  onRetry,
}: ErrorBannerProps) {
  return (
    <div
      role="alert"
      className="animate-scope-in rounded-xl border border-red-200 bg-white p-6 dark:border-red-900/60 dark:bg-[#11161F]"
    >
      <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
        <div className="flex items-start gap-3">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-red-50 text-red-600 dark:bg-red-950/50 dark:text-red-400">
            <AlertTriangle className="h-5 w-5" aria-hidden="true" />
          </div>
          <div>
            <h3 className="font-display text-base font-semibold text-[#0F172A] dark:text-[#F1F5F9]">
              {title}
            </h3>
            <p className="mt-1 max-w-2xl text-sm leading-relaxed text-[#475569] dark:text-[#94A3B8]">
              {message}
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={onRetry}
          className="inline-flex min-h-[40px] items-center justify-center gap-2 rounded-lg border border-[#CBD5E1] bg-white px-4 py-2 text-sm font-medium text-[#0F172A] transition-colors hover:bg-[#F8FAFC] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#1D4ED8] dark:border-[#2A3446] dark:bg-[#1A2232] dark:text-[#F1F5F9] dark:hover:bg-[#232E42] whitespace-nowrap shrink-0"
        >
          <RotateCcw className="h-4 w-4" aria-hidden="true" />
          <span>Try another file</span>
        </button>
      </div>
    </div>
  );
}
