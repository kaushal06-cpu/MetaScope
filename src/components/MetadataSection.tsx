import { AlertTriangle, Check, ChevronDown, Copy, ExternalLink, Info } from 'lucide-react';
import { useState } from 'react';
import type { MetadataSectionGroup } from '../types/metadata';
import { isSensitiveKey } from '../utils/format';

interface MetadataSectionProps {
  section: MetadataSectionGroup;
  hideSensitive: boolean;
  valueMode: 'interpreted' | 'raw';
  defaultOpen?: boolean;
}

const REDACTED_TEXT = '[Redacted for privacy]';

export function MetadataSection({
  section,
  hideSensitive,
  valueMode,
  defaultOpen = true,
}: MetadataSectionProps) {
  const [open, setOpen] = useState(defaultOpen);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const handleCopyValue = async (key: string, value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedKey(key);
      window.setTimeout(() => setCopiedKey(null), 1500);
    } catch {
      // Clipboard may be unavailable
    }
  };

  if (section.entries.length === 0) return null;

  return (
    <section
      id={`section-${section.id}`}
      className="scroll-mt-24 overflow-hidden rounded-xl border border-[#E2E7EF] bg-white dark:border-[#1F2837] dark:bg-[#10151E]"
    >
      <button
        type="button"
        onClick={() => setOpen((prev) => !prev)}
        aria-expanded={open}
        className="flex w-full items-center justify-between gap-3 px-4 py-3.5 text-left transition-colors hover:bg-[#F8FAFC] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[#1D4ED8] sm:gap-4 sm:px-5 sm:py-4 dark:hover:bg-[#151C28]"
      >
        <div className="min-w-0">
          <div className="flex items-baseline gap-2.5">
            <h3 className="font-display text-sm font-semibold text-[#0F172A] dark:text-[#F1F5F9]">
              {section.title}
            </h3>
            <span className="font-mono text-xs text-[#64748B] tabular dark:text-[#94A3B8]">
              {section.entries.length} {section.entries.length === 1 ? 'field' : 'fields'}
            </span>
          </div>
          <p className="mt-0.5 text-xs text-[#64748B] dark:text-[#94A3B8]">{section.subtitle}</p>
        </div>
        <ChevronDown
          className={`h-4 w-4 shrink-0 text-[#64748B] transition-transform duration-150 dark:text-[#94A3B8] ${
            open ? 'rotate-180' : ''
          }`}
          aria-hidden="true"
        />
      </button>

      {open && (
        <div className="border-t border-[#E2E7EF] dark:border-[#1F2837]">
          <dl className="divide-y divide-[#EEF2F6] dark:divide-[#192130]">
            {section.entries.map((entry) => {
              const isRedacted =
                hideSensitive &&
                (section.id === 'gps' ||
                  section.id === 'software' ||
                  Boolean(entry.sensitive) ||
                  isSensitiveKey(entry.key) ||
                  (entry.tag ? isSensitiveKey(`${entry.group ?? ''}:${entry.tag}`) : false));
              const chosenValue =
                valueMode === 'raw'
                  ? entry.rawValue ?? entry.value
                  : entry.interpretedValue ?? entry.value;
              const displayValue = isRedacted ? REDACTED_TEXT : chosenValue;
              const isMapsLink =
                entry.key === 'gps.googleMapsUrl' &&
                !isRedacted &&
                valueMode === 'interpreted' &&
                /^https:\/\/www\.google\.com\/maps\?/.test(entry.value);

              return (
                <div
                  key={entry.key}
                  className="group grid grid-cols-1 gap-1.5 px-4 py-3 transition-colors hover:bg-[#F8FAFC] sm:grid-cols-[220px_1fr_32px] sm:items-start sm:gap-4 sm:px-5 dark:hover:bg-[#141B26]"
                >
                  <dt className="min-w-0 sm:pt-0.5">
                    <div className="flex flex-wrap items-center gap-1.5 text-xs font-medium text-[#334155] dark:text-[#CBD5E1]">
                      <span className="break-words sm:truncate">{entry.label}</span>
                      {entry.description && (
                        <span
                          title={entry.description}
                          className="inline-flex text-[#94A3B8] hover:text-[#475569] dark:hover:text-[#E2E8F0]"
                        >
                          <Info className="h-3 w-3" aria-hidden="true" />
                        </span>
                      )}
                      {entry.sensitive && !isRedacted && (
                        <span className="text-[10px] font-semibold text-amber-700 dark:text-amber-400">
                          · Sensitive
                        </span>
                      )}
                    </div>
                    <div className="mt-0.5 flex flex-wrap items-center gap-x-1.5 font-mono text-[10px] text-[#64748B] dark:text-[#7C8CA4]">
                      {entry.group && <span>{entry.group}</span>}
                      {entry.tagId && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span>{entry.tagId}</span>
                        </>
                      )}
                      {entry.source && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span>{entry.source}</span>
                        </>
                      )}
                      {entry.origin === 'derived' && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="font-semibold text-[#1D4ED8] dark:text-[#60A5FA]">
                            Derived
                          </span>
                        </>
                      )}
                    </div>
                  </dt>

                  <dd className="min-w-0">
                    <div
                      className={`break-all text-sm leading-relaxed sm:break-words ${
                        entry.mono || valueMode === 'raw' ? 'font-mono text-xs tabular' : ''
                      } ${
                        isRedacted
                          ? 'italic text-[#64748B]'
                          : 'text-[#0F172A] dark:text-[#F1F5F9]'
                      }`}
                    >
                      {isMapsLink ? (
                        <a
                          href={entry.value}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1.5 text-[#1D4ED8] underline underline-offset-2 hover:text-[#1E40AF] dark:text-[#60A5FA]"
                        >
                          <span className="break-all">{entry.value}</span>
                          <ExternalLink className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                        </a>
                      ) : (
                        displayValue
                      )}
                    </div>

                    {entry.conflict && entry.conflict.length > 1 && !isRedacted && (
                      <div className="mt-1.5 inline-flex flex-wrap items-center gap-2 rounded-md border border-amber-300 bg-amber-50 px-2.5 py-1 text-[11px] text-amber-900 dark:border-amber-700/60 dark:bg-amber-950/40 dark:text-amber-200">
                        <AlertTriangle className="h-3 w-3 shrink-0" aria-hidden="true" />
                        <span className="font-semibold">Conflict:</span>
                        {entry.conflict.map((c, idx) => (
                          <span key={`${c.source}-${idx}`} className="font-mono">
                            {c.source}={c.value}
                          </span>
                        ))}
                      </div>
                    )}
                  </dd>

                  <div className="flex justify-start sm:justify-end">
                    {!isRedacted && (
                      <button
                        type="button"
                        onClick={() => void handleCopyValue(entry.key, chosenValue)}
                        aria-label={`Copy ${entry.label}`}
                        className="inline-flex h-8 w-8 items-center justify-center rounded-md text-[#64748B] transition-opacity hover:bg-[#E2E8F0] hover:text-[#0F172A] focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#1D4ED8] sm:h-7 sm:w-7 sm:opacity-0 sm:group-hover:opacity-100 dark:text-[#94A3B8] dark:hover:bg-[#1E293B] dark:hover:text-[#F1F5F9]"
                      >
                        {copiedKey === entry.key ? (
                          <Check className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
                        ) : (
                          <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                        )}
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </dl>
        </div>
      )}
    </section>
  );
}
