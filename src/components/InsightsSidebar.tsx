import { AlertTriangle, Bot, CheckCircle2, ChevronRight, HelpCircle, Info, ShieldAlert, ShieldCheck, Wrench } from 'lucide-react';
import type { AiDetectionReport, IntegrityIndicator, SmartInsight, ToolProvenance } from '../types/metadata';

interface InsightsSidebarProps {
  integrity: IntegrityIndicator;
  aiDetection?: AiDetectionReport | null;
  onOpenAiTab?: () => void;
  insights: SmartInsight[];
  tools: ToolProvenance[];
  hideSensitive: boolean;
}

export function InsightsSidebar({
  integrity,
  aiDetection,
  onOpenAiTab,
  insights,
  tools,
  hideSensitive,
}: InsightsSidebarProps) {
  const integrityStyle =
    integrity.level === 'alert'
      ? {
          wrap: 'border-red-200 bg-red-50/70 dark:border-red-900/60 dark:bg-red-950/30',
          icon: <ShieldAlert className="h-5 w-5 shrink-0 text-red-600 dark:text-red-400" aria-hidden="true" />,
          title: 'text-red-900 dark:text-red-200',
          desc: 'text-red-800 dark:text-red-300/90',
        }
      : integrity.level === 'caution'
        ? {
            wrap: 'border-amber-200 bg-amber-50/70 dark:border-amber-800/60 dark:bg-amber-950/30',
            icon: <AlertTriangle className="h-5 w-5 shrink-0 text-amber-600 dark:text-amber-400" aria-hidden="true" />,
            title: 'text-amber-900 dark:text-amber-200',
            desc: 'text-amber-800 dark:text-amber-300/90',
          }
        : {
            wrap: 'border-emerald-200 bg-emerald-50/70 dark:border-emerald-900/60 dark:bg-emerald-950/30',
            icon: <CheckCircle2 className="h-5 w-5 shrink-0 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />,
            title: 'text-emerald-900 dark:text-emerald-200',
            desc: 'text-emerald-800 dark:text-emerald-300/90',
          };

  const layers = aiDetection?.layers;
  const sidebarVerdictKey = layers?.finalVerdict ?? aiDetection?.verdict ?? null;
  const sidebarTitleRaw = layers?.finalVerdictLabel ?? aiDetection?.verdictLabel ?? '';
  const sidebarConfidence = layers?.confidence ?? aiDetection?.confidence ?? 'none';
  const sidebarTitle =
    hideSensitive && aiDetection?.detectedTool
      ? sidebarTitleRaw.replace(aiDetection.detectedTool, 'Detected Tool')
      : sidebarTitleRaw;

  const aiStyle = aiDetection
    ? sidebarVerdictKey === 'ai_verified_provenance' ||
      sidebarVerdictKey === 'likely_ai_classifier' ||
      sidebarVerdictKey === 'ai_manipulated' ||
      sidebarVerdictKey === 'ai_markers_found'
      ? {
          wrap: 'border-rose-200 bg-rose-50/70 hover:bg-rose-50 dark:border-rose-900/60 dark:bg-rose-950/30 dark:hover:bg-rose-950/45',
          icon: <Bot className="h-5 w-5 shrink-0 text-rose-600 dark:text-rose-400" aria-hidden="true" />,
          title: 'text-rose-900 dark:text-rose-200',
          desc: 'text-rose-800 dark:text-rose-300/90',
          bar: 'bg-rose-600 dark:bg-rose-400',
        }
      : sidebarVerdictKey === 'inconclusive' || sidebarVerdictKey === 'conflicting_signals'
        ? {
            wrap: 'border-amber-200 bg-amber-50/70 hover:bg-amber-50 dark:border-amber-800/60 dark:bg-amber-950/30 dark:hover:bg-amber-950/45',
            icon: <AlertTriangle className="h-5 w-5 shrink-0 text-amber-600 dark:text-amber-400" aria-hidden="true" />,
            title: 'text-amber-900 dark:text-amber-200',
            desc: 'text-amber-800 dark:text-amber-300/90',
            bar: 'bg-amber-500',
          }
        : sidebarVerdictKey === 'human_origin_evidence' || sidebarVerdictKey === 'camera_markers_found'
          ? {
              wrap: 'border-sky-200 bg-sky-50/70 hover:bg-sky-50 dark:border-sky-900/60 dark:bg-sky-950/30 dark:hover:bg-sky-950/45',
              icon: <ShieldCheck className="h-5 w-5 shrink-0 text-sky-600 dark:text-sky-400" aria-hidden="true" />,
              title: 'text-sky-900 dark:text-sky-200',
              desc: 'text-sky-800 dark:text-sky-300/90',
              bar: 'bg-sky-600 dark:bg-sky-400',
            }
          : {
              wrap: 'border-[#CBD5E1] bg-white hover:bg-[#F8FAFC] dark:border-[#2A3446] dark:bg-[#10151E] dark:hover:bg-[#151C28]',
              icon: <HelpCircle className="h-5 w-5 shrink-0 text-[#64748B] dark:text-[#94A3B8]" aria-hidden="true" />,
              title: 'text-[#0F172A] dark:text-[#F1F5F9]',
              desc: 'text-[#475569] dark:text-[#94A3B8]',
              bar: 'bg-slate-400 dark:bg-slate-500',
            }
    : null;

  return (
    <aside aria-label="Smart insights and tool provenance" className="space-y-4">
      {/* Metadata Provenance Summary Card */}
      {aiDetection && aiStyle && (
        <button
          type="button"
          onClick={onOpenAiTab}
          className={`w-full rounded-xl border p-4 text-left transition-colors ${aiStyle.wrap}`}
        >
          <div className="flex items-start justify-between gap-2">
            <div className="flex min-w-0 items-start gap-3">
              {aiStyle.icon}
              <div className="min-w-0">
                <p className="text-[11px] font-medium text-[#475569] dark:text-[#94A3B8]">
                  Provenance Screening
                </p>
                <h3 className={`font-display text-sm font-semibold leading-snug ${aiStyle.title}`}>
                  {sidebarTitle}
                </h3>
              </div>
            </div>
            <ChevronRight className="mt-0.5 h-4 w-4 shrink-0 opacity-60" aria-hidden="true" />
          </div>

          <div className="mt-3" title={aiDetection.scoreTooltip}>
            <div className="mb-1 flex items-center justify-between font-mono text-[10px] text-[#475569] tabular dark:text-[#94A3B8]">
              <span>
                {aiDetection.score === null
                  ? 'No provenance data'
                  : `Evidence score: ${aiDetection.score}/100`}
              </span>
              <span className="uppercase">{sidebarConfidence} conf.</span>
            </div>
            {aiDetection.score !== null && (
              <div className="h-1.5 w-full overflow-hidden rounded-full bg-black/10 dark:bg-white/10">
                <div
                  className={`h-full rounded-full transition-all duration-300 ${aiStyle.bar}`}
                  style={{ width: `${Math.max(3, Math.min(100, aiDetection.score))}%` }}
                />
              </div>
            )}
          </div>

          <p className={`mt-2 text-[11px] leading-relaxed ${aiStyle.desc}`}>
            {aiDetection.aiSignalsCount} AI marker{aiDetection.aiSignalsCount === 1 ? '' : 's'} ·{' '}
            {aiDetection.humanSignalsCount} unverified camera note{aiDetection.humanSignalsCount === 1 ? '' : 's'} — click for details &amp; limits.
          </p>
        </button>
      )}

      {/* Integrity Indicator */}
      <div className={`rounded-xl border p-4 ${integrityStyle.wrap}`}>
        <div className="flex items-start gap-3">
          {integrityStyle.icon}
          <div className="min-w-0">
            <p className="text-[11px] font-medium text-[#475569] dark:text-[#94A3B8]">
              Metadata integrity
            </p>
            <h3 className={`font-display text-sm font-semibold ${integrityStyle.title}`}>
              {integrity.label}
            </h3>
            <p className={`mt-1 text-xs leading-relaxed ${integrityStyle.desc}`}>
              {integrity.summary}
            </p>
          </div>
        </div>
      </div>

      {/* Smart Insights List */}
      <div className="rounded-xl border border-[#E2E7EF] bg-white p-4 dark:border-[#1F2837] dark:bg-[#10151E]">
        <h3 className="font-display text-sm font-semibold text-[#0F172A] dark:text-[#F1F5F9]">
          Smart Insights
        </h3>
        <p className="mt-0.5 text-[11px] text-[#64748B] dark:text-[#94A3B8]">
          Interpretations indicate possibilities, not proof.
        </p>

        {insights.length === 0 ? (
          <p className="mt-4 text-xs text-[#64748B] dark:text-[#94A3B8]">
            No notable edit traces, conflicts, or risk flags were observed.
          </p>
        ) : (
          <ul className="mt-4 divide-y divide-[#EEF2F6] dark:divide-[#192130]">
            {insights.map((ins) => {
              const redacted =
                hideSensitive &&
                (ins.category === 'gps' ||
                  ins.category === 'device' ||
                  ins.category === 'software' ||
                  ins.category === 'document');
              return (
                <li key={ins.id} className="py-3 first:pt-0 last:pb-0">
                  <div className="flex items-start gap-2">
                    {ins.severity === 'high' ? (
                      <ShieldAlert className="mt-0.5 h-3.5 w-3.5 shrink-0 text-red-600 dark:text-red-400" aria-hidden="true" />
                    ) : ins.severity === 'medium' ? (
                      <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-600 dark:text-amber-400" aria-hidden="true" />
                    ) : (
                      <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#1D4ED8] dark:text-[#60A5FA]" aria-hidden="true" />
                    )}
                    <div className="min-w-0">
                      <p className="text-xs font-semibold text-[#0F172A] dark:text-[#F1F5F9]">
                        {ins.title}
                      </p>
                      <p className="mt-1 text-xs leading-relaxed text-[#475569] dark:text-[#94A3B8]">
                        {redacted ? 'Details hidden while redaction mode is enabled.' : ins.explanation}
                      </p>
                      {ins.evidenceFields.length > 0 && (
                        <p className="mt-1.5 font-mono text-[10px] text-[#64748B] dark:text-[#7C8CA4]">
                          Based on: {ins.evidenceFields.join(', ')}
                        </p>
                      )}
                    </div>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </div>

      {/* Extraction Tools Provenance */}
      <div className="rounded-xl border border-[#E2E7EF] bg-white p-4 dark:border-[#1F2837] dark:bg-[#10151E]">
        <h3 className="flex items-center gap-1.5 font-display text-xs font-semibold text-[#0F172A] dark:text-[#F1F5F9]">
          <Wrench className="h-3.5 w-3.5 text-[#64748B]" aria-hidden="true" />
          <span>Extraction Engines</span>
        </h3>
        <ul className="mt-3 space-y-2">
          {tools.map((tool) => (
            <li key={tool.name} className="text-xs">
              <div className="flex items-baseline justify-between gap-2">
                <span className="font-medium text-[#0F172A] dark:text-[#F1F5F9]">{tool.name}</span>
                {tool.version && (
                  <span className="font-mono text-[10px] text-[#64748B] tabular dark:text-[#94A3B8]">
                    {tool.version}
                  </span>
                )}
              </div>
              <p className="text-[11px] text-[#64748B] dark:text-[#94A3B8]">{tool.role}</p>
            </li>
          ))}
        </ul>
      </div>
    </aside>
  );
}
