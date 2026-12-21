import { Check, Copy } from 'lucide-react';
import { useState } from 'react';
import type { FileStructureInfo } from '../types/metadata';

interface HexStructurePanelProps {
  structure: FileStructureInfo;
  xmpPacketXml: string | null;
  hideSensitive: boolean;
}

export function HexStructurePanel({
  structure,
  xmpPacketXml,
  hideSensitive,
}: HexStructurePanelProps) {
  const [copiedHex, setCopiedHex] = useState(false);
  const [copiedXmp, setCopiedXmp] = useState(false);

  const entropyPercent = Math.min(100, Math.round((structure.entropy / 8) * 100));

  const copyText = async (text: string, which: 'hex' | 'xmp') => {
    try {
      await navigator.clipboard.writeText(text);
      if (which === 'hex') {
        setCopiedHex(true);
        window.setTimeout(() => setCopiedHex(false), 1500);
      } else {
        setCopiedXmp(true);
        window.setTimeout(() => setCopiedXmp(false), 1500);
      }
    } catch {
      // Ignore
    }
  };

  return (
    <div id="section-hex" className="scroll-mt-24 space-y-4">
      {/* Binary Entropy & Structure Segments */}
      <section className="overflow-hidden rounded-xl border border-[#E2E7EF] bg-white p-5 dark:border-[#1F2837] dark:bg-[#10151E]">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <div>
            <h3 className="font-display text-sm font-semibold text-[#0F172A] dark:text-[#F1F5F9]">
              Binary Structure &amp; Entropy
            </h3>
            <p className="mt-0.5 text-xs text-[#64748B] dark:text-[#94A3B8]">
              Header segments, atoms, chunks, and Shannon entropy across the first 64 KB
            </p>
          </div>
          <span className="font-mono text-sm font-semibold text-[#0F172A] tabular dark:text-[#F1F5F9]">
            {structure.entropy.toFixed(3)} / 8.000 bits/byte
          </span>
        </div>

        <div className="mt-3 h-2 w-full overflow-hidden rounded-full bg-[#E2E8F0] dark:bg-[#1E293B]">
          <div
            className="h-full rounded-full bg-[#1D4ED8] dark:bg-[#3B82F6]"
            style={{ width: `${entropyPercent}%` }}
          />
        </div>
        <p className="mt-1.5 text-xs text-[#64748B] dark:text-[#94A3B8]">{structure.entropyLabel}</p>

        {structure.segments.length > 0 && (
          <div className="mt-5 overflow-x-auto border-t border-[#E2E7EF] pt-4 dark:border-[#1F2837]">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-[#E2E7EF] text-[#64748B] dark:border-[#1F2837] dark:text-[#94A3B8]">
                  <th className="pb-2 pr-4 font-medium">Offset</th>
                  <th className="pb-2 pr-4 font-medium">Segment / Box</th>
                  <th className="pb-2 pr-4 font-medium">Size</th>
                  <th className="pb-2 font-medium">Details</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#EEF2F6] dark:divide-[#192130]">
                {structure.segments.map((seg, i) => (
                  <tr key={`${seg.offset}-${seg.name}-${i}`}>
                    <td className="py-2 pr-4 font-mono text-[11px] text-[#64748B] tabular dark:text-[#94A3B8]">
                      {seg.offset}
                    </td>
                    <td className="py-2 pr-4 font-mono text-[11px] font-medium text-[#0F172A] dark:text-[#F1F5F9]">
                      {seg.name}
                    </td>
                    <td className="py-2 pr-4 font-mono text-[11px] text-[#475569] tabular dark:text-[#CBD5E1]">
                      {seg.size !== undefined ? `${seg.size.toLocaleString()} B` : '—'}
                    </td>
                    <td className="py-2 text-[#64748B] dark:text-[#94A3B8]">{seg.detail ?? '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* First 512 Bytes Hex Viewer */}
      <section className="overflow-hidden rounded-xl border border-[#E2E7EF] bg-white dark:border-[#1F2837] dark:bg-[#10151E]">
        <div className="flex items-center justify-between gap-3 border-b border-[#E2E7EF] px-5 py-3.5 dark:border-[#1F2837]">
          <div>
            <h3 className="font-display text-sm font-semibold text-[#0F172A] dark:text-[#F1F5F9]">
              Hex Header Viewer
            </h3>
            <p className="mt-0.5 text-xs text-[#64748B] dark:text-[#94A3B8]">
              First {structure.bytesInspected} bytes with ASCII column
            </p>
          </div>
          <button
            type="button"
            onClick={() => void copyText(structure.hexPreview, 'hex')}
            className="inline-flex min-h-[34px] items-center gap-1.5 rounded-lg border border-[#CBD5E1] bg-white px-3 py-1 text-xs font-medium text-[#0F172A] hover:bg-[#F8FAFC] dark:border-[#2A3446] dark:bg-[#1A2232] dark:text-[#F1F5F9] whitespace-nowrap shrink-0"
          >
            {copiedHex ? <Check className="h-3.5 w-3.5 text-emerald-600" /> : <Copy className="h-3.5 w-3.5" />}
            <span>{copiedHex ? 'Copied' : 'Copy Hex'}</span>
          </button>
        </div>

        <div className="scope-scroll overflow-x-auto bg-[#0B0F17] p-4 font-mono text-[11px] leading-5 text-[#E2E8F0]">
          <div className="grid min-w-[640px] grid-cols-[1fr_auto] gap-6">
            <pre>{structure.hexPreview}</pre>
            <pre className="border-l border-[#1E293B] pl-4 text-[#93C5FD]">{structure.asciiPreview}</pre>
          </div>
        </div>
      </section>

      {/* Printable ASCII Strings */}
      {!hideSensitive && structure.printableStrings.length > 0 && (
        <section className="rounded-xl border border-[#E2E7EF] bg-white p-5 dark:border-[#1F2837] dark:bg-[#10151E]">
          <h3 className="font-display text-sm font-semibold text-[#0F172A] dark:text-[#F1F5F9]">
            Header Printable Strings
          </h3>
          <p className="mt-0.5 text-xs text-[#64748B] dark:text-[#94A3B8]">
            ASCII runs (≥ 5 chars) sampled from the file header
          </p>
          <div className="mt-3 max-h-[200px] overflow-y-auto scope-scroll rounded-lg bg-[#F8FAFC] p-3 font-mono text-[11px] leading-relaxed text-[#334155] dark:bg-[#0B0F17] dark:text-[#CBD5E1]">
            {structure.printableStrings.map((s, i) => (
              <div key={i} className="truncate">
                {s}
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Raw XMP XML Packet Viewer */}
      {xmpPacketXml && (
        <section className="overflow-hidden rounded-xl border border-[#E2E7EF] bg-white dark:border-[#1F2837] dark:bg-[#10151E]">
          <div className="flex items-center justify-between gap-3 border-b border-[#E2E7EF] px-5 py-3.5 dark:border-[#1F2837]">
            <div>
              <h3 className="font-display text-sm font-semibold text-[#0F172A] dark:text-[#F1F5F9]">
                Embedded XMP Packet (XML)
              </h3>
              <p className="mt-0.5 text-xs text-[#64748B] dark:text-[#94A3B8]">
                {hideSensitive
                  ? 'Hidden while sensitive field redaction is active.'
                  : 'Unmodified XML packet extracted from the file container'}
              </p>
            </div>
            {!hideSensitive && (
              <button
                type="button"
                onClick={() => void copyText(xmpPacketXml, 'xmp')}
                className="inline-flex min-h-[34px] items-center gap-1.5 rounded-lg border border-[#CBD5E1] bg-white px-3 py-1 text-xs font-medium text-[#0F172A] hover:bg-[#F8FAFC] dark:border-[#2A3446] dark:bg-[#1A2232] dark:text-[#F1F5F9] whitespace-nowrap shrink-0"
              >
                {copiedXmp ? <Check className="h-3.5 w-3.5 text-emerald-600" /> : <Copy className="h-3.5 w-3.5" />}
                <span>{copiedXmp ? 'Copied' : 'Copy XML'}</span>
              </button>
            )}
          </div>
          {!hideSensitive && (
            <pre className="scope-scroll max-h-[360px] overflow-auto bg-[#0B0F17] p-4 font-mono text-[11px] leading-relaxed text-[#CBD5E1]">
              <code>{xmpPacketXml}</code>
            </pre>
          )}
        </section>
      )}
    </div>
  );
}
