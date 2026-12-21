import { AlertCircle, Code2, FileCode, Loader2, ShieldCheck, Upload } from 'lucide-react';
import { type DragEvent, useRef, useState } from 'react';

interface PasteCodeTabProps {
  disabled?: boolean;
  isSubmitting?: boolean;
  onAnalyze: (payload: { code: string; fileName: string; languageHint: string }) => void;
}

const MAX_PASTE_FILE_BYTES = 2 * 1024 * 1024;

const LANGUAGES = [
  'auto', 'Python', 'JavaScript', 'TypeScript', 'Java', 'Kotlin', 'Scala', 'Groovy', 'Clojure',
  'C', 'C++', 'C#', 'F#', 'VB.NET', 'Go', 'Rust', 'Zig', 'Nim', 'Crystal', 'D',
  'Objective-C', 'Swift', 'Dart', 'PHP', 'Ruby', 'Perl', 'Lua', 'R', 'Julia',
  'Elixir', 'Erlang', 'Haskell', 'OCaml', 'Elm', 'Common Lisp', 'Scheme', 'Racket',
  'Assembly', 'Fortran', 'COBOL', 'Ada', 'Pascal', 'Verilog', 'SystemVerilog', 'VHDL',
  'GLSL', 'HLSL', 'WGSL', 'CUDA', 'Solidity', 'Vyper', 'Move', 'Cairo',
  'Shell', 'Bash', 'Zsh', 'Fish', 'PowerShell', 'Batch', 'AWK',
  'SQL', 'GraphQL', 'Protocol Buffers', 'Prisma',
  'HTML', 'CSS', 'SCSS', 'Vue', 'Svelte', 'Astro',
  'JSON', 'YAML', 'TOML', 'XML', 'INI', 'Dotenv', 'Terraform', 'HCL', 'Nix', 'Dockerfile', 'Makefile', 'CMake', 'LaTeX', 'Markdown',
];

const SAMPLE_SNIPPET = `#!/usr/bin/env python3
# Copyright (c) 2026 Example Corp
# @author dev@example.com
import os
import subprocess

def connect(host):
    # TODO: migrate to secret manager
    api_key = "sk-demoFakeKeyForTesting1234567890"
    return subprocess.run(["ping", "-c", "1", host])
`;

