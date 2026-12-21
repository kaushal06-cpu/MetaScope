import {
  AlertCircle,
  Archive,
  ArrowLeftRight,
  Binary,
  Bot,
  CheckCircle2,
  ChevronDown,
  Code2,
  Download,
  FileCode,
  FileText,
  Film,
  History,
  Image as ImageIcon,
  Layers,
  Loader2,
  Microscope,
  Music,
  Printer,
  RotateCcw,
  Search,
  ShieldCheck,
  ShieldOff,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AiDetectionPanel } from './components/AiDetectionPanel';
import { ArchiveTreePanel } from './components/ArchiveTreePanel';
import { BrandLogo } from './components/BrandLogo';
import { CodeReportPanel } from './components/CodeReportPanel';
import { type CommandItem, CommandPalette } from './components/CommandPalette';
import { CompareView } from './components/CompareView';
import { ForensicsTab } from './components/ForensicsTab';
import { GpsMapCard } from './components/GpsMapCard';
import { Header } from './components/Header';
import { HexStructurePanel } from './components/HexStructurePanel';
import { InsightsSidebar } from './components/InsightsSidebar';
import { IntegrityPanel } from './components/IntegrityPanel';
import { JsonPanel } from './components/JsonPanel';
import { MediaPreview } from './components/MediaPreview';
import { MetadataDictionaryModal } from './components/MetadataDictionaryModal';
import { MetadataSection } from './components/MetadataSection';
import { PasteCodeTab } from './components/PasteCodeTab';
import { PrivacyBanner } from './components/PrivacyBanner';
import { ProgressBar } from './components/ProgressBar';
import { StripModal } from './components/StripModal';
import { UploadDropzone } from './components/UploadDropzone';
import type { InspectionResult, MediaCategory, MetadataSectionGroup } from './types/metadata';
import {
  cancelInspectionJob,
  checkApiHealth,
  downloadPdfReport,
  inspectMediaFile,
  inspectPastedCode,
  triggerBlobDownload,
  type UploadProgressInfo,
} from './utils/api';
import {
  buildCsvExportPayload,
  buildExportFilename,
  buildHtmlExportPayload,
  buildJsonExportPayload,
  countTotalMetadataFields,
  formatDateTime,
} from './utils/format';
import {
  clearInspectionHistory,
  type HistoryRecord,
  listInspectionHistory,
  saveInspectionToHistory,
} from './utils/historyDb';
import { inspectFileLocally } from './utils/localInspector';
import { validateClientFile } from './utils/validation';

type ThemeMode = 'light' | 'dark';
type ActiveTab = 'sections' | 'ai' | 'integrity' | 'code' | 'archive' | 'forensics' | 'hex' | 'json';
type WorkspaceMode = 'inspector' | 'compare';
type InputMode = 'upload' | 'paste';

function getInitialTheme(): ThemeMode {
  if (typeof window === 'undefined') return 'light';
  const stored = window.localStorage.getItem('metascope-theme');
  if (stored === 'light' || stored === 'dark') return stored;
  return 'light';
}

function CategoryIcon({ category, className }: { category: MediaCategory; className?: string }) {
  switch (category) {
    case 'image':
      return <ImageIcon className={className} aria-hidden="true" />;
    case 'video':
      return <Film className={className} aria-hidden="true" />;
    case 'audio':
      return <Music className={className} aria-hidden="true" />;
    case 'document':
      return <FileText className={className} aria-hidden="true" />;
    case 'code':
      return <FileCode className={className} aria-hidden="true" />;
    case 'archive':
      return <Archive className={className} aria-hidden="true" />;
    case 'binary':
      return <Binary className={className} aria-hidden="true" />;
    default:
      return <Binary className={className} aria-hidden="true" />;
  }
}

