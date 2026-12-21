import { BookOpen, Search, X } from 'lucide-react';
import { useMemo, useState } from 'react';
import {
  DICTIONARY_CATEGORIES,
  type DictionaryCategory,
  METADATA_DICTIONARY,
} from '../data/metadataDictionary';

interface MetadataDictionaryModalProps {
  open: boolean;
  onClose: () => void;
}

export function MetadataDictionaryModal({ open, onClose }: MetadataDictionaryModalProps) {
  const [query, setQuery] = useState('');
  const [activeCategory, setActiveCategory] = useState<'All' | DictionaryCategory>('All');

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return METADATA_DICTIONARY.filter((d) => {
      if (activeCategory !== 'All' && d.category !== activeCategory) return false;
      if (!q) return true;
      return `${d.tagId} ${d.name} ${d.group} ${d.category} ${d.standard} ${d.meaning} ${d.origin}`
        .toLowerCase()
        .includes(q);
    });
  }, [query, activeCategory]);

  if (!open) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Metadata dictionary"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-xs"
      onClick={onClose}
    >
      <div
        className="flex max-h-[84vh] w-full max-w-4xl flex-col rounded-xl border border-[#E2E7EF] bg-white shadow-2xl dark:border-[#2A3446] dark:bg-[#10151E]"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-[#E2E7EF] px-5 py-4 dark:border-[#1F2837]">
          <div className="flex items-center gap-2">
            <BookOpen className="h-4 w-4 text-[#1D4ED8] dark:text-[#60A5FA]" aria-hidden="true" />
            <h2 className="font-display text-base font-semibold text-[#0F172A] dark:text-[#F1F5F9]">
              Metadata Dictionary ({filtered.length} of {METADATA_DICTIONARY.length})
            </h2>
          </div>
          <button type="button" onClick={onClose} aria-label="Close dictionary" className="text-[#64748B] hover:text-[#0F172A] dark:hover:text-[#F1F5F9]">
            <X className="h-5 w-5" aria-hidden="true" />
          </button>
        </div>

        <div className="space-y-2.5 border-b border-[#E2E7EF] px-5 py-3 dark:border-[#1F2837]">
          <div className="relative">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#94A3B8]" aria-hidden="true" />
            <input
              type="search"
              autoFocus
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search tag ID, name, standard (EXIF, C2PA, SHA3, pHash, PDF, ZipSlip, BLAKE3…)"
              className="h-9 w-full rounded-lg border border-[#CBD5E1] bg-white pl-9 pr-3 text-xs dark:border-[#2A3446] dark:bg-[#0D121A] dark:text-[#F1F5F9]"
            />
          </div>
          <div className="flex flex-wrap gap-1.5" role="tablist" aria-label="Filter dictionary by category">
            {(['All', ...DICTIONARY_CATEGORIES] as const).map((cat) => {
              const selected = activeCategory === cat;
              return (
                <button
                  key={cat}
                  type="button"
                  role="tab"
                  aria-selected={selected}
                  onClick={() => setActiveCategory(cat)}
                  className={`rounded-md px-2.5 py-1 text-[11px] font-medium transition-colors ${
                    selected
                      ? 'bg-[#1D4ED8] text-white dark:bg-[#2563EB]'
                      : 'bg-[#F1F5F9] text-[#475569] hover:bg-[#E2E8F0] dark:bg-[#1A2232] dark:text-[#94A3B8] dark:hover:bg-[#253046]'
                  }`}
                >
                  {cat}
                </button>
              );
            })}
          </div>
        </div>

        <div className="flex-1 overflow-auto p-5">
          {filtered.length === 0 ? (
            <div className="py-12 text-center text-xs text-[#64748B] dark:text-[#94A3B8]">
              No tags matched &ldquo;{query}&rdquo;{activeCategory !== 'All' ? ` in ${activeCategory}` : ''}.
            </div>
          ) : (
            <table className="w-full text-left text-xs">
              <thead className="border-b border-[#E2E7EF] text-[11px] text-[#64748B] dark:border-[#1F2837]">
                <tr>
                  <th className="py-2 pr-3">Tag ID</th>
                  <th className="py-2 pr-3">Name &amp; Group</th>
                  <th className="py-2 pr-3">Type / Standard</th>
                  <th className="py-2 pr-3">Origin</th>
                  <th className="py-2">Meaning</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#EEF2F6] dark:divide-[#192130]">
                {filtered.map((item) => (
                  <tr key={`${item.group}-${item.tagId}`}>
                    <td className="py-2.5 pr-3 font-mono text-[11px] whitespace-nowrap text-[#1D4ED8] dark:text-[#60A5FA]">{item.tagId}</td>
                    <td className="py-2.5 pr-3">
                      <p className="font-medium text-[#0F172A] dark:text-[#F1F5F9]">{item.name}</p>
                      <p className="text-[10px] text-[#64748B]">{item.group}</p>
                    </td>
                    <td className="py-2.5 pr-3 text-[11px] text-[#475569] dark:text-[#CBD5E1]">
                      <p>{item.dataType}{item.unit ? ` (${item.unit})` : ''}</p>
                      <p className="text-[10px] text-[#64748B]">{item.standard}</p>
                    </td>
                    <td className="py-2.5 pr-3 font-mono text-[10px] uppercase text-[#64748B]">{item.origin}</td>
                    <td className="py-2.5 text-[#475569] dark:text-[#CBD5E1]">{item.meaning}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </div>
    </div>
  );
}
