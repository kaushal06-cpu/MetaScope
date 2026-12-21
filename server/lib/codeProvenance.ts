import type { CodeAnalysisReport, CodeProvenanceFinding, CodeProvenanceReport } from '../../src/types/metadata';

const AI_CONFIG_FILENAMES = new Set([
  '.cursorrules',
  '.cursorignore',
  'claude.md',
  'agents.md',
  'copilot-instructions.md',
  '.windsurfrules',
  '.aider.conf.yml',
]);

const LOCKFILE_NAMES = new Set([
  'package-lock.json',
  'yarn.lock',
  'pnpm-lock.yaml',
  'cargo.lock',
  'poetry.lock',
  'pipfile.lock',
  'composer.lock',
  'gemfile.lock',
  'go.sum',
]);

/**
 * Inspects source code strictly for explicit generation markers, AI tool attribution
 * comments, git commit trailers, editor config artifacts, and lockfile provenance.
 *
 * NEVER claims code is AI-generated based on style, variable names, comments, or formatting.
 */
export function analyzeCodeProvenance(
  text: string,
  fileName: string,
  codeReport: CodeAnalysisReport | null
): CodeProvenanceReport {
  const findings: CodeProvenanceFinding[] = [];
  const baseName = (fileName.split(/[/\\]/).pop() ?? fileName).toLowerCase();

  if (AI_CONFIG_FILENAMES.has(baseName)) {
    findings.push({
      id: 'editor-ai-config',
      kind: 'editor_config',
      label: `AI-assistant workspace configuration file (${baseName})`,
      line: null,
      detail: 'Filename matches a repository instruction/config file used by AI coding assistants. Does not indicate authorship of other source files.',
      evidence: baseName,
    });
  }

  if (LOCKFILE_NAMES.has(baseName)) {
    findings.push({
      id: 'lockfile-artifact',
      kind: 'lockfile_artifact',
      label: `Package manager lockfile (${baseName})`,
      line: null,
      detail: 'Machine-generated dependency resolution lockfile (normal build tooling artifact, not LLM authorship).',
      evidence: baseName,
    });
  }

  const lines = text.split(/\r?\n/);
  const generatedRegex =
    /(?:@generated\b|auto-?generated\b|do\s+not\s+edit\b|code\s+generated\s+by\s+[A-Za-z0-9_.-]+|this\s+file\s+(?:is|was)\s+(?:auto-?)?generated)/i;
  const aiAttrRegex =
    /(?:generated|written|created|authored|drafted)\s+(?:by|with|using)\s+(?:chatgpt|gpt-?[345o]|openai|claude|anthropic|github\s+copilot|copilot|gemini|cursor|codex|codewhisperer|amazon\s+q|tabnine|windsurf|deepseek|llama)/i;
  const trailerRegex =
    /^\s*(?:\/\/+|#+|\*+|--|<!--)?\s*(?:co-authored-by|generated-by|assisted-by)\s*:\s*(.+)$/i;

  let hasGeneratedMarkers = false;
  let hasExplicitAiAttribution = false;

  for (let i = 0; i < Math.min(lines.length, 4000); i += 1) {
    const line = lines[i];
    const lineNum = i + 1;

    if (generatedRegex.test(line) && findings.filter((f) => f.kind === 'generated_marker').length < 5) {
      hasGeneratedMarkers = true;
      findings.push({
        id: `gen-marker-${lineNum}`,
        kind: 'generated_marker',
        label: 'Explicit code-generator header/marker',
        line: lineNum,
        detail: 'File declares itself as generated output (commonly from compilers, OpenAPI, Protobuf, Prisma, or scaffolding tools).',
        evidence: line.trim().slice(0, 120),
      });
    }

    if (aiAttrRegex.test(line) && findings.filter((f) => f.kind === 'ai_attribution').length < 5) {
      hasExplicitAiAttribution = true;
      findings.push({
        id: `ai-attr-${lineNum}`,
        kind: 'ai_attribution',
        label: 'Explicit AI assistant attribution notice',
        line: lineNum,
        detail: 'Source contains an explicit text/comment statement attributing code generation to an AI assistant (unverified self-report).',
        evidence: line.trim().slice(0, 120),
      });
    }

    const trailerMatch = trailerRegex.exec(line);
    if (trailerMatch && findings.filter((f) => f.kind === 'git_trailer').length < 5) {
      const value = trailerMatch[1].trim();
      const isAiTrailer = /claude|copilot|chatgpt|openai|gemini|cursor|anthropic|noreply@anthropic|bot/i.test(value);
      if (isAiTrailer) hasExplicitAiAttribution = true;
      findings.push({
        id: `git-trailer-${lineNum}`,
        kind: 'git_trailer',
        label: isAiTrailer ? 'Git/attribution trailer referencing an AI tool' : 'Git Co-authored-by / attribution trailer',
        line: lineNum,
        detail: isAiTrailer
          ? 'Trailer references a known AI assistant or bot identity (unverified metadata).'
          : 'Standard multi-author attribution trailer.',
        evidence: line.trim().slice(0, 120),
      });
    }
  }

  if (codeReport?.manifestType && codeReport.dependencies.length > 0) {
    const aiSdks = codeReport.dependencies.filter((d) =>
      /openai|anthropic|@google\/genai|langchain|llamaindex|transformers|huggingface|ollama/i.test(d.name)
    );
    if (aiSdks.length > 0) {
      findings.push({
        id: 'dep-ai-sdk',
        kind: 'dependency_note',
        label: `AI/ML library dependencies declared (${aiSdks.length})`,
        line: null,
        detail: `Manifest references AI SDK(s): ${aiSdks.slice(0, 5).map((d) => d.name).join(', ')}. Using an AI library does NOT imply the code itself was AI-written.`,
        evidence: aiSdks.slice(0, 5).map((d) => `${d.name}@${d.version}`).join(', '),
      });
    }
  }

  return {
    hasGeneratedMarkers,
    hasExplicitAiAttribution,
    findings,
    styleNotice:
      'Coding style, variable names, indentation, docstrings, and comments are NEVER used to claim AI authorship.',
    limits: [
      'Git commit history is only inspectable when analyzing a local repository path or when trailers appear in uploaded text.',
      'Explicit attribution comments can be added, edited, or deleted by anyone.',
      'Statistical AI source-code classifiers are intentionally disabled due to high false-positive rates.',
    ],
  };
}

export interface GitCommitProvenanceEntry {
  hash: string;
  authorName: string;
  dateIso: string;
  subject: string;
  trailers: Array<{ key: string; value: string; isAiRelated: boolean }>;
}

export interface GitRepositoryProvenanceReport {
  available: boolean;
  repoPath: string;
  commitsInspected: number;
  aiTrailerCommits: number;
  commits: GitCommitProvenanceEntry[];
  aiConfigFilesPresent: string[];
  note: string;
}

const AI_TRAILER_VALUE_PATTERN =
  /claude|copilot|chatgpt|openai|gemini|cursor|anthropic|noreply@anthropic|codex|windsurf|codewhisperer|amazon\s*q|tabnine|deepseek|\[bot\]/i;

/**
 * Safely ingests bounded commit history and explicit AI/agent attribution trailers
 * from a local Git repository using execFile (no shell interpolation).
 * Never classifies repository code as AI-written based on coding style.
 */
export async function analyzeGitRepositoryProvenance(
  repoPath: string,
  options?: { maxCommits?: number; timeoutMs?: number }
): Promise<GitRepositoryProvenanceReport> {
  const { execFile } = await import('node:child_process');
  const fs = await import('node:fs');
  const path = await import('node:path');
  const { promisify } = await import('node:util');
  const execFileAsync = promisify(execFile);

  const resolved = path.resolve(repoPath);
  const maxCommits = Math.max(1, Math.min(200, options?.maxCommits ?? 50));
  const timeoutMs = Math.min(options?.timeoutMs ?? 8000, 15_000);

  if (!fs.existsSync(path.join(resolved, '.git'))) {
    return {
      available: false,
      repoPath: resolved,
      commitsInspected: 0,
      aiTrailerCommits: 0,
      commits: [],
      aiConfigFilesPresent: [],
      note: 'Target directory does not contain a .git repository.',
    };
  }

  const aiConfigFilesPresent = Array.from(AI_CONFIG_FILENAMES).filter((name) =>
    fs.existsSync(path.join(resolved, name))
  );

  try {
    const SEP = '\x1e';
    const FIELD = '\x1f';
    const { stdout } = await execFileAsync(
      'git',
      [
        '-C',
        resolved,
        'log',
        `-${maxCommits}`,
        `--pretty=format:%H${FIELD}%an${FIELD}%aI${FIELD}%s${FIELD}%b${SEP}`,
      ],
      { timeout: timeoutMs, maxBuffer: 2 * 1024 * 1024 }
    );

    const commits: GitCommitProvenanceEntry[] = [];
    let aiTrailerCommits = 0;

    for (const raw of stdout.split(SEP)) {
      const cleaned = raw.trim();
      if (!cleaned) continue;
      const parts = cleaned.split(FIELD);
      const hash = (parts[0] ?? '').trim();
      const authorName = (parts[1] ?? '').trim();
      const dateIso = (parts[2] ?? '').trim();
      const subject = (parts[3] ?? '').trim();
      const body = parts[4] ?? '';
      const trailers: GitCommitProvenanceEntry['trailers'] = [];

      for (const line of body.split(/\r?\n/)) {
        const m = /^\s*(co-authored-by|generated-by|assisted-by|signed-off-by)\s*:\s*(.+)$/i.exec(line);
        if (m) {
          const val = m[2].trim();
          trailers.push({
            key: m[1].toLowerCase(),
            value: val,
            isAiRelated: AI_TRAILER_VALUE_PATTERN.test(val),
          });
        }
      }
      if (trailers.some((t) => t.isAiRelated)) aiTrailerCommits += 1;
      commits.push({ hash, authorName, dateIso, subject, trailers });
    }

    return {
      available: true,
      repoPath: resolved,
      commitsInspected: commits.length,
      aiTrailerCommits,
      commits,
      aiConfigFilesPresent,
      note: `Inspected ${commits.length} commit(s); ${aiTrailerCommits} carried explicit AI/agent attribution trailer(s). Git trailers are self-reported metadata, not cryptographic proof.`,
    };
  } catch (err) {
    return {
      available: false,
      repoPath: resolved,
      commitsInspected: 0,
      aiTrailerCommits: 0,
      commits: [],
      aiConfigFilesPresent,
      note: `Git history inspection failed: ${err instanceof Error ? err.message : 'unknown error'}`,
    };
  }
}

