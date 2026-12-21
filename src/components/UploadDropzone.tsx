import { AlertCircle, HardDrive, Server, Upload } from 'lucide-react';
import { type DragEvent, useState } from 'react';
import {
  FILE_INPUT_ACCEPT,
  MAX_FILE_SIZE_GB,
  SUPPORTED_ARCHIVE_FORMATS,
  SUPPORTED_AUDIO_FORMATS,
  SUPPORTED_BINARY_FORMATS,
  SUPPORTED_CODE_FORMATS,
  SUPPORTED_DOC_FORMATS,
  SUPPORTED_IMAGE_FORMATS,
  SUPPORTED_VIDEO_FORMATS,
} from '../utils/validation';

interface UploadDropzoneProps {
  disabled: boolean;
  validationError: string | null;
  inspectionMode?: 'server' | 'local';
  onChangeInspectionMode?: (mode: 'server' | 'local') => void;
  c2paOnlineVerify?: boolean;
  onChangeC2paOnlineVerify?: (enabled: boolean) => void;
  allowedCategories?: string[];
  onFilesSelected: (files: File[]) => void;
  fileInputRef: React.RefObject<HTMLInputElement | null>;
}

export function UploadDropzone({
  disabled,
  validationError,
  inspectionMode = 'server',
  onChangeInspectionMode,
  c2paOnlineVerify = false,
  onChangeC2paOnlineVerify,
  allowedCategories,
  onFilesSelected,
  fileInputRef,
}: UploadDropzoneProps) {
  const [isDragging, setIsDragging] = useState(false);

  const handleDragOver = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    if (!disabled) setIsDragging(true);
  };

  const handleDragLeave = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragging(false);
  };

  const handleDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragging(false);
    if (disabled) return;
    const dropped = Array.from(e.dataTransfer.files ?? []);
    if (dropped.length > 0) {
      onFilesSelected(dropped);
    }
  };

  return (
    <div className="w-full">
      <div
        onDragOver={handleDragOver}
        onDragLeave={handleDragLeave}
        onDrop={handleDrop}
        className={`relative rounded-xl border-2 border-dashed p-5 text-center transition-colors sm:p-10 ${
          isDragging
            ? 'border-[#1D4ED8] bg-[#EFF6FF] dark:border-[#3B82F6] dark:bg-[#1E293B]/60'
            : validationError
              ? 'border-red-400 bg-red-50/40 dark:border-red-500/60 dark:bg-red-950/20'
              : 'border-[#CBD5E1] bg-white hover:border-[#94A3B8] dark:border-[#2A3446] dark:bg-[#10151E] dark:hover:border-[#475569]'
        }`}
      >
        <input
          ref={fileInputRef}
          id="media-file-input"
          type="file"
          multiple
          accept={FILE_INPUT_ACCEPT}
          disabled={disabled}
          aria-label="Upload one or more files to inspect metadata"
          className="sr-only"
          onChange={(e) => {
            const list = Array.from(e.target.files ?? []);
            if (list.length > 0) onFilesSelected(list);
            e.target.value = '';
          }}
        />

        {onChangeInspectionMode && (
          <div className="mb-5 flex justify-center">
            <div
              role="group"
              aria-label="Inspection processing mode"
              className="grid w-full grid-cols-1 gap-1 rounded-lg border border-[#E2E7EF] bg-[#F8FAFC] p-1 text-xs sm:inline-flex sm:w-auto sm:grid-cols-none dark:border-[#2A3446] dark:bg-[#0D121A]"
            >
              <button
                type="button"
                aria-pressed={inspectionMode === 'server'}
                onClick={() => onChangeInspectionMode('server')}
                className={`inline-flex min-h-[38px] items-center justify-center gap-1.5 rounded-md px-3 py-1.5 font-medium whitespace-nowrap transition-colors sm:min-h-0 ${
                  inspectionMode === 'server'
                    ? 'bg-white text-[#1D4ED8] shadow-xs dark:bg-[#1E293B] dark:text-[#60A5FA]'
                    : 'text-[#64748B] hover:text-[#0F172A] dark:text-[#94A3B8] dark:hover:text-[#F1F5F9]'
                }`}
              >
                <Server className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span>Server Mode</span>
              </button>
              <button
                type="button"
                aria-pressed={inspectionMode === 'local'}
                onClick={() => onChangeInspectionMode('local')}
                className={`inline-flex min-h-[38px] items-center justify-center gap-1.5 rounded-md px-3 py-1.5 font-medium whitespace-nowrap transition-colors sm:min-h-0 ${
                  inspectionMode === 'local'
                    ? 'bg-white text-emerald-700 shadow-xs dark:bg-[#1E293B] dark:text-emerald-400'
                    : 'text-[#64748B] hover:text-[#0F172A] dark:text-[#94A3B8] dark:hover:text-[#F1F5F9]'
                }`}
              >
                <HardDrive className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span>Local Mode (no upload)</span>
              </button>
            </div>
          </div>
        )}

        <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-xl bg-[#F1F5F9] text-[#1D4ED8] dark:bg-[#1A2232] dark:text-[#60A5FA]">
          {inspectionMode === 'local' ? (
            <HardDrive className="h-5 w-5 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
          ) : (
            <Upload className="h-5 w-5" aria-hidden="true" />
          )}
        </div>

        <h2 className="mt-4 font-display text-xl font-semibold tracking-tight text-[#0F172A] dark:text-[#F1F5F9]">
          {isDragging
            ? 'Release to inspect files'
            : inspectionMode === 'local'
              ? 'Analyze any file or source code locally'
              : 'Drop any file or programming language source'}
        </h2>

        <p className="mx-auto mt-2 max-w-lg text-sm leading-relaxed text-[#475569] dark:text-[#94A3B8]">
          {inspectionMode === 'local'
            ? 'Reads header, sampled interior blocks, and tail using File.slice with local CRC-32 & SHA-1/256/384/512. Zero bytes leave your device.'
            : `Images, video, audio, documents, archives, binaries, and source code in any programming language. Chunked resumable uploads up to ${MAX_FILE_SIZE_GB} GB, deleted right after extraction.`}
        </p>

        <div className="mt-5 flex flex-wrap items-center justify-center gap-3 sm:mt-6">
          <button
            type="button"
            disabled={disabled}
            onClick={() => fileInputRef.current?.click()}
            className="inline-flex min-h-[44px] w-full items-center justify-center gap-2 rounded-lg bg-[#0F172A] px-5 py-2.5 text-sm font-medium text-white transition-colors hover:bg-[#1E293B] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#1D4ED8] focus-visible:ring-offset-2 disabled:opacity-50 sm:w-auto sm:px-6 dark:bg-[#2563EB] dark:hover:bg-[#1D4ED8] dark:focus-visible:ring-offset-[#10151E] whitespace-nowrap shrink-0"
          >
            {inspectionMode === 'local' ? 'Select local file (no upload)' : 'Choose files or source code'}
          </button>
        </div>

        {inspectionMode === 'server' && onChangeC2paOnlineVerify && (
          <div className="mt-4 flex justify-center">
            <label className="inline-flex cursor-pointer items-center gap-2 text-xs text-[#475569] dark:text-[#94A3B8]">
              <input
                type="checkbox"
                checked={c2paOnlineVerify}
                disabled={disabled}
                onChange={(e) => onChangeC2paOnlineVerify(e.target.checked)}
                className="h-3.5 w-3.5 rounded border-[#CBD5E1] accent-[#1D4ED8] dark:border-[#334155]"
              />
              <span>
                Check C2PA online revocation &amp; remote manifests{' '}
                <span className="text-[#64748B] dark:text-[#64748B]">(contacts external CAs)</span>
              </span>
            </label>
          </div>
        )}

        <div className="mt-5 space-y-1 break-words font-mono text-[10.5px] leading-relaxed text-[#64748B] tabular sm:mt-6 sm:text-[11px] dark:text-[#94A3B8]">
          <p>Media: {SUPPORTED_IMAGE_FORMATS.slice(0, 8).join(' · ')} · {SUPPORTED_VIDEO_FORMATS.join(' · ')}</p>
          <p>Audio &amp; Docs: {SUPPORTED_AUDIO_FORMATS.join(' · ')} · {SUPPORTED_DOC_FORMATS.join(' · ')}</p>
          <p>Any Code: {SUPPORTED_CODE_FORMATS.slice(0, 12).join(' · ')} · Dockerfile · .env · + more</p>
          <p>Archives &amp; Binaries: {SUPPORTED_ARCHIVE_FORMATS.slice(0, 6).join(' · ')} · {SUPPORTED_BINARY_FORMATS.slice(0, 6).join(' · ')}</p>
          <p className="pt-0.5 text-[#94A3B8] dark:text-[#64748B]">
            Any extension or dotfile supported · Max {MAX_FILE_SIZE_GB} GB (chunked / sampled)
          </p>
          {inspectionMode === 'server' && allowedCategories && allowedCategories.length > 0 && (
            <p data-testid="allowed-categories-notice" className="text-[#475569] dark:text-[#94A3B8]">
              Server enabled categories: {allowedCategories.join(', ')}
            </p>
          )}
        </div>
      </div>

      {validationError && (
        <div
          role="alert"
          className="mt-4 flex items-start gap-3 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800 dark:border-red-900/60 dark:bg-red-950/40 dark:text-red-200"
        >
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-red-600 dark:text-red-400" aria-hidden="true" />
          <span>{validationError}</span>
        </div>
      )}
    </div>
  );
}
