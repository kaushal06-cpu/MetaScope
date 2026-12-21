import {
  ArrowLeftRight,
  BookOpen,
  History,
  Laptop,
  Menu,
  Moon,
  Search,
  Server,
  Sun,
  Upload,
  X,
} from 'lucide-react';
import { useState } from 'react';
import { BrandLogo } from './BrandLogo';

interface HeaderProps {
  hasResult: boolean;
  theme: 'light' | 'dark';
  onToggleTheme: () => void;
  inspectionMode: 'server' | 'local';
  onToggleInspectionMode: () => void;
  onTriggerUpload: () => void;
  onReset: () => void;
  onOpenCompare?: () => void;
  onOpenHistory?: () => void;
  onOpenDictionary?: () => void;
  onOpenCommandPalette?: () => void;
}

export function Header({
  hasResult,
  theme,
  onToggleTheme,
  inspectionMode,
  onToggleInspectionMode,
  onTriggerUpload,
  onReset,
  onOpenCompare,
  onOpenHistory,
  onOpenDictionary,
  onOpenCommandPalette,
}: HeaderProps) {
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  const runMobileAction = (fn?: () => void) => {
    setMobileMenuOpen(false);
    fn?.();
  };

  return (
    <header className="sticky top-0 z-30 border-b border-[#E2E7EF] bg-white/95 backdrop-blur-sm dark:border-[#1F2837] dark:bg-[#090C11]/95">
      <div className="mx-auto flex h-14 max-w-[1440px] items-center justify-between gap-2 px-3.5 sm:h-16 sm:gap-6 sm:px-6 lg:px-8">
        {/* Zone 1: Premium Brand mark & wordmark */}
        <button
          type="button"
          onClick={() => runMobileAction(onReset)}
          className="transition-opacity hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#1D4ED8] focus-visible:ring-offset-2 dark:focus-visible:ring-[#3B82F6] dark:focus-visible:ring-offset-[#090C11] whitespace-nowrap shrink-0"
        >
          <BrandLogo size={30} />
        </button>

        {/* Zone 2: Clean single-line desktop navigation links */}
        <nav
          aria-label="Primary"
          className="hidden items-center gap-6 text-sm font-medium text-[#475569] lg:flex dark:text-[#94A3B8]"
        >
          <button
            type="button"
            onClick={onReset}
            className="whitespace-nowrap shrink-0 transition-colors hover:text-[#0F172A] hover:underline hover:underline-offset-4 dark:hover:text-[#F1F5F9]"
          >
            Inspector
          </button>
          <button
            type="button"
            onClick={onOpenCompare}
            className="whitespace-nowrap shrink-0 transition-colors hover:text-[#0F172A] hover:underline hover:underline-offset-4 dark:hover:text-[#F1F5F9]"
          >
            Compare
          </button>
          <button
            type="button"
            onClick={onOpenHistory}
            className="whitespace-nowrap shrink-0 transition-colors hover:text-[#0F172A] hover:underline hover:underline-offset-4 dark:hover:text-[#F1F5F9]"
          >
            History
          </button>
          <button
            type="button"
            onClick={onOpenDictionary}
            className="whitespace-nowrap shrink-0 transition-colors hover:text-[#0F172A] hover:underline hover:underline-offset-4 dark:hover:text-[#F1F5F9]"
          >
            Dictionary
          </button>
          <button
            type="button"
            onClick={onOpenCommandPalette}
            className="whitespace-nowrap shrink-0 transition-colors hover:text-[#0F172A] hover:underline hover:underline-offset-4 dark:hover:text-[#F1F5F9]"
          >
            Search
          </button>
        </nav>

        {/* Zone 3: Top-right Mode Switchers + Primary Action + Mobile Menu */}
        <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
          {/* Inspection Mode Switcher (Server / Local) */}
          <button
            type="button"
            onClick={onToggleInspectionMode}
            title={
              inspectionMode === 'local'
                ? 'Local Mode active (0 bytes uploaded) — click to switch to Server Mode'
                : 'Server Mode active (ExifTool & deep forensics) — click to switch to Local Mode'
            }
            aria-label={`Switch inspection mode. Current: ${inspectionMode === 'local' ? 'Local' : 'Server'}`}
            className={`inline-flex h-9 w-9 items-center justify-center gap-1.5 rounded-lg border text-xs font-medium transition-colors sm:w-auto sm:px-2.5 whitespace-nowrap shrink-0 ${
              inspectionMode === 'local'
                ? 'border-emerald-300 bg-emerald-50 text-emerald-800 hover:bg-emerald-100 dark:border-emerald-800/70 dark:bg-emerald-950/40 dark:text-emerald-300 dark:hover:bg-emerald-950/60'
                : 'border-[#CBD5E1] bg-white text-[#334155] hover:bg-[#F8FAFC] dark:border-[#2A3446] dark:bg-[#10151E] dark:text-[#CBD5E1] dark:hover:bg-[#1A2232]'
            }`}
          >
            {inspectionMode === 'local' ? (
              <>
                <Laptop className="h-4 w-4 sm:h-3.5 sm:w-3.5 shrink-0" aria-hidden="true" />
                <span className="hidden sm:inline">Local</span>
              </>
            ) : (
              <>
                <Server className="h-4 w-4 sm:h-3.5 sm:w-3.5 shrink-0 text-[#1D4ED8] dark:text-[#60A5FA]" aria-hidden="true" />
                <span className="hidden sm:inline">Server</span>
              </>
            )}
          </button>

          {/* Light / Dark Mode Switcher at Top Right */}
          <button
            type="button"
            onClick={onToggleTheme}
            title={theme === 'dark' ? 'Switch to Light Mode' : 'Switch to Dark Mode'}
            aria-label={theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
            className="inline-flex h-9 w-9 items-center justify-center gap-1.5 rounded-lg border border-[#CBD5E1] bg-white text-xs font-medium text-[#0F172A] transition-colors hover:bg-[#F8FAFC] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#1D4ED8] focus-visible:ring-offset-2 sm:w-auto sm:px-2.5 dark:border-[#2A3446] dark:bg-[#10151E] dark:text-[#F1F5F9] dark:hover:bg-[#1A2232] dark:focus-visible:ring-[#3B82F6] dark:focus-visible:ring-offset-[#090C11] whitespace-nowrap shrink-0"
          >
            {theme === 'dark' ? (
              <>
                <Sun className="h-4 w-4 text-amber-400" aria-hidden="true" />
                <span className="hidden md:inline">Light</span>
              </>
            ) : (
              <>
                <Moon className="h-4 w-4 text-[#1D4ED8]" aria-hidden="true" />
                <span className="hidden md:inline">Dark</span>
              </>
            )}
          </button>

          {/* Primary Upload Action */}
          <button
            type="button"
            onClick={() => runMobileAction(onTriggerUpload)}
            className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-[#1D4ED8] px-3 text-xs font-semibold text-white transition-colors hover:bg-[#1E40AF] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#1D4ED8] focus-visible:ring-offset-2 sm:h-10 sm:gap-2 sm:px-4 sm:text-sm sm:font-medium dark:bg-[#2563EB] dark:hover:bg-[#1D4ED8] dark:focus-visible:ring-offset-[#090C11] whitespace-nowrap shrink-0"
          >
            <Upload className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span className="hidden sm:inline">{hasResult ? 'New File' : 'Select Files'}</span>
            <span className="sm:hidden">{hasResult ? 'New' : 'Upload'}</span>
          </button>

          {/* Mobile Menu Toggle */}
          <button
            type="button"
            aria-expanded={mobileMenuOpen}
            aria-label={mobileMenuOpen ? 'Close navigation menu' : 'Open navigation menu'}
            onClick={() => setMobileMenuOpen((prev) => !prev)}
            className="inline-flex h-9 w-9 items-center justify-center rounded-lg border border-[#CBD5E1] bg-white text-[#334155] hover:bg-[#F8FAFC] lg:hidden dark:border-[#2A3446] dark:bg-[#10151E] dark:text-[#CBD5E1] dark:hover:bg-[#1A2232]"
          >
            {mobileMenuOpen ? <X className="h-4 w-4" aria-hidden="true" /> : <Menu className="h-4 w-4" aria-hidden="true" />}
          </button>
        </div>
      </div>

      {/* Collapsible Mobile Navigation Drawer */}
      {mobileMenuOpen && (
        <nav
          aria-label="Mobile navigation"
          className="border-t border-[#E2E7EF] bg-white px-3.5 py-3 shadow-lg lg:hidden dark:border-[#1F2837] dark:bg-[#0D121A]"
        >
          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={() => runMobileAction(onReset)}
              className="flex min-h-[44px] items-center gap-2 rounded-lg border border-[#E2E7EF] bg-[#F8FAFC] px-3 text-sm font-medium text-[#0F172A] dark:border-[#1F2837] dark:bg-[#141B26] dark:text-[#F1F5F9]"
            >
              <Upload className="h-4 w-4 text-[#1D4ED8] dark:text-[#60A5FA]" aria-hidden="true" />
              <span>Inspector</span>
            </button>
            <button
              type="button"
              onClick={() => runMobileAction(onOpenCompare)}
              className="flex min-h-[44px] items-center gap-2 rounded-lg border border-[#E2E7EF] bg-[#F8FAFC] px-3 text-sm font-medium text-[#0F172A] dark:border-[#1F2837] dark:bg-[#141B26] dark:text-[#F1F5F9]"
            >
              <ArrowLeftRight className="h-4 w-4 text-[#64748B] dark:text-[#94A3B8]" aria-hidden="true" />
              <span>Compare</span>
            </button>
            <button
              type="button"
              onClick={() => runMobileAction(onOpenHistory)}
              className="flex min-h-[44px] items-center gap-2 rounded-lg border border-[#E2E7EF] bg-[#F8FAFC] px-3 text-sm font-medium text-[#0F172A] dark:border-[#1F2837] dark:bg-[#141B26] dark:text-[#F1F5F9]"
            >
              <History className="h-4 w-4 text-[#64748B] dark:text-[#94A3B8]" aria-hidden="true" />
              <span>History</span>
            </button>
            <button
              type="button"
              onClick={() => runMobileAction(onOpenDictionary)}
              className="flex min-h-[44px] items-center gap-2 rounded-lg border border-[#E2E7EF] bg-[#F8FAFC] px-3 text-sm font-medium text-[#0F172A] dark:border-[#1F2837] dark:bg-[#141B26] dark:text-[#F1F5F9]"
            >
              <BookOpen className="h-4 w-4 text-[#64748B] dark:text-[#94A3B8]" aria-hidden="true" />
              <span>Dictionary</span>
            </button>
          </div>

          <button
            type="button"
            onClick={() => runMobileAction(onOpenCommandPalette)}
            className="mt-2 flex min-h-[44px] w-full items-center gap-2 rounded-lg border border-[#E2E7EF] bg-[#F8FAFC] px-3 text-sm font-medium text-[#475569] dark:border-[#1F2837] dark:bg-[#141B26] dark:text-[#CBD5E1]"
          >
            <Search className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>Search tags &amp; quick commands…</span>
          </button>

          <p className="mt-2.5 text-center text-[11px] text-[#64748B] dark:text-[#94A3B8]">
            Processing mode: <span className="font-semibold text-[#0F172A] dark:text-[#F1F5F9]">{inspectionMode === 'local' ? 'Local (0 bytes uploaded)' : 'Server (ExifTool & deep forensics)'}</span>
          </p>
        </nav>
      )}
    </header>
  );
}
