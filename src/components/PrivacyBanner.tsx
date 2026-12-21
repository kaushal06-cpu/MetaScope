import { Eye, EyeOff, ShieldAlert, ShieldCheck } from 'lucide-react';
import type { PrivacySummary } from '../types/metadata';

interface PrivacyBannerProps {
  privacy: PrivacySummary;
  hideSensitive: boolean;
  onToggleHideSensitive: (next: boolean) => void;
}

export function PrivacyBanner({
  privacy,
  hideSensitive,
  onToggleHideSensitive,
}: PrivacyBannerProps) {
  if (!privacy.hasSensitiveData) {
    return (
      <div className="flex items-center gap-3 rounded-xl border border-[#E2E6EC] bg-white px-5 py-4 text-sm text-[#334155] dark:border-[#1F2735] dark:bg-[#11161F] dark:text-[#CBD5E1]">
        <ShieldCheck className="h-5 w-5 shrink-0 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
        <div>
          <span className="font-semibold text-[#0F172A] dark:text-[#F1F5F9]">
            No GPS or device identifiers detected.
          </span>{' '}
          This file does not appear to contain location, serial number, or camera ownership tags.
        </div>
      </div>
    );
  }

  const riskLabel =
    privacy.riskLevel === 'high'
      ? 'High privacy notice'
      : privacy.riskLevel === 'medium'
        ? 'Medium privacy notice'
        : 'Low privacy notice';

  return (
    <div
      role="region"
      aria-label="Privacy warning and redaction controls"
      className={`rounded-xl border px-5 py-4 transition-colors ${
        hideSensitive
          ? 'border-[#BFDBFE] bg-[#EFF6FF] dark:border-[#1E3A8A] dark:bg-[#172554]/35'
          : 'border-amber-300 bg-amber-50/80 dark:border-amber-700/60 dark:bg-amber-950/30'
      }`}
    >
      <div className="flex flex-col gap-4 md:flex-row md:items-center md:justify-between">
        <div className="flex items-start gap-3">
          {hideSensitive ? (
            <ShieldCheck className="mt-0.5 h-5 w-5 shrink-0 text-[#1D4ED8] dark:text-[#60A5FA]" aria-hidden="true" />
          ) : (
            <ShieldAlert className="mt-0.5 h-5 w-5 shrink-0 text-amber-700 dark:text-amber-400" aria-hidden="true" />
          )}
          <div className="min-w-0">
            <h3
              className={`font-display text-sm font-semibold ${
                hideSensitive
                  ? 'text-[#1E3A8A] dark:text-[#BFDBFE]'
                  : 'text-amber-900 dark:text-amber-200'
              }`}
            >
              {hideSensitive
                ? 'Sensitive fields hidden for exports'
                : `${riskLabel} · ${privacy.findings.length} ${
                    privacy.findings.length === 1 ? 'risk group' : 'risk groups'
                  } found`}
            </h3>
            <p
              className={`mt-1 text-xs leading-relaxed ${
                hideSensitive
                  ? 'text-[#1E40AF] dark:text-[#93C5FD]'
                  : 'text-amber-800 dark:text-amber-300/90'
              }`}
            >
              {hideSensitive
                ? 'GPS coordinates, device make/model, lens identifiers, serial numbers, creator info, and software tags will be replaced with "[Redacted for privacy]" in PDF and JSON exports.'
                : privacy.findings.map((f) => f.title).join(' · ')}
            </p>
          </div>
        </div>

        <button
          type="button"
          aria-pressed={hideSensitive}
          onClick={() => onToggleHideSensitive(!hideSensitive)}
          className={`inline-flex min-h-[42px] items-center justify-center gap-2 rounded-lg px-4 py-2 text-xs font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#1D4ED8] whitespace-nowrap shrink-0 ${
            hideSensitive
              ? 'bg-[#1D4ED8] text-white hover:bg-[#1E40AF] dark:bg-[#2563EB] dark:hover:bg-[#1D4ED8]'
              : 'border border-amber-400 bg-white text-amber-900 hover:bg-amber-100/60 dark:border-amber-600/70 dark:bg-[#1A2232] dark:text-amber-200 dark:hover:bg-[#232E42]'
          }`}
        >
          {hideSensitive ? (
            <>
              <Eye className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span>Show sensitive fields</span>
            </>
          ) : (
            <>
              <EyeOff className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span>Hide sensitive fields in PDF</span>
            </>
          )}
        </button>
      </div>
    </div>
  );
}