export function PasteCodeTab({ disabled, isSubmitting, onAnalyze }: PasteCodeTabProps) {
  const [code, setCode] = useState('');
  const [fileName, setFileName] = useState('snippet.py');
  const [languageHint, setLanguageHint] = useState('auto');
  const [isDragging, setIsDragging] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const dragDepthRef = useRef(0);
  const filePickerRef = useRef<HTMLInputElement>(null);

  const loadSourceFile = async (f: File) => {
    setLoadError(null);
    if (f.size === 0) {
      setLoadError(`"${f.name}" is empty (0 bytes).`);
      return;
    }
    if (f.size > MAX_PASTE_FILE_BYTES) {
      setLoadError(
        `"${f.name}" is ${(f.size / (1024 * 1024)).toFixed(2)} MB, which exceeds the 2 MB inline editor limit. Use the Upload File tab for larger source files.`
      );
      return;
    }
    try {
      const text = await f.text();
      setCode(text);
      setFileName(f.name);
      setLanguageHint('auto');
    } catch {
      setLoadError(`Unable to read "${f.name}" as UTF-8 text.`);
    }
  };

  const handleDragEnter = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    dragDepthRef.current += 1;
    setIsDragging(true);
  };

  const handleDragOver = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
  };

  const handleDragLeave = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (dragDepthRef.current === 0) {
      setIsDragging(false);
    }
  };

  const handleDrop = async (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    dragDepthRef.current = 0;
    setIsDragging(false);
    const f = e.dataTransfer.files?.[0];
    if (f) {
      await loadSourceFile(f);
    }
  };

  const handleSubmit = () => {
    if (!code.trim() || disabled || isSubmitting) return;
    onAnalyze({ code, fileName: fileName.trim() || 'pasted-snippet.txt', languageHint });
  };

  const lineCount = code ? code.split(/\r\n|\n|\r/).length : 0;

  return (
    <div
      onDragEnter={handleDragEnter}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={(e) => void handleDrop(e)}
      className={`rounded-xl border-2 bg-white p-4 transition-colors sm:p-5 dark:bg-[#10151E] ${
        isDragging
          ? 'border-[#1D4ED8] bg-[#EFF6FF] dark:border-[#3B82F6] dark:bg-[#172554]/30'
          : 'border-[#E2E7EF] dark:border-[#1F2837]'
      }`}
    >
      <input
        ref={filePickerRef}
        type="file"
        accept="*/*"
        className="sr-only"
        aria-label="Load any programming language file into editor"
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) void loadSourceFile(f);
          e.target.value = '';
        }}
      />

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <FileCode className="h-4 w-4 text-[#1D4ED8] dark:text-[#60A5FA]" aria-hidden="true" />
          <h2 className="font-display text-base font-semibold text-[#0F172A] dark:text-[#F1F5F9]">
            {isDragging ? 'Release source file to load' : 'Paste or drop any source code file'}
          </h2>
        </div>
        <div className="grid w-full grid-cols-2 gap-2 sm:flex sm:w-auto sm:flex-wrap sm:items-center">
          <input
            type="text"
            value={fileName}
            onChange={(e) => setFileName(e.target.value)}
            aria-label="Virtual filename"
            placeholder="filename.ext"
            className="h-9 w-full rounded-lg border border-[#CBD5E1] bg-white px-2.5 font-mono text-[16px] text-[#0F172A] sm:h-8 sm:w-36 sm:text-xs dark:border-[#2A3446] dark:bg-[#0D121A] dark:text-[#F1F5F9]"
          />
          <select
            value={languageHint}
            onChange={(e) => setLanguageHint(e.target.value)}
            aria-label="Language hint"
            className="h-9 w-full rounded-lg border border-[#CBD5E1] bg-white px-2.5 text-[16px] text-[#0F172A] sm:h-8 sm:max-w-[160px] sm:text-xs dark:border-[#2A3446] dark:bg-[#0D121A] dark:text-[#F1F5F9]"
          >
            {LANGUAGES.map((lang) => (
              <option key={lang} value={lang}>
                {lang === 'auto' ? 'Auto-detect' : lang}
              </option>
            ))}
          </select>
        </div>
      </div>

      <textarea
        value={code}
        onChange={(e) => {
          setCode(e.target.value);
          if (loadError) setLoadError(null);
        }}
        placeholder="Drop any programming language file here (.py, .ts, .rs, .go, .zig, .scala, .ex, .hs, .lua, .dart, .sol, Dockerfile, .env…) or paste source code…"
        aria-label="Source code input"
        spellCheck={false}
        className="mt-3 h-48 w-full resize-y rounded-lg border border-[#CBD5E1] bg-[#0B1018] p-3 font-mono text-[16px] leading-relaxed text-[#E2E8F0] placeholder:text-[#64748B] focus:border-[#3B82F6] focus:outline-none focus:ring-2 focus:ring-[#3B82F6]/30 sm:h-56 sm:p-3.5 sm:text-xs dark:border-[#2A3446]"
      />

      {loadError && (
        <div
          role="alert"
          className="mt-3 flex items-start gap-2 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-800 dark:border-red-900/60 dark:bg-red-950/40 dark:text-red-200"
        >
          <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-red-600 dark:text-red-400" aria-hidden="true" />
          <span>{loadError}</span>
        </div>
      )}

      <div className="mt-3 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2 text-[11px] text-[#64748B] dark:text-[#94A3B8]">
          <ShieldCheck className="h-3.5 w-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
          <span>
            Static analysis only · Never executed or stored on disk · {lineCount.toLocaleString()} lines
          </span>
        </div>
        <div className="flex w-full flex-wrap items-center gap-2 sm:w-auto">
          <button
            type="button"
            disabled={disabled || isSubmitting}
            onClick={() => filePickerRef.current?.click()}
            className="inline-flex h-10 flex-1 items-center justify-center gap-1.5 rounded-lg border border-[#CBD5E1] bg-white px-3 text-xs font-medium text-[#475569] hover:bg-[#F8FAFC] disabled:opacity-50 sm:h-9 sm:flex-none dark:border-[#2A3446] dark:bg-[#1A2232] dark:text-[#CBD5E1]"
          >
            <Upload className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Load file</span>
          </button>
          <button
            type="button"
            onClick={() => {
              setLoadError(null);
              setCode(SAMPLE_SNIPPET);
              setFileName('demo_script.py');
              setLanguageHint('auto');
            }}
            className="inline-flex h-10 flex-1 items-center justify-center rounded-lg border border-[#CBD5E1] bg-white px-3 text-xs font-medium text-[#475569] hover:bg-[#F8FAFC] sm:h-9 sm:flex-none dark:border-[#2A3446] dark:bg-[#1A2232] dark:text-[#CBD5E1]"
          >
            Load sample
          </button>
          <button
            type="button"
            disabled={!code.trim() || disabled || isSubmitting}
            onClick={handleSubmit}
            className="inline-flex h-10 w-full items-center justify-center gap-2 rounded-lg bg-[#1D4ED8] px-4 text-xs font-semibold text-white transition-colors hover:bg-[#1E40AF] disabled:opacity-50 sm:h-9 sm:w-auto dark:bg-[#2563EB] dark:hover:bg-[#1D4ED8]"
          >
            {isSubmitting ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
            ) : (
              <Code2 className="h-3.5 w-3.5" aria-hidden="true" />
            )}
            <span>Analyze Code</span>
          </button>
        </div>
      </div>
    </div>
  );
}
