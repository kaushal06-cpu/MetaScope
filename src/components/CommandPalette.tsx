import { Search, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';

export interface CommandItem {
  id: string;
  label: string;
  category: string;
  hint?: string;
  onRun: () => void;
}

interface CommandPaletteProps {
  open: boolean;
  items: CommandItem[];
  onClose: () => void;
}

export function CommandPalette({ open, items, onClose }: CommandPaletteProps) {
  const [query, setQuery] = useState('');
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (open) {
      setQuery('');
      window.setTimeout(() => inputRef.current?.focus(), 20);
    }
  }, [open]);

  if (!open) return null;

  const q = query.trim().toLowerCase();
  const filtered = q
    ? items.filter(
        (item) =>
          item.label.toLowerCase().includes(q) ||
          item.category.toLowerCase().includes(q) ||
          (item.hint ?? '').toLowerCase().includes(q)
      )
    : items;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Command palette"
      className="fixed inset-0 z-50 flex items-start justify-center bg-black/55 px-4 pt-[12vh] backdrop-blur-xs"
      onClick={onClose}
    >
      <div
        className="w-full max-w-xl overflow-hidden rounded-xl border border-[#E2E7EF] bg-white shadow-2xl dark:border-[#1F2837] dark:bg-[#10151E]"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center gap-3 border-b border-[#E2E7EF] px-4 py-3 dark:border-[#1F2837]">
          <Search className="h-4 w-4 shrink-0 text-[#64748B]" aria-hidden="true" />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') onClose();
              if (e.key === 'Enter' && filtered[0]) {
                filtered[0].onRun();
                onClose();
              }
            }}
            placeholder="Search sections, actions, or metadata commands…"
            className="w-full bg-transparent text-sm text-[#0F172A] placeholder:text-[#94A3B8] focus:outline-none dark:text-[#F1F5F9]"
          />
          <button
            type="button"
            onClick={onClose}
            aria-label="Close command palette"
            className="rounded p-1 text-[#64748B] hover:bg-[#F1F5F9] dark:hover:bg-[#1E293B]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <ul className="max-h-[340px] overflow-y-auto p-2 scope-scroll">
          {filtered.length === 0 ? (
            <li className="px-3 py-6 text-center text-xs text-[#64748B] dark:text-[#94A3B8]">
              No matching commands found.
            </li>
          ) : (
            filtered.map((item) => (
              <li key={item.id}>
                <button
                  type="button"
                  onClick={() => {
                    item.onRun();
                    onClose();
                  }}
                  className="flex w-full items-center justify-between gap-3 rounded-lg px-3 py-2.5 text-left text-sm transition-colors hover:bg-[#F1F5F9] dark:hover:bg-[#1A2232]"
                >
                  <div>
                    <p className="font-medium text-[#0F172A] dark:text-[#F1F5F9]">{item.label}</p>
                    <p className="text-[11px] text-[#64748B] dark:text-[#94A3B8]">{item.category}</p>
                  </div>
                  {item.hint && (
                    <span className="font-mono text-[10px] text-[#64748B] dark:text-[#94A3B8]">
                      {item.hint}
                    </span>
                  )}
                </button>
              </li>
            ))
          )}
        </ul>
      </div>
    </div>
  );
}
