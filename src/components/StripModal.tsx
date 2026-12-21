import { CheckCircle2, Download, Loader2, ShieldOff, X } from 'lucide-react';
import { useState } from 'react';
import type { StripMetadataResult } from '../types/metadata';
import { base64ToBlob, stripMediaMetadata, triggerBlobDownload } from '../utils/api';
import { formatBytesClient } from '../utils/validation';

interface StripModalProps {
  file: File | null;
  fileName: string;
  onClose: () => void;
}

export function StripModal({ file, fileName, onClose }: StripModalProps) {
  const [mode, setMode] = useState<'gps' | 'all'>('gps');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<StripMetadataResult | null>(null);

  const handleRunStrip = async () => {
    if (!file) {
      setError('Original file buffer is no longer in memory. Re-upload the file to strip its metadata.');
      return;
    }
    setLoading(true);
    setError(null);
    setResult(null);
    try {
      const res = await stripMediaMetadata(file, mode);
      setResult(res);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Unable to strip metadata from this file.');
    } finally {
      setLoading(false);
    }
  };

  const handleDownload = () => {
    if (!result) return;
    const blob = base64ToBlob(result.fileBase64, result.mimeType);
    triggerBlobDownload(blob, result.filename);
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="strip-modal-title"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-xs"
    >
      <div className="max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-xl border border-[#E2E7EF] bg-white p-4 shadow-2xl sm:p-6 dark:border-[#1F2837] dark:bg-[#10151E]">
        <div className="flex items-start justify-between gap-4">
          <div>
            <h2
              id="strip-modal-title"
              className="font-display text-lg font-semibold text-[#0F172A] dark:text-[#F1F5F9]"
            >
              Clean &amp; Strip Metadata
            </h2>
            <p className="mt-0.5 truncate text-xs text-[#64748B] dark:text-[#94A3B8]">{fileName}</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close strip metadata dialog"
            className="rounded-md p-1 text-[#64748B] hover:bg-[#F1F5F9] dark:hover:bg-[#1E293B]"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="mt-5 space-y-2.5">
          <label className="flex cursor-pointer items-start gap-3 rounded-lg border border-[#E2E7EF] p-3.5 hover:bg-[#F8FAFC] dark:border-[#1F2837] dark:hover:bg-[#151C28]">
            <input
              type="radio"
              name="strip-mode"
              checked={mode === 'gps'}
              onChange={() => setMode('gps')}
              className="mt-0.5"
            />
            <div>
              <p className="text-sm font-medium text-[#0F172A] dark:text-[#F1F5F9]">
                Remove GPS location only
              </p>
              <p className="text-xs text-[#64748B] dark:text-[#94A3B8]">
                Runs ExifTool <code>-gps:all=</code> while keeping camera exposure and color tags intact.
              </p>
            </div>
          </label>

          <label className="flex cursor-pointer items-start gap-3 rounded-lg border border-[#E2E7EF] p-3.5 hover:bg-[#F8FAFC] dark:border-[#1F2837] dark:hover:bg-[#151C28]">
            <input
              type="radio"
              name="strip-mode"
              checked={mode === 'all'}
              onChange={() => setMode('all')}
              className="mt-0.5"
            />
            <div>
              <p className="text-sm font-medium text-[#0F172A] dark:text-[#F1F5F9]">
                Remove all removable metadata
              </p>
              <p className="text-xs text-[#64748B] dark:text-[#94A3B8]">
                Runs ExifTool <code>-all=</code> to strip EXIF, GPS, IPTC, XMP, and device comments.
              </p>
            </div>
          </label>
        </div>

        {error && (
          <div className="mt-4 rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs text-red-800 dark:border-red-900/60 dark:bg-red-950/40 dark:text-red-200">
            {error}
          </div>
        )}

        {result && (
          <div className="mt-4 rounded-lg border border-emerald-200 bg-emerald-50/70 p-4 dark:border-emerald-900/60 dark:bg-emerald-950/30">
            <div className="flex items-center gap-2 text-sm font-semibold text-emerald-900 dark:text-emerald-200">
              <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
              <span>Cleaned copy ready ({result.removedTags.length} tags removed)</span>
            </div>
            <p className="mt-1 font-mono text-xs text-emerald-800 tabular dark:text-emerald-300">
              Size: {formatBytesClient(result.originalSizeBytes)} →{' '}
              {formatBytesClient(result.strippedSizeBytes)} · Fields: {result.originalFieldCount}{' '}
              → {result.remainingFieldCount}
            </p>
            {result.removedTags.length > 0 && (
              <p className="mt-2 max-h-20 overflow-y-auto font-mono text-[10px] text-[#334155] dark:text-[#CBD5E1]">
                Removed: {result.removedTags.slice(0, 24).join(', ')}
                {result.removedTags.length > 24 ? ` (+${result.removedTags.length - 24} more)` : ''}
              </p>
            )}
          </div>
        )}

        <div className="mt-6 flex flex-col-reverse items-stretch justify-end gap-2.5 sm:flex-row sm:items-center">
          <button
            type="button"
            onClick={onClose}
            className="inline-flex min-h-[42px] w-full items-center justify-center rounded-lg border border-[#CBD5E1] px-4 py-2 text-xs font-semibold text-[#0F172A] hover:bg-[#F8FAFC] sm:min-h-[40px] sm:w-auto dark:border-[#2A3446] dark:text-[#F1F5F9]"
          >
            Close
          </button>
          {result ? (
            <button
              type="button"
              onClick={handleDownload}
              className="inline-flex min-h-[42px] w-full items-center justify-center gap-2 rounded-lg bg-[#1D4ED8] px-4 py-2 text-xs font-semibold text-white hover:bg-[#1E40AF] sm:min-h-[40px] sm:w-auto"
            >
              <Download className="h-4 w-4" aria-hidden="true" />
              <span>Download Cleaned File</span>
            </button>
          ) : (
            <button
              type="button"
              disabled={loading}
              onClick={() => void handleRunStrip()}
              className="inline-flex min-h-[42px] w-full items-center justify-center gap-2 rounded-lg bg-[#0F172A] px-4 py-2 text-xs font-semibold text-white hover:bg-[#1E293B] disabled:opacity-50 sm:min-h-[40px] sm:w-auto dark:bg-[#2563EB] dark:hover:bg-[#1D4ED8]"
            >
              {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : <ShieldOff className="h-4 w-4" />}
              <span>{loading ? 'Stripping…' : 'Strip Metadata'}</span>
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