export default function App() {
  const [theme, setTheme] = useState<ThemeMode>(getInitialTheme);
  const [workspaceMode, setWorkspaceMode] = useState<WorkspaceMode>('inspector');
  const [validationError, setValidationError] = useState<string | null>(null);
  const [apiError, setApiError] = useState<string | null>(null);
  const [healthError, setHealthError] = useState<string | null>(null);
  const [toolNotice, setToolNotice] = useState<string | null>(null);
  const [allowedCategories, setAllowedCategories] = useState<string[] | undefined>(undefined);
  const [chunkSizeBytes, setChunkSizeBytes] = useState<number>(5 * 1024 * 1024);
  const [isProcessing, setIsProcessing] = useState(false);
  const [processingFile, setProcessingFile] = useState<{
    name: string;
    size: number;
    batchIndex: number;
    batchTotal: number;
  } | null>(null);
  const [progress, setProgress] = useState<UploadProgressInfo>({ phase: 'uploading', percent: 0 });

  const [batchReports, setBatchReports] = useState<InspectionResult[]>([]);
  const [activeReportId, setActiveReportId] = useState<string | null>(null);
  const [history, setHistory] = useState<HistoryRecord[]>([]);

  const [hideSensitive, setHideSensitive] = useState(false);
  const [valueMode, setValueMode] = useState<'interpreted' | 'raw'>('interpreted');
  const [activeTab, setActiveTab] = useState<ActiveTab>('sections');
  const [searchQuery, setSearchQuery] = useState('');
  const [onlySensitive, setOnlySensitive] = useState(false);
  const [onlyConflicts, setOnlyConflicts] = useState(false);

  const [isGeneratingPdf, setIsGeneratingPdf] = useState(false);
  const [pdfError, setPdfError] = useState<string | null>(null);
  const [exportMenuOpen, setExportMenuOpen] = useState(false);
  const [stripOpen, setStripOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [dictionaryOpen, setDictionaryOpen] = useState(false);

  const [inputMode, setInputMode] = useState<InputMode>('upload');
  const [inspectionMode, setInspectionMode] = useState<'server' | 'local'>('server');
  const [c2paOnlineVerify, setC2paOnlineVerify] = useState(false);
  const [isPasting, setIsPasting] = useState(false);
  const [expectedHash, setExpectedHash] = useState('');

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const exportMenuRef = useRef<HTMLDivElement | null>(null);
  const filesMapRef = useRef<Map<string, File>>(new Map());
  const objectUrlsRef = useRef<Map<string, string>>(new Map());
  const abortControllerRef = useRef<AbortController | null>(null);
  const activeJobIdRef = useRef<string | null>(null);

  const activeReport = useMemo(
    () => batchReports.find((r) => r.id === activeReportId) ?? batchReports[0] ?? null,
    [batchReports, activeReportId]
  );

  const activeObjectUrl = activeReport ? objectUrlsRef.current.get(activeReport.id) ?? null : null;
  const activeFile = activeReport ? filesMapRef.current.get(activeReport.id) ?? null : null;

  // Apply theme class to document root
  useEffect(() => {
    const root = document.documentElement;
    root.classList.toggle('dark', theme === 'dark');
    window.localStorage.setItem('metascope-theme', theme);
  }, [theme]);

  // Load IndexedDB inspection history and verify API health on mount
  useEffect(() => {
    let mounted = true;
    void listInspectionHistory().then((rows) => {
      if (mounted) setHistory(rows);
    });
    void checkApiHealth().then((health) => {
      if (!mounted) return;
      if (!health.ok) {
        setHealthError(health.error ?? 'API not reachable: check VITE_API_BASE_URL / CORS_ORIGIN');
        setToolNotice(null);
      } else {
        setHealthError(null);
        setChunkSizeBytes(health.chunkSizeMb * 1024 * 1024);
        setAllowedCategories(health.allowedCategories);
        const missing: string[] = [];
        if (health.toolStatus && !health.toolStatus.exiftool.available) {
          missing.push('ExifTool is unavailable — deep EXIF/IPTC/XMP extraction for images, RAW, audio, video, and documents, and metadata stripping (/api/strip) are disabled.');
        }
        if (health.toolStatus && (!health.toolStatus.ffmpeg.available || !health.toolStatus.ffprobe.available)) {
          missing.push('ffmpeg/ffprobe is unavailable — detailed video stream metadata (MP4, MOV, MKV, AVI, WEBM, 3GP) and server-side thumbnails are disabled.');
        }
        setToolNotice(missing.length > 0 ? missing.join(' ') : null);
      }
    });
    return () => {
      mounted = false;
    };
  }, []);

  // Revoke object URLs on unmount
  useEffect(() => {
    const urlMap = objectUrlsRef.current;
    return () => {
      for (const url of urlMap.values()) {
        URL.revokeObjectURL(url);
      }
      urlMap.clear();
    };
  }, []);

  // Close export dropdown on outside click
  useEffect(() => {
    if (!exportMenuOpen) return;
    const handleOutside = (event: MouseEvent) => {
      if (exportMenuRef.current && !exportMenuRef.current.contains(event.target as Node)) {
        setExportMenuOpen(false);
      }
    };
    window.addEventListener('mousedown', handleOutside);
    return () => window.removeEventListener('mousedown', handleOutside);
  }, [exportMenuOpen]);

  // Global Ctrl/Cmd+K shortcut for Command Palette
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setPaletteOpen((prev) => !prev);
      } else if (e.key === 'Escape') {
        setPaletteOpen(false);
        setDictionaryOpen(false);
        setExportMenuOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const refreshHistory = useCallback(async () => {
    const rows = await listInspectionHistory();
    setHistory(rows);
  }, []);

  const handleReset = useCallback(() => {
    for (const url of objectUrlsRef.current.values()) {
      URL.revokeObjectURL(url);
    }
    objectUrlsRef.current.clear();
    filesMapRef.current.clear();
    setBatchReports([]);
    setActiveReportId(null);
    setWorkspaceMode('inspector');
    setValidationError(null);
    setApiError(null);
    setPdfError(null);
    setSearchQuery('');
    setExpectedHash('');
    setOnlySensitive(false);
    setOnlyConflicts(false);
    setHideSensitive(false);
    setValueMode('interpreted');
    setActiveTab('sections');
    setExportMenuOpen(false);
    setStripOpen(false);
  }, []);

  const handleCancelProcessing = useCallback(() => {
    abortControllerRef.current?.abort();
    if (activeJobIdRef.current) {
      void cancelInspectionJob(activeJobIdRef.current);
      activeJobIdRef.current = null;
    }
    setIsProcessing(false);
    setProcessingFile(null);
  }, []);

  const handleTriggerUpload = useCallback(() => {
    if (activeReport || workspaceMode === 'compare') {
      handleReset();
      return;
    }
    setInputMode('upload');
    window.setTimeout(() => fileInputRef.current?.click(), 10);
  }, [activeReport, workspaceMode, handleReset]);

  const handleFilesSelected = useCallback(
    async (files: File[]) => {
      setValidationError(null);
      setApiError(null);
      setPdfError(null);

      if (files.length === 0) return;

      const validFiles: File[] = [];
      const errors: string[] = [];
      for (const file of files) {
        const check = validateClientFile(file, { allowGeneric: true });
        if (!check.valid) {
          errors.push(`${file.name}: ${check.error}`);
        } else {
          validFiles.push(file);
        }
      }

      if (validFiles.length === 0) {
        setValidationError(errors[0] ?? 'Selected files could not be validated.');
        return;
      }

      if (errors.length > 0) {
        setValidationError(`Skipped ${errors.length} invalid file(s): ${errors[0]}`);
      }

      setIsProcessing(true);
      setWorkspaceMode('inspector');
      const controller = new AbortController();
      abortControllerRef.current = controller;
      activeJobIdRef.current = null;
      const newReports: InspectionResult[] = [];
      let lastError: string | null = null;

      for (let i = 0; i < validFiles.length; i += 1) {
        if (controller.signal.aborted) break;
        const file = validFiles[i];
        setProcessingFile({
          name: file.name,
          size: file.size,
          batchIndex: i + 1,
          batchTotal: validFiles.length,
        });
        setProgress({ phase: 'uploading', percent: 0 });

        try {
          const result =
            inspectionMode === 'local'
              ? await inspectFileLocally(file, (percent, detail) =>
                  setProgress({ phase: 'analyzing', percent, detail })
                )
              : await inspectMediaFile(file, setProgress, {
                  chunkSizeBytes,
                  signal: controller.signal,
                  c2paOnlineVerify,
                  onJobId: (jid) => {
                    activeJobIdRef.current = jid;
                  },
                });
          filesMapRef.current.set(result.id, file);
          if (
            result.category === 'image' ||
            result.category === 'video' ||
            result.category === 'audio'
          ) {
            objectUrlsRef.current.set(result.id, URL.createObjectURL(file));
          }
          newReports.push(result);
          await saveInspectionToHistory(result);
        } catch (err: unknown) {
          if (err instanceof DOMException && err.name === 'AbortError') {
            lastError = 'Inspection cancelled.';
            break;
          }
          lastError =
            err instanceof Error
              ? `${file.name}: ${err.message}`
              : `Unable to inspect ${file.name}.`;
        }
      }

      abortControllerRef.current = null;
      activeJobIdRef.current = null;
      setIsProcessing(false);
      setProcessingFile(null);

      if (newReports.length > 0) {
        setBatchReports((prev) => {
          const seen = new Set(newReports.map((r) => r.id));
          return [...newReports, ...prev.filter((p) => !seen.has(p.id))];
        });
        const first = newReports[0];
        setActiveReportId(first.id);
        setActiveTab(
          first.codeReport ? 'code' : first.archiveReport ? 'archive' : 'sections'
        );
        setSearchQuery('');
        setExpectedHash('');
        setOnlySensitive(false);
        setOnlyConflicts(false);
        await refreshHistory();
      }

      if (lastError) {
        setApiError(lastError);
      }
    },
    [refreshHistory, chunkSizeBytes, inspectionMode, c2paOnlineVerify]
  );

  const handleAnalyzePastedCode = useCallback(
    async (payload: { code: string; fileName: string; languageHint: string }) => {
      setValidationError(null);
      setApiError(null);
      setPdfError(null);
      setIsPasting(true);
      try {
        const result = await inspectPastedCode(payload);
        setBatchReports((prev) => [result, ...prev.filter((p) => p.id !== result.id)]);
        setActiveReportId(result.id);
        setWorkspaceMode('inspector');
        setActiveTab(result.codeReport ? 'code' : 'sections');
        setExpectedHash('');
        await saveInspectionToHistory(result);
        await refreshHistory();
      } catch (err: unknown) {
        setApiError(
          err instanceof Error ? err.message : 'Unable to analyze pasted code.'
        );
      } finally {
        setIsPasting(false);
      }
    },
    [refreshHistory]
  );

  const handleOpenHistoryItem = useCallback((record: HistoryRecord) => {
    setBatchReports((prev) => {
      if (prev.some((r) => r.id === record.report.id)) return prev;
      return [record.report, ...prev];
    });
    setActiveReportId(record.report.id);
    setWorkspaceMode('inspector');
    setActiveTab('sections');
    setApiError(null);
    setPdfError(null);
    setSearchQuery('');
    setOnlySensitive(false);
    setOnlyConflicts(false);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }, []);

  const handleClearHistory = useCallback(async () => {
    await clearInspectionHistory();
    setHistory([]);
  }, []);

  const handleDownloadPdf = useCallback(async () => {
    if (!activeReport) return;
    setIsGeneratingPdf(true);
    setPdfError(null);
    setExportMenuOpen(false);
    try {
      const pdfBlob = await downloadPdfReport({
        report: activeReport,
        hideSensitive,
        includeThumbnail: true,
        includeMap: Boolean(activeReport.gps) && !hideSensitive,
        valueMode,
      });
      triggerBlobDownload(
        pdfBlob,
        buildExportFilename(activeReport.file.name, 'pdf', hideSensitive)
      );
    } catch (err: unknown) {
      setPdfError(err instanceof Error ? err.message : 'Unable to generate PDF report.');
    } finally {
      setIsGeneratingPdf(false);
    }
  }, [activeReport, hideSensitive, valueMode]);

  const handleQuickExport = useCallback(
    (format: 'json' | 'csv' | 'html') => {
      if (!activeReport) return;
      setExportMenuOpen(false);
      if (format === 'json') {
        const content = buildJsonExportPayload(activeReport, hideSensitive);
        triggerBlobDownload(
          new Blob([content], { type: 'application/json;charset=utf-8' }),
          buildExportFilename(activeReport.file.name, 'json', hideSensitive)
        );
      } else if (format === 'csv') {
        const content = buildCsvExportPayload(activeReport, hideSensitive, valueMode);
        triggerBlobDownload(
          new Blob([content], { type: 'text/csv;charset=utf-8' }),
          buildExportFilename(activeReport.file.name, 'csv', hideSensitive)
        );
      } else {
        const content = buildHtmlExportPayload(activeReport, hideSensitive, valueMode);
        triggerBlobDownload(
          new Blob([content], { type: 'text/html;charset=utf-8' }),
          buildExportFilename(activeReport.file.name, 'html', hideSensitive)
        );
      }
    },
    [activeReport, hideSensitive, valueMode]
  );

  const filteredSections: MetadataSectionGroup[] = useMemo(() => {
    if (!activeReport) return [];
    const q = searchQuery.trim().toLowerCase();

    return activeReport.sections
      .map((section) => {
        const entries = section.entries.filter((entry) => {
          if (onlySensitive) {
            const isSens =
              section.id === 'gps' || section.id === 'software' || Boolean(entry.sensitive);
            if (!isSens) return false;
          }
          if (onlyConflicts && !(entry.conflict && entry.conflict.length > 1)) {
            return false;
          }
          if (!q) return true;
          const haystack = [
            section.title,
            entry.group,
            entry.tag,
            entry.tagId,
            entry.label,
            entry.value,
            entry.rawValue,
            entry.interpretedValue,
            entry.source,
          ]
            .filter(Boolean)
            .join(' ')
            .toLowerCase();
          return haystack.includes(q);
        });
        return { ...section, entries };
      })
      .filter((section) => section.entries.length > 0);
  }, [activeReport, searchQuery, onlySensitive, onlyConflicts]);

  const comparePool = useMemo(() => {
    const map = new Map<string, InspectionResult>();
    for (const r of batchReports) map.set(r.id, r);
    for (const h of history) {
      if (!map.has(h.report.id)) map.set(h.report.id, h.report);
    }
    return Array.from(map.values());
  }, [batchReports, history]);

  const scrollToSection = useCallback((id: string) => {
    if (id === 'hex') {
      setActiveTab('hex');
      window.setTimeout(() => {
        document.getElementById('section-hex')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }, 40);
      return;
    }
    setActiveTab('sections');
    window.setTimeout(() => {
      document.getElementById(`section-${id}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }, 40);
  }, []);

  const commandItems: CommandItem[] = useMemo(() => {
    const items: CommandItem[] = [
      {
        id: 'toggle-theme',
        label: theme === 'dark' ? 'Switch to Light Mode' : 'Switch to Dark Mode',
        category: 'Appearance',
        onRun: () => setTheme((prev) => (prev === 'dark' ? 'light' : 'dark')),
      },
      {
        id: 'open-dictionary',
        label: 'Open Metadata Dictionary',
        category: 'Reference',
        onRun: () => setDictionaryOpen(true),
      },
      {
        id: 'paste-code-tab',
        label: 'Switch to Paste Code Tab',
        category: 'Navigation',
        onRun: () => {
          handleReset();
          setInputMode('paste');
        },
      },
      {
        id: 'toggle-local-mode',
        label:
          inspectionMode === 'local'
            ? 'Switch to Server Mode (ExifTool)'
            : 'Switch to Local Mode (0 bytes uploaded)',
        category: 'Privacy',
        onRun: () => setInspectionMode((prev) => (prev === 'local' ? 'server' : 'local')),
      },
      {
        id: 'open-compare',
        label: 'Open Compare View',
        category: 'Navigation',
        hint: `${comparePool.length} files`,
        onRun: () => setWorkspaceMode('compare'),
      },
      {
        id: 'new-upload',
        label: 'Inspect New Files',
        category: 'Actions',
        onRun: handleReset,
      },
    ];

    if (activeReport) {
      items.push(
        {
          id: 'toggle-value-mode',
          label:
            valueMode === 'interpreted'
              ? 'Switch to Raw ExifTool Values'
              : 'Switch to Interpreted Values',
          category: 'Inspection',
          onRun: () => setValueMode((prev) => (prev === 'interpreted' ? 'raw' : 'interpreted')),
        },
        {
          id: 'toggle-redaction',
          label: hideSensitive ? 'Show Sensitive Fields' : 'Hide Sensitive Fields (Redact)',
          category: 'Privacy',
          onRun: () => setHideSensitive((prev) => !prev),
        },
        {
          id: 'download-pdf',
          label: 'Download PDF Report',
          category: 'Exports',
          onRun: () => void handleDownloadPdf(),
        },
        {
          id: 'download-json',
          label: 'Download JSON Export',
          category: 'Exports',
          onRun: () => handleQuickExport('json'),
        },
        {
          id: 'download-csv',
          label: 'Download CSV Export',
          category: 'Exports',
          onRun: () => handleQuickExport('csv'),
        },
        {
          id: 'download-html',
          label: 'Download HTML Report',
          category: 'Exports',
          onRun: () => handleQuickExport('html'),
        },
        {
          id: 'open-strip',
          label: 'Clean & Strip Metadata…',
          category: 'Privacy',
          onRun: () => setStripOpen(true),
        },
        {
          id: 'tab-ai-detection',
          label: 'Open Provenance Screening',
          category: 'Sections',
          onRun: () => setActiveTab('ai'),
        },
        {
          id: 'tab-forensics',
          label: 'Open Forensics Workspace',
          category: 'Sections',
          onRun: () => setActiveTab('forensics'),
        },
        {
          id: 'tab-hex',
          label: 'Open Hex Viewer & Structure',
          category: 'Sections',
          onRun: () => setActiveTab('hex'),
        }
      );

      for (const sec of activeReport.sections) {
        items.push({
          id: `jump-${sec.id}`,
          label: `Jump to ${sec.title}`,
          category: 'Sections',
          hint: `${sec.entries.length}`,
          onRun: () => scrollToSection(sec.id),
        });
      }
    }

    return items;
  }, [
    theme,
    inspectionMode,
    comparePool.length,
    activeReport,
    valueMode,
    hideSensitive,
    handleReset,
    handleDownloadPdf,
    handleQuickExport,
    scrollToSection,
  ]);

  const totalFields = activeReport ? countTotalMetadataFields(activeReport) : 0;
  const totalConflicts = activeReport?.conflicts.length ?? 0;

  return (
    <div className="flex min-h-screen flex-col bg-[#F5F7FA] text-[#0F172A] transition-colors duration-200 dark:bg-[#090C11] dark:text-[#F1F5F9]">
      <Header
        hasResult={Boolean(activeReport) || workspaceMode === 'compare'}
        theme={theme}
        onToggleTheme={() => setTheme((prev) => (prev === 'dark' ? 'light' : 'dark'))}
        inspectionMode={inspectionMode}
        onToggleInspectionMode={() => setInspectionMode((prev) => (prev === 'local' ? 'server' : 'local'))}
        onTriggerUpload={handleTriggerUpload}
        onReset={handleReset}
        onOpenCompare={() => setWorkspaceMode('compare')}
        onOpenHistory={() => {
          setActiveReportId(null);
          setWorkspaceMode('inspector');
          window.setTimeout(() => {
            document.getElementById('history-section')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
          }, 40);
        }}
        onOpenDictionary={() => setDictionaryOpen(true)}
        onOpenCommandPalette={() => setPaletteOpen(true)}
      />

      <main className="mx-auto w-full max-w-[1440px] flex-1 px-3.5 py-5 sm:px-6 sm:py-8 lg:px-8 lg:py-10">
        {healthError && (
          <div
            role="alert"
            className="mb-6 flex items-start gap-3 rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-xs text-amber-950 dark:border-amber-800/70 dark:bg-amber-950/40 dark:text-amber-200"
          >
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
            <div className="min-w-0 flex-1">
              <p className="font-semibold">{healthError}</p>
              <p className="mt-0.5 opacity-90">
                Ensure the MetaScope API server is running and returns JSON from <code>/api/health</code>.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setHealthError(null)}
              aria-label="Dismiss API status banner"
              className="shrink-0 opacity-70 hover:opacity-100"
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>
        )}
        {toolNotice && !healthError && (
          <div
            role="status"
            className="mb-6 flex items-start gap-3 rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-xs text-amber-950 dark:border-amber-800/70 dark:bg-amber-950/40 dark:text-amber-200"
          >
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
            <div className="min-w-0 flex-1">
              <p className="font-semibold">Some optional server analysis tools are missing</p>
              <p className="mt-0.5 opacity-90">{toolNotice}</p>
            </div>
            <button
              type="button"
              onClick={() => setToolNotice(null)}
              aria-label="Dismiss tool availability notice"
              className="shrink-0 opacity-70 hover:opacity-100"
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>
        )}
        {workspaceMode === 'compare' ? (
          <CompareView
            reports={comparePool}
            hideSensitive={hideSensitive}
            onClose={() => setWorkspaceMode('inspector')}
          />
        ) : !activeReport ? (
          /* Landing & Upload View */
          <div className="mx-auto max-w-4xl">
            <div className="grid grid-cols-1 gap-7 sm:gap-10 lg:grid-cols-12 lg:items-start lg:gap-12">
              <div className="lg:col-span-5 lg:pt-2">
                <h1 className="font-display text-[1.75rem] font-bold leading-[1.12] tracking-tight text-[#0F172A] sm:text-4xl dark:text-[#F1F5F9]">
                  Inspect exact forensic metadata before you share.
                </h1>
                <p className="mt-3 text-[15px] leading-relaxed text-[#475569] sm:mt-4 sm:text-base dark:text-[#94A3B8]">
                  MetaScope extracts unmodified tags from images, RAW photos, videos, audio,
                  documents, archives, binaries, and source code in any programming language using
                  ExifTool and dedicated analyzers. Every upload is deleted immediately after
                  processing.
                </p>

                <dl className="mt-7 grid grid-cols-2 gap-x-6 gap-y-5 border-t border-[#E2E7EF] pt-6 text-sm dark:border-[#1F2837]">
                  <div>
                    <dt className="font-semibold text-[#0F172A] dark:text-[#F1F5F9]">Dual-pass accuracy</dt>
                    <dd className="mt-0.5 text-xs leading-relaxed text-[#64748B] dark:text-[#94A3B8]">
                      Raw vs interpreted values, timezone offsets, conflicts, and Derived labels.
                    </dd>
                  </div>
                  <div>
                    <dt className="font-semibold text-[#0F172A] dark:text-[#F1F5F9]">Provenance &amp; integrity scan</dt>
                    <dd className="mt-0.5 text-xs leading-relaxed text-[#64748B] dark:text-[#94A3B8]">
                      Screens metadata for provenance markers, edit traces, date inversions, and GPS exposure.
                    </dd>
                  </div>
                  <div>
                    <dt className="font-semibold text-[#0F172A] dark:text-[#F1F5F9]">Strip &amp; redact</dt>
                    <dd className="mt-0.5 text-xs leading-relaxed text-[#64748B] dark:text-[#94A3B8]">
                      Download cleaned files via ExifTool or redact PDF, JSON, CSV, and HTML.
                    </dd>
                  </div>
                  <div>
                    <dt className="font-semibold text-[#0F172A] dark:text-[#F1F5F9]">Local-only history</dt>
                    <dd className="mt-0.5 text-xs leading-relaxed text-[#64748B] dark:text-[#94A3B8]">
                      Recent inspections stay strictly in your browser&apos;s IndexedDB.
                    </dd>
                  </div>
                </dl>
              </div>

              <div className="lg:col-span-7">
                {!isProcessing && (
                  <div
                    role="tablist"
                    aria-label="Input method"
                    className="mb-3 grid w-full grid-cols-2 rounded-lg border border-[#E2E7EF] bg-white p-1 text-xs sm:inline-flex sm:w-auto dark:border-[#1F2837] dark:bg-[#10151E]"
                  >
                    <button
                      type="button"
                      role="tab"
                      aria-selected={inputMode === 'upload'}
                      onClick={() => setInputMode('upload')}
                      className={`inline-flex min-h-[38px] items-center justify-center gap-1.5 rounded-md px-3.5 py-1.5 font-medium transition-colors sm:min-h-0 ${
                        inputMode === 'upload'
                          ? 'bg-[#F1F5F9] text-[#0F172A] dark:bg-[#1E293B] dark:text-[#F1F5F9]'
                          : 'text-[#64748B] hover:text-[#0F172A] dark:text-[#94A3B8] dark:hover:text-[#F1F5F9]'
                      }`}
                    >
                      <Upload className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Upload File</span>
                    </button>
                    <button
                      type="button"
                      role="tab"
                      aria-selected={inputMode === 'paste'}
                      onClick={() => setInputMode('paste')}
                      className={`inline-flex min-h-[38px] items-center justify-center gap-1.5 rounded-md px-3.5 py-1.5 font-medium transition-colors sm:min-h-0 ${
                        inputMode === 'paste'
                          ? 'bg-[#F1F5F9] text-[#0F172A] dark:bg-[#1E293B] dark:text-[#F1F5F9]'
                          : 'text-[#64748B] hover:text-[#0F172A] dark:text-[#94A3B8] dark:hover:text-[#F1F5F9]'
                      }`}
                    >
                      <FileCode className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Paste Code</span>
                    </button>
                  </div>
                )}

                {isProcessing && processingFile ? (
                  <ProgressBar
                    fileName={processingFile.name}
                    fileSize={processingFile.size}
                    phase={progress.phase}
                    percent={progress.percent}
                    detail={progress.detail}
                    etaSeconds={progress.etaSeconds}
                    onCancel={handleCancelProcessing}
                    batchLabel={
                      processingFile.batchTotal > 1
                        ? `${processingFile.batchIndex} of ${processingFile.batchTotal}`
                        : undefined
                    }
                  />
                ) : inputMode === 'paste' ? (
                  <PasteCodeTab
                    disabled={isProcessing}
                    isSubmitting={isPasting}
                    onAnalyze={(payload) => void handleAnalyzePastedCode(payload)}
                  />
                ) : (
                  <UploadDropzone
                    disabled={isProcessing}
                    validationError={validationError}
                    inspectionMode={inspectionMode}
                    onChangeInspectionMode={setInspectionMode}
                    c2paOnlineVerify={c2paOnlineVerify}
                    onChangeC2paOnlineVerify={setC2paOnlineVerify}
                    allowedCategories={allowedCategories}
                    onFilesSelected={(files) => void handleFilesSelected(files)}
                    fileInputRef={fileInputRef}
                  />
                )}

                {apiError && (
                  <div
                    role="alert"
                    className="mt-4 flex items-start gap-3 rounded-xl border border-red-200 bg-red-50 px-4 py-3.5 text-sm text-red-800 dark:border-red-900/60 dark:bg-red-950/40 dark:text-red-200"
                  >
                    <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                    <div className="min-w-0 flex-1">
                      <p className="font-medium">Inspection failed</p>
                      <p className="mt-0.5 text-xs leading-relaxed opacity-90">{apiError}</p>
                    </div>
                  </div>
                )}
              </div>
            </div>

            {/* Browser-Only Inspection History */}
            <section
              id="history-section"
              aria-labelledby="history-heading"
              className="mt-10 scroll-mt-24 border-t border-[#E2E7EF] pt-6 dark:border-[#1F2837]"
            >
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h2
                    id="history-heading"
                    className="flex items-center gap-2 font-display text-sm font-semibold text-[#0F172A] dark:text-[#F1F5F9]"
                  >
                    <History className="h-4 w-4 text-[#64748B]" aria-hidden="true" />
                    <span>Recent Local Inspections</span>
                  </h2>
                  <p className="mt-0.5 text-xs text-[#64748B] dark:text-[#94A3B8]">
                    Stored only in this browser via IndexedDB. Nothing is kept on the server.
                  </p>
                </div>

                {history.length > 0 && (
                  <div className="flex items-center gap-2">
                    {comparePool.length >= 2 && (
                      <button
                        type="button"
                        onClick={() => setWorkspaceMode('compare')}
                        className="inline-flex min-h-[34px] items-center gap-1.5 rounded-lg border border-[#CBD5E1] bg-white px-3 py-1.5 text-xs font-medium text-[#0F172A] hover:bg-[#F8FAFC] dark:border-[#2A3446] dark:bg-[#10151E] dark:text-[#F1F5F9]"
                      >
                        <ArrowLeftRight className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>Compare</span>
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => void handleClearHistory()}
                      className="inline-flex min-h-[34px] items-center gap-1.5 rounded-lg border border-[#CBD5E1] bg-white px-3 py-1.5 text-xs font-medium text-red-700 hover:bg-red-50 dark:border-[#2A3446] dark:bg-[#10151E] dark:text-red-400 dark:hover:bg-red-950/30"
                    >
                      <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Clear all</span>
                    </button>
                  </div>
                )}
              </div>

              {history.length === 0 ? (
                <p className="mt-4 text-xs text-[#64748B] dark:text-[#94A3B8]">
                  No inspections recorded yet. Upload a file to begin.
                </p>
              ) : (
                <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
                  {history.map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => handleOpenHistoryItem(item)}
                      className="flex items-start gap-3 rounded-xl border border-[#E2E7EF] bg-white p-3.5 text-left transition-colors hover:border-[#94A3B8] hover:bg-[#F8FAFC] dark:border-[#1F2837] dark:bg-[#10151E] dark:hover:border-[#334155] dark:hover:bg-[#141B26]"
                    >
                      <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-[#F1F5F9] text-[#475569] dark:bg-[#1A2232] dark:text-[#94A3B8]">
                        <CategoryIcon category={item.report.category} className="h-4 w-4" />
                      </div>
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-sm font-medium text-[#0F172A] dark:text-[#F1F5F9]">
                          {item.report.file.name}
                        </p>
                        <p className="mt-0.5 truncate font-mono text-[11px] text-[#64748B] tabular dark:text-[#94A3B8]">
                          {item.report.file.sizeFormatted} · {item.report.integrity.label}
                        </p>
                        <p className="mt-0.5 text-[10px] text-[#94A3B8]">
                          {formatDateTime(item.savedAt)}
                        </p>
                      </div>
                    </button>
                  ))}
                </div>
              )}
            </section>
          </div>
        ) : (
          /* 3-Zone Forensic Inspection Workspace */
          <div className="animate-scope-in space-y-5">
            {/* Batch results switcher */}
            {batchReports.length > 1 && (
              <div
                aria-label="Batch inspection results"
                className="flex items-center gap-2 overflow-x-auto pb-1 scope-scroll"
              >
                <span className="inline-flex items-center gap-1.5 pr-2 text-xs font-medium text-[#64748B] whitespace-nowrap shrink-0 dark:text-[#94A3B8]">
                  <Layers className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Batch ({batchReports.length})</span>
                </span>
                {batchReports.map((item) => {
                  const selected = item.id === activeReport.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => {
                        setActiveReportId(item.id);
                        setPdfError(null);
                      }}
                      className={`inline-flex min-h-[34px] max-w-[220px] items-center gap-2 rounded-lg border px-3 py-1 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                        selected
                          ? 'border-[#1D4ED8] bg-[#EFF6FF] text-[#1D4ED8] dark:border-[#3B82F6] dark:bg-[#172554]/50 dark:text-[#93C5FD]'
                          : 'border-[#E2E7EF] bg-white text-[#475569] hover:bg-[#F8FAFC] dark:border-[#1F2837] dark:bg-[#10151E] dark:text-[#94A3B8]'
                      }`}
                    >
                      <CategoryIcon category={item.category} className="h-3.5 w-3.5 shrink-0" />
                      <span className="truncate">{item.file.name}</span>
                    </button>
                  );
                })}
              </div>
            )}

            {/* Summary Header */}
            <div className="rounded-xl border border-[#E2E7EF] bg-white p-4 sm:p-6 dark:border-[#1F2837] dark:bg-[#10151E]">
              <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
                <div className="flex min-w-0 items-start gap-3 sm:gap-4">
                  <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[#F1F5F9] text-[#1D4ED8] sm:h-12 sm:w-12 dark:bg-[#1A2232] dark:text-[#60A5FA]">
                    <CategoryIcon category={activeReport.category} className="h-5 w-5 sm:h-6 sm:w-6" />
                  </div>
                  <div className="min-w-0">
                    <h1 className="break-words font-display text-lg font-bold tracking-tight text-[#0F172A] sm:truncate sm:text-2xl dark:text-[#F1F5F9]">
                      {activeReport.file.name}
                    </h1>
                    <p className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 font-mono text-[11px] text-[#64748B] tabular sm:text-xs dark:text-[#94A3B8]">
                      <span>{activeReport.file.sizeFormatted}</span>
                      <span aria-hidden="true">·</span>
                      <span>{activeReport.file.signatureLabel}</span>
                      <span aria-hidden="true">·</span>
                      <span>{totalFields} fields</span>
                      {totalConflicts > 0 && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="font-semibold text-amber-700 dark:text-amber-400">
                            {totalConflicts} {totalConflicts === 1 ? 'conflict' : 'conflicts'}
                          </span>
                        </>
                      )}
                      <span aria-hidden="true">·</span>
                      <span>{activeReport.id.slice(0, 8)}</span>
                    </p>
                  </div>
                </div>

                {/* Primary Actions */}
                <div className="flex flex-wrap items-center gap-2 print:hidden">
                  <button
                    type="button"
                    disabled={isGeneratingPdf}
                    onClick={() => void handleDownloadPdf()}
                    className="inline-flex min-h-[40px] flex-1 items-center justify-center gap-2 rounded-lg bg-[#1D4ED8] px-4 py-2 text-xs font-semibold text-white transition-colors hover:bg-[#1E40AF] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#1D4ED8] focus-visible:ring-offset-2 disabled:opacity-60 sm:flex-none whitespace-nowrap shrink-0 dark:bg-[#2563EB] dark:hover:bg-[#1D4ED8]"
                  >
                    {isGeneratingPdf ? (
                      <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                    ) : (
                      <Download className="h-4 w-4" aria-hidden="true" />
                    )}
                    <span>{isGeneratingPdf ? 'Building PDF…' : 'Download PDF'}</span>
                  </button>

                  {/* Export Dropdown */}
                  <div className="relative" ref={exportMenuRef}>
                    <button
                      type="button"
                      aria-expanded={exportMenuOpen}
                      aria-haspopup="menu"
                      onClick={() => setExportMenuOpen((prev) => !prev)}
                      className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border border-[#CBD5E1] bg-white px-3.5 py-2 text-xs font-medium text-[#0F172A] hover:bg-[#F8FAFC] dark:border-[#2A3446] dark:bg-[#1A2232] dark:text-[#F1F5F9] whitespace-nowrap shrink-0"
                    >
                      <span>Export</span>
                      <ChevronDown className="h-3.5 w-3.5 opacity-70" aria-hidden="true" />
                    </button>
                    {exportMenuOpen && (
                      <div
                        role="menu"
                        className="absolute right-0 z-20 mt-1.5 w-44 overflow-hidden rounded-lg border border-[#E2E7EF] bg-white py-1 shadow-lg dark:border-[#2A3446] dark:bg-[#151C28]"
                      >
                        <button
                          type="button"
                          role="menuitem"
                          onClick={() => handleQuickExport('json')}
                          className="flex w-full items-center gap-2 px-3.5 py-2 text-left text-xs text-[#0F172A] hover:bg-[#F1F5F9] dark:text-[#F1F5F9] dark:hover:bg-[#1E293B]"
                        >
                          <Download className="h-3.5 w-3.5 text-[#64748B]" aria-hidden="true" />
                          <span>JSON Report</span>
                        </button>
                        <button
                          type="button"
                          role="menuitem"
                          onClick={() => handleQuickExport('csv')}
                          className="flex w-full items-center gap-2 px-3.5 py-2 text-left text-xs text-[#0F172A] hover:bg-[#F1F5F9] dark:text-[#F1F5F9] dark:hover:bg-[#1E293B]"
                        >
                          <Download className="h-3.5 w-3.5 text-[#64748B]" aria-hidden="true" />
                          <span>CSV Spreadsheet</span>
                        </button>
                        <button
                          type="button"
                          role="menuitem"
                          onClick={() => handleQuickExport('html')}
                          className="flex w-full items-center gap-2 px-3.5 py-2 text-left text-xs text-[#0F172A] hover:bg-[#F1F5F9] dark:text-[#F1F5F9] dark:hover:bg-[#1E293B]"
                        >
                          <Download className="h-3.5 w-3.5 text-[#64748B]" aria-hidden="true" />
                          <span>HTML Summary</span>
                        </button>
                        <button
                          type="button"
                          role="menuitem"
                          onClick={() => {
                            setExportMenuOpen(false);
                            window.print();
                          }}
                          className="flex w-full items-center gap-2 px-3.5 py-2 text-left text-xs text-[#0F172A] hover:bg-[#F1F5F9] dark:text-[#F1F5F9] dark:hover:bg-[#1E293B]"
                        >
                          <Printer className="h-3.5 w-3.5 text-[#64748B]" aria-hidden="true" />
                          <span>Print View</span>
                        </button>
                      </div>
                    )}
                  </div>

                  <button
                    type="button"
                    onClick={() => setStripOpen(true)}
                    className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border border-[#CBD5E1] bg-white px-3.5 py-2 text-xs font-medium text-[#0F172A] hover:bg-[#F8FAFC] dark:border-[#2A3446] dark:bg-[#1A2232] dark:text-[#F1F5F9] whitespace-nowrap shrink-0"
                  >
                    <ShieldOff className="h-3.5 w-3.5 text-[#64748B]" aria-hidden="true" />
                    <span>Strip</span>
                  </button>

                  {comparePool.length >= 2 && (
                    <button
                      type="button"
                      onClick={() => setWorkspaceMode('compare')}
                      className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border border-[#CBD5E1] bg-white px-3.5 py-2 text-xs font-medium text-[#0F172A] hover:bg-[#F8FAFC] dark:border-[#2A3446] dark:bg-[#1A2232] dark:text-[#F1F5F9] whitespace-nowrap shrink-0"
                    >
                      <ArrowLeftRight className="h-3.5 w-3.5 text-[#64748B]" aria-hidden="true" />
                      <span>Compare</span>
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={handleReset}
                    aria-label="Inspect another file"
                    className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border border-[#CBD5E1] bg-white px-3 py-2 text-xs font-medium text-[#475569] hover:bg-[#F8FAFC] dark:border-[#2A3446] dark:bg-[#1A2232] dark:text-[#CBD5E1]"
                  >
                    <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                </div>
              </div>

              {pdfError && (
                <div
                  role="alert"
                  className="mt-4 flex items-center gap-2 rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs text-red-800 dark:border-red-900/60 dark:bg-red-950/40 dark:text-red-200"
                >
                  <AlertCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
                  <span>{pdfError}</span>
                </div>
              )}

              {activeReport.validity && activeReport.validity.status !== 'valid' && (
                <div
                  role="alert"
                  data-testid="damaged-file-banner"
                  className="mt-4 flex items-start gap-3 rounded-xl border border-red-300 bg-red-50 px-4 py-3 text-sm text-red-900 dark:border-red-900/70 dark:bg-red-950/50 dark:text-red-200"
                >
                  <AlertCircle className="mt-0.5 h-5 w-5 shrink-0 text-red-600 dark:text-red-400" aria-hidden="true" />
                  <div className="min-w-0 flex-1">
                    <p className="font-semibold">
                      {activeReport.validity.status === 'unreadable'
                        ? 'Corrupt or unreadable file detected'
                        : 'Damaged file structure detected'}
                    </p>
                    <p className="mt-0.5 text-xs leading-relaxed opacity-90">
                      {activeReport.validity.reasons.join(' ')} Integrity score is capped and results should not be treated as high confidence.
                    </p>
                  </div>
                </div>
              )}

              {apiError && (
                <div
                  role="alert"
                  className="mt-4 flex items-center gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-xs text-amber-900 dark:border-amber-800/60 dark:bg-amber-950/30 dark:text-amber-200"
                >
                  <AlertCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
                  <span>Partial batch warning: {apiError}</span>
                </div>
              )}
            </div>

            {/* 3-Column Desktop Grid: Left Nav | Main Content | Right Insights */}
            <div className="grid grid-cols-1 gap-6 xl:grid-cols-[196px_minmax(0,1fr)_288px]">
              {/* Sticky Left Section Navigator */}
              <nav
                aria-label="Metadata sections"
                className="hidden print:hidden xl:block"
              >
                <div className="sticky top-24 space-y-1">
                  <p className="px-2.5 pb-1.5 text-[11px] font-semibold text-[#64748B] dark:text-[#7C8CA4]">
                    Sections
                  </p>
                  {activeReport.sections.map((sec) => (
                    <button
                      key={sec.id}
                      type="button"
                      onClick={() => scrollToSection(sec.id)}
                      className="flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs font-medium text-[#475569] transition-colors hover:bg-[#E8EEF6] hover:text-[#0F172A] dark:text-[#94A3B8] dark:hover:bg-[#141B26] dark:hover:text-[#F1F5F9]"
                    >
                      <span className="truncate">{sec.title}</span>
                      <span className="font-mono text-[10px] text-[#94A3B8] tabular">
                        {sec.entries.length}
                      </span>
                    </button>
                  ))}
                  <div className="my-2 border-t border-[#E2E7EF] dark:border-[#1F2837]" />
                  {activeReport.aiDetection && (
                    <button
                      type="button"
                      onClick={() => setActiveTab('ai')}
                      className="flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs font-medium text-[#475569] transition-colors hover:bg-[#E8EEF6] hover:text-[#0F172A] dark:text-[#94A3B8] dark:hover:bg-[#141B26] dark:hover:text-[#F1F5F9]"
                    >
                      <span>Provenance &amp; AI</span>
                      <span className="font-mono text-[10px] text-[#94A3B8] tabular">
                        {activeReport.aiDetection.score ?? '—'}
                      </span>
                    </button>
                  )}
                  {activeReport.integrityReport && (
                    <button
                      type="button"
                      onClick={() => setActiveTab('integrity')}
                      className="flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs font-medium text-[#475569] transition-colors hover:bg-[#E8EEF6] hover:text-[#0F172A] dark:text-[#94A3B8] dark:hover:bg-[#141B26] dark:hover:text-[#F1F5F9]"
                    >
                      <span>Integrity</span>
                      <span className="font-mono text-[10px] text-[#94A3B8] tabular">
                        {activeReport.integrityReport.score}
                      </span>
                    </button>
                  )}
                  {activeReport.codeReport && (
                    <button
                      type="button"
                      onClick={() => setActiveTab('code')}
                      className="flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs font-medium text-[#475569] transition-colors hover:bg-[#E8EEF6] hover:text-[#0F172A] dark:text-[#94A3B8] dark:hover:bg-[#141B26] dark:hover:text-[#F1F5F9]"
                    >
                      <span>Code &amp; SBOM</span>
                    </button>
                  )}
                  {activeReport.archiveReport && (
                    <button
                      type="button"
                      onClick={() => setActiveTab('archive')}
                      className="flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs font-medium text-[#475569] transition-colors hover:bg-[#E8EEF6] hover:text-[#0F172A] dark:text-[#94A3B8] dark:hover:bg-[#141B26] dark:hover:text-[#F1F5F9]"
                    >
                      <span>Archive Tree</span>
                      <span className="font-mono text-[10px] text-[#94A3B8] tabular">
                        {activeReport.archiveReport.totalEntries}
                      </span>
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setActiveTab('forensics')}
                    className="flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs font-medium text-[#475569] transition-colors hover:bg-[#E8EEF6] hover:text-[#0F172A] dark:text-[#94A3B8] dark:hover:bg-[#141B26] dark:hover:text-[#F1F5F9]"
                  >
                    <span>Forensics</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => scrollToSection('hex')}
                    className="flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs font-medium text-[#475569] transition-colors hover:bg-[#E8EEF6] hover:text-[#0F172A] dark:text-[#94A3B8] dark:hover:bg-[#141B26] dark:hover:text-[#F1F5F9]"
                  >
                    <span>Hex &amp; Structure</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setActiveTab('json')}
                    className="flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs font-medium text-[#475569] transition-colors hover:bg-[#E8EEF6] hover:text-[#0F172A] dark:text-[#94A3B8] dark:hover:bg-[#141B26] dark:hover:text-[#F1F5F9]"
                  >
                    <span>JSON &amp; Exports</span>
                  </button>
                </div>
              </nav>

              {/* Main Content Column */}
              <div className="min-w-0 space-y-5">
                <PrivacyBanner
                  privacy={activeReport.privacy}
                  hideSensitive={hideSensitive}
                  onToggleHideSensitive={setHideSensitive}
                />

                {(activeReport.category === 'image' ||
                  activeReport.category === 'video' ||
                  activeReport.category === 'audio' ||
                  activeReport.category === 'document') && (
                  <MediaPreview report={activeReport} objectUrl={activeObjectUrl} />
                )}

                {activeReport.gps && (
                  <GpsMapCard
                    gps={activeReport.gps}
                    timeline={activeReport.timeline}
                    hideSensitive={hideSensitive}
                  />
                )}

                {/* Toolbar: View tabs + Raw/Interpreted + Search & Filters */}
                <div className="space-y-3 rounded-xl border border-[#E2E7EF] bg-white p-3 sm:p-3.5 print:hidden dark:border-[#1F2837] dark:bg-[#10151E]">
                  <div className="flex flex-col gap-2.5 lg:flex-row lg:flex-wrap lg:items-center lg:justify-between lg:gap-3">
                    <div
                      role="tablist"
                      aria-label="Inspection view mode"
                      className="flex w-full flex-nowrap gap-0.5 overflow-x-auto rounded-lg bg-[#F1F5F9] p-1 scope-scroll lg:inline-flex lg:w-auto lg:flex-wrap dark:bg-[#151C28]"
                    >
                      <button
                        type="button"
                        role="tab"
                        aria-selected={activeTab === 'sections'}
                        onClick={() => setActiveTab('sections')}
                        className={`shrink-0 whitespace-nowrap rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${
                          activeTab === 'sections'
                            ? 'bg-white text-[#0F172A] shadow-xs dark:bg-[#232E42] dark:text-[#F1F5F9]'
                            : 'text-[#64748B] hover:text-[#0F172A] dark:text-[#94A3B8] dark:hover:text-[#F1F5F9]'
                        }`}
                      >
                        Structured View
                      </button>
                      {activeReport.aiDetection && (
                        <button
                          type="button"
                          role="tab"
                          aria-selected={activeTab === 'ai'}
                          onClick={() => setActiveTab('ai')}
                          className={`inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${
                            activeTab === 'ai'
                              ? 'bg-white text-[#0F172A] shadow-xs dark:bg-[#232E42] dark:text-[#F1F5F9]'
                              : 'text-[#64748B] hover:text-[#0F172A] dark:text-[#94A3B8] dark:hover:text-[#F1F5F9]'
                          }`}
                        >
                          <Bot className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>
                            Provenance
                            {activeReport.aiDetection.aiSignalsCount > 0
                              ? ` (${activeReport.aiDetection.aiSignalsCount})`
                              : ''}
                          </span>
                        </button>
                      )}
                      {activeReport.integrityReport && (
                        <button
                          type="button"
                          role="tab"
                          aria-selected={activeTab === 'integrity'}
                          onClick={() => setActiveTab('integrity')}
                          className={`inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${
                            activeTab === 'integrity'
                              ? 'bg-white text-[#0F172A] shadow-xs dark:bg-[#232E42] dark:text-[#F1F5F9]'
                              : 'text-[#64748B] hover:text-[#0F172A] dark:text-[#94A3B8] dark:hover:text-[#F1F5F9]'
                          }`}
                        >
                          <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>Integrity ({activeReport.integrityReport.score})</span>
                        </button>
                      )}
                      {activeReport.codeReport && (
                        <button
                          type="button"
                          role="tab"
                          aria-selected={activeTab === 'code'}
                          onClick={() => setActiveTab('code')}
                          className={`inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${
                            activeTab === 'code'
                              ? 'bg-white text-[#0F172A] shadow-xs dark:bg-[#232E42] dark:text-[#F1F5F9]'
                              : 'text-[#64748B] hover:text-[#0F172A] dark:text-[#94A3B8] dark:hover:text-[#F1F5F9]'
                          }`}
                        >
                          <FileCode className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>Code &amp; SBOM</span>
                        </button>
                      )}
                      {activeReport.archiveReport && (
                        <button
                          type="button"
                          role="tab"
                          aria-selected={activeTab === 'archive'}
                          onClick={() => setActiveTab('archive')}
                          className={`inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${
                            activeTab === 'archive'
                              ? 'bg-white text-[#0F172A] shadow-xs dark:bg-[#232E42] dark:text-[#F1F5F9]'
                              : 'text-[#64748B] hover:text-[#0F172A] dark:text-[#94A3B8] dark:hover:text-[#F1F5F9]'
                          }`}
                        >
                          <Archive className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>Archive Tree</span>
                        </button>
                      )}
                      <button
                        type="button"
                        role="tab"
                        aria-selected={activeTab === 'forensics'}
                        onClick={() => setActiveTab('forensics')}
                        className={`inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${
                          activeTab === 'forensics'
                            ? 'bg-white text-[#0F172A] shadow-xs dark:bg-[#232E42] dark:text-[#F1F5F9]'
                            : 'text-[#64748B] hover:text-[#0F172A] dark:text-[#94A3B8] dark:hover:text-[#F1F5F9]'
                        }`}
                      >
                        <Microscope className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>Forensics</span>
                      </button>
                      <button
                        type="button"
                        role="tab"
                        aria-selected={activeTab === 'hex'}
                        onClick={() => setActiveTab('hex')}
                        className={`shrink-0 whitespace-nowrap rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${
                          activeTab === 'hex'
                            ? 'bg-white text-[#0F172A] shadow-xs dark:bg-[#232E42] dark:text-[#F1F5F9]'
                            : 'text-[#64748B] hover:text-[#0F172A] dark:text-[#94A3B8] dark:hover:text-[#F1F5F9]'
                        }`}
                      >
                        Hex &amp; Structure
                      </button>
                      <button
                        type="button"
                        role="tab"
                        aria-selected={activeTab === 'json'}
                        onClick={() => setActiveTab('json')}
                        className={`inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${
                          activeTab === 'json'
                            ? 'bg-white text-[#0F172A] shadow-xs dark:bg-[#232E42] dark:text-[#F1F5F9]'
                            : 'text-[#64748B] hover:text-[#0F172A] dark:text-[#94A3B8] dark:hover:text-[#F1F5F9]'
                        }`}
                      >
                        <Code2 className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>JSON</span>
                      </button>
                    </div>

                    {/* Raw ⇄ Interpreted segmented control */}
                    <div
                      role="group"
                      aria-label="Metadata value display mode"
                      className="grid w-full grid-cols-2 rounded-lg border border-[#E2E7EF] bg-[#F8FAFC] p-0.5 sm:inline-flex sm:w-auto dark:border-[#2A3446] dark:bg-[#0D121A]"
                    >
                      <button
                        type="button"
                        aria-pressed={valueMode === 'interpreted'}
                        onClick={() => setValueMode('interpreted')}
                        className={`min-h-[34px] rounded-md px-2.5 py-1 text-xs font-medium transition-colors sm:min-h-0 ${
                          valueMode === 'interpreted'
                            ? 'bg-white text-[#1D4ED8] shadow-xs dark:bg-[#1E293B] dark:text-[#60A5FA]'
                            : 'text-[#64748B] dark:text-[#94A3B8]'
                        }`}
                      >
                        Interpreted
                      </button>
                      <button
                        type="button"
                        aria-pressed={valueMode === 'raw'}
                        onClick={() => setValueMode('raw')}
                        className={`min-h-[34px] rounded-md px-2.5 py-1 text-xs font-medium transition-colors sm:min-h-0 ${
                          valueMode === 'raw'
                            ? 'bg-white text-[#1D4ED8] shadow-xs dark:bg-[#1E293B] dark:text-[#60A5FA]'
                            : 'text-[#64748B] dark:text-[#94A3B8]'
                        }`}
                      >
                        Raw
                      </button>
                    </div>
                  </div>

                  {activeTab === 'sections' && (
                    <div className="flex flex-wrap items-center gap-3 border-t border-[#EEF2F6] pt-3 dark:border-[#192130]">
                      <div className="relative w-full min-w-0 sm:min-w-[200px] sm:flex-1">
                        <Search
                          className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#94A3B8]"
                          aria-hidden="true"
                        />
                        <input
                          type="search"
                          value={searchQuery}
                          onChange={(e) => setSearchQuery(e.target.value)}
                          placeholder="Search tags, groups, values, or tools…"
                          aria-label="Filter metadata fields"
                          className="h-10 w-full rounded-lg border border-[#CBD5E1] bg-white pl-9 pr-8 text-[16px] text-[#0F172A] placeholder:text-[#94A3B8] focus:border-[#1D4ED8] focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]/20 sm:h-9 sm:text-xs dark:border-[#2A3446] dark:bg-[#0D121A] dark:text-[#F1F5F9]"
                        />
                        {searchQuery && (
                          <button
                            type="button"
                            onClick={() => setSearchQuery('')}
                            aria-label="Clear search"
                            className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[#94A3B8] hover:text-[#475569]"
                          >
                            <X className="h-3.5 w-3.5" aria-hidden="true" />
                          </button>
                        )}
                      </div>

                      <div className="flex flex-wrap items-center gap-4">
                        <label className="inline-flex cursor-pointer items-center gap-1.5 text-xs text-[#475569] dark:text-[#CBD5E1]">
                          <input
                            type="checkbox"
                            checked={onlySensitive}
                            onChange={(e) => setOnlySensitive(e.target.checked)}
                            className="h-4 w-4 rounded border-[#CBD5E1] text-[#1D4ED8] sm:h-3.5 sm:w-3.5"
                          />
                          <span>Only sensitive</span>
                        </label>

                        <label className="inline-flex cursor-pointer items-center gap-1.5 text-xs text-[#475569] dark:text-[#CBD5E1]">
                          <input
                            type="checkbox"
                            checked={onlyConflicts}
                            onChange={(e) => setOnlyConflicts(e.target.checked)}
                            className="h-4 w-4 rounded border-[#CBD5E1] text-[#1D4ED8] sm:h-3.5 sm:w-3.5"
                          />
                          <span>Only conflicts</span>
                        </label>
                      </div>
                    </div>
                  )}
                </div>

                {/* Hash verification matcher */}
                {activeTab === 'sections' && (
                  <div className="rounded-xl border border-[#E2E7EF] bg-white px-3.5 py-3 text-xs sm:px-4 dark:border-[#1F2837] dark:bg-[#10151E]">
                    <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center sm:gap-3">
                      <label htmlFor="expected-hash-input" className="shrink-0 font-medium text-[#0F172A] dark:text-[#F1F5F9]">
                        Verify expected hash:
                      </label>
                      <input
                        id="expected-hash-input"
                        type="text"
                        value={expectedHash}
                        onChange={(e) => setExpectedHash(e.target.value)}
                        placeholder="Paste CRC-32, MD5, SHA-1, SHA-256, SHA-384, SHA-512, SHA3, BLAKE2b, BLAKE3, dHash, aHash, or pHash…"
                        className="h-9 w-full rounded-lg border border-[#CBD5E1] bg-white px-3 font-mono text-[16px] text-[#0F172A] placeholder:text-[#94A3B8] sm:h-8 sm:min-w-[220px] sm:flex-1 sm:text-[11px] dark:border-[#2A3446] dark:bg-[#0D121A] dark:text-[#F1F5F9]"
                      />
                      {expectedHash.trim() && (() => {
                        const needle = expectedHash.trim().toLowerCase();
                        const candidates: Array<[string, string | null | undefined]> = [
                          ['CRC-32', activeReport.file.crc32],
                          ['MD5', activeReport.file.md5],
                          ['SHA-1', activeReport.file.sha1],
                          ['SHA-256', activeReport.file.sha256],
                          ['SHA-384', activeReport.file.sha384],
                          ['SHA-512', activeReport.file.sha512],
                          ['SHA3-256', activeReport.file.sha3_256],
                          ['SHA3-512', activeReport.file.sha3_512],
                          ['BLAKE2b-512', activeReport.file.blake2b512],
                          ['BLAKE3', activeReport.file.blake3],
                          ['dHash', activeReport.file.perceptualHash],
                          ['aHash', activeReport.file.aHash],
                          ['pHash', activeReport.file.pHash],
                        ];
                        const match = candidates.find(
                          ([, val]) => val && val.split(' ')[0].toLowerCase() === needle
                        );
                        return match ? (
                          <span className="inline-flex items-center gap-1 font-medium text-emerald-700 dark:text-emerald-400">
                            <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
                            <span>Matches {match[0]}</span>
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 font-medium text-red-700 dark:text-red-400">
                            <AlertCircle className="h-4 w-4" aria-hidden="true" />
                            <span>No match</span>
                          </span>
                        );
                      })()}
                    </div>
                  </div>
                )}

                {/* Active Panel */}
                {activeTab === 'sections' ? (
                  filteredSections.length === 0 ? (
                    <div className="rounded-xl border border-[#E2E7EF] bg-white p-10 text-center text-sm text-[#64748B] dark:border-[#1F2837] dark:bg-[#10151E] dark:text-[#94A3B8]">
                      No metadata fields match the active filters.
                    </div>
                  ) : (
                    <div className="space-y-4">
                      {filteredSections.map((section) => (
                        <MetadataSection
                          key={section.id}
                          section={section}
                          hideSensitive={hideSensitive}
                          valueMode={valueMode}
                          defaultOpen={section.id !== 'raw' || Boolean(searchQuery.trim())}
                        />
                      ))}
                    </div>
                  )
                ) : activeTab === 'ai' && activeReport.aiDetection ? (
                  <AiDetectionPanel
                    report={activeReport.aiDetection}
                    pixelAnalysis={activeReport.pixelAnalysis}
                    videoForensics={activeReport.videoForensics}
                    audioForensics={activeReport.audioForensics}
                    documentForensics={activeReport.documentForensics}
                    codeProvenance={activeReport.codeProvenance}
                    hideSensitive={hideSensitive}
                  />
                ) : activeTab === 'integrity' && activeReport.integrityReport ? (
                  <IntegrityPanel report={activeReport.integrityReport} />
                ) : activeTab === 'code' && activeReport.codeReport ? (
                  <CodeReportPanel
                    report={activeReport.codeReport}
                    fileName={activeReport.file.name}
                    hideSensitive={hideSensitive}
                  />
                ) : activeTab === 'archive' && activeReport.archiveReport ? (
                  <ArchiveTreePanel
                    report={activeReport.archiveReport}
                    fileName={activeReport.file.name}
                  />
                ) : activeTab === 'forensics' ? (
                  <ForensicsTab
                    forensics={activeReport.forensics}
                    hideSensitive={hideSensitive}
                  />
                ) : activeTab === 'hex' ? (
                  <HexStructurePanel
                    structure={activeReport.structure}
                    xmpPacketXml={activeReport.assets?.xmpPacketXml ?? null}
                    hideSensitive={hideSensitive}
                  />
                ) : (
                  <JsonPanel
                    report={activeReport}
                    hideSensitive={hideSensitive}
                    valueMode={valueMode}
                  />
                )}
              </div>

              {/* Sticky Right Smart Insights Sidebar */}
              <div className="xl:sticky xl:top-24 xl:self-start">
                <InsightsSidebar
                  integrity={activeReport.integrity}
                  aiDetection={activeReport.aiDetection}
                  onOpenAiTab={() => setActiveTab('ai')}
                  insights={activeReport.insights}
                  tools={activeReport.tools}
                  hideSensitive={hideSensitive}
                />
              </div>
            </div>
          </div>
        )}
      </main>

      <footer className="mt-8 border-t border-[#E2E7EF] bg-white py-4 print:hidden dark:border-[#1F2837] dark:bg-[#090C11]">
        <div className="mx-auto flex max-w-[1440px] flex-wrap items-center justify-center gap-2.5 px-4 text-center text-xs text-[#64748B] sm:justify-between sm:px-6 sm:text-left lg:px-8 dark:text-[#94A3B8]">
          <div className="flex flex-wrap items-center justify-center gap-2.5 sm:justify-start sm:gap-3">
            <BrandLogo size={20} showWordmark={false} />
            <p className="leading-relaxed">
              MetaScope · Uploads are verified by magic bytes and deleted immediately after
              processing.
              <span className="hidden sm:inline">
                {' '}Press{' '}
                <kbd className="rounded border border-[#CBD5E1] px-1 py-0.5 font-mono text-[10px] dark:border-[#2A3446]">
                  Ctrl+K
                </kbd>{' '}
                for quick commands.
              </span>
            </p>
          </div>
        </div>
      </footer>

      {stripOpen && activeReport && (
        <StripModal
          file={activeFile}
          fileName={activeReport.file.name}
          onClose={() => setStripOpen(false)}
        />
      )}

      <CommandPalette
        open={paletteOpen}
        items={commandItems}
        onClose={() => setPaletteOpen(false)}
      />

      <MetadataDictionaryModal
        open={dictionaryOpen}
        onClose={() => setDictionaryOpen(false)}
      />
    </div>
  );
}
