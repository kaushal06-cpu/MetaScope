import crypto from 'node:crypto';
import type {
  CodeAnalysisReport,
  CodeSecretFinding,
  CodeSuspiciousCall,
  ManifestDependency,
} from '../../src/types/metadata';

const EXT_TO_LANG: Record<string, string> = {
  // Python
  py: 'Python', pyw: 'Python', pyi: 'Python Stub', ipynb: 'Jupyter Notebook',
  // JavaScript / TypeScript
  js: 'JavaScript', mjs: 'JavaScript', cjs: 'JavaScript', jsx: 'JavaScript (JSX)',
  ts: 'TypeScript', mts: 'TypeScript', cts: 'TypeScript', tsx: 'TypeScript (TSX)',
  coffee: 'CoffeeScript',
  // Web templates & styles
  html: 'HTML', htm: 'HTML', xhtml: 'HTML', css: 'CSS', scss: 'SCSS', sass: 'Sass', less: 'Less', styl: 'Stylus',
  vue: 'Vue', svelte: 'Svelte', astro: 'Astro', ejs: 'EJS', hbs: 'Handlebars', pug: 'Pug', jade: 'Pug',
  twig: 'Twig', liquid: 'Liquid', jinja: 'Jinja', jinja2: 'Jinja', j2: 'Jinja',
  // Systems & compiled
  c: 'C', h: 'C/C++ Header', cc: 'C++', cpp: 'C++', cxx: 'C++', 'c++': 'C++', hh: 'C++ Header', hpp: 'C++ Header', hxx: 'C++ Header', 'h++': 'C++ Header',
  ino: 'Arduino', pde: 'Processing',
  rs: 'Rust', go: 'Go', zig: 'Zig', nim: 'Nim', cr: 'Crystal', d: 'D',
  asm: 'Assembly', s: 'Assembly', nasm: 'Assembly',
  f: 'Fortran', f90: 'Fortran', f95: 'Fortran', for: 'Fortran',
  cob: 'COBOL', cbl: 'COBOL', ada: 'Ada', adb: 'Ada', ads: 'Ada', pas: 'Pascal', pp: 'Pascal',
  wat: 'WebAssembly Text',
  // Hardware description
  v: 'Verilog', sv: 'SystemVerilog', svh: 'SystemVerilog', vhd: 'VHDL', vhdl: 'VHDL',
  // JVM / .NET / Apple / Mobile
  java: 'Java', kt: 'Kotlin', kts: 'Kotlin', scala: 'Scala', sc: 'Scala', groovy: 'Groovy', gvy: 'Groovy', gradle: 'Gradle',
  clj: 'Clojure', cljs: 'ClojureScript', cljc: 'Clojure', edn: 'EDN',
  cs: 'C#', fs: 'F#', fsi: 'F#', fsx: 'F#', vb: 'VB.NET', vbs: 'VBScript',
  swift: 'Swift', m: 'Objective-C', mm: 'Objective-C++', dart: 'Dart',
  // Scripting & functional
  php: 'PHP', phtml: 'PHP', rb: 'Ruby', erb: 'ERB', rake: 'Ruby', pl: 'Perl', pm: 'Perl', t: 'Perl',
  lua: 'Lua', r: 'R', rmd: 'R Markdown', jl: 'Julia',
  ex: 'Elixir', exs: 'Elixir', erl: 'Erlang', hrl: 'Erlang',
  hs: 'Haskell', lhs: 'Haskell', ml: 'OCaml', mli: 'OCaml', re: 'ReasonML', rei: 'ReasonML',
  elm: 'Elm', purs: 'PureScript',
  lisp: 'Common Lisp', lsp: 'Common Lisp', cl: 'Common Lisp', scm: 'Scheme', ss: 'Scheme', rkt: 'Racket', el: 'Emacs Lisp',
  pro: 'Prolog', tcl: 'Tcl',
  // Shell & automation
  sh: 'Shell', bash: 'Bash', zsh: 'Zsh', fish: 'Fish', ksh: 'Shell', csh: 'Shell', tcsh: 'Shell', dash: 'Shell',
  bat: 'Batch', cmd: 'Batch', ps1: 'PowerShell', psm1: 'PowerShell', psd1: 'PowerShell', awk: 'AWK', sed: 'Sed',
  // Query / Schema / Smart contracts
  sql: 'SQL', psql: 'SQL', plsql: 'PL/SQL', graphql: 'GraphQL', gql: 'GraphQL',
  proto: 'Protocol Buffers', prisma: 'Prisma', avro: 'Avro', thrift: 'Thrift',
  sol: 'Solidity', vy: 'Vyper', move: 'Move', cairo: 'Cairo',
  // Shaders / GPU
  glsl: 'GLSL', vert: 'GLSL', frag: 'GLSL', geom: 'GLSL', comp: 'GLSL', hlsl: 'HLSL', wgsl: 'WGSL', metal: 'Metal', cu: 'CUDA', cuh: 'CUDA',
  // Config / IaC / Build / Docs
  json: 'JSON', jsonc: 'JSONC', json5: 'JSON5', yaml: 'YAML', yml: 'YAML', toml: 'TOML',
  ini: 'INI', cfg: 'Config', conf: 'Config', properties: 'Properties', env: 'Dotenv',
  xml: 'XML', xsd: 'XML Schema', xsl: 'XSLT', xslt: 'XSLT', plist: 'Property List',
  tf: 'Terraform', tfvars: 'Terraform', hcl: 'HCL', nix: 'Nix', cmake: 'CMake', mk: 'Makefile', bzl: 'Starlark/Bazel',
  md: 'Markdown', mdx: 'MDX', rst: 'reStructuredText', adoc: 'AsciiDoc',
  tex: 'LaTeX', bib: 'BibTeX', typ: 'Typst', mod: 'Go Module', sum: 'Go Checksums', work: 'Go Workspace',
  diff: 'Diff/Patch', patch: 'Diff/Patch', csv: 'CSV', tsv: 'TSV', reg: 'Windows Registry',
  txt: 'Text',
};

function maskSecret(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.length <= 6) return '••••••';
  if (trimmed.length <= 12) return `${trimmed.slice(0, 2)}••••${trimmed.slice(-2)}`;
  return `${trimmed.slice(0, 4)}••••${trimmed.slice(-4)}`;
}

function shannonEntropy(str: string): number {
  if (!str) return 0;
  const freq = new Map<string, number>();
  for (let i = 0; i < str.length; i += 1) {
    const ch = str[i];
    freq.set(ch, (freq.get(ch) ?? 0) + 1);
  }
  let h = 0;
  for (const count of freq.values()) {
    const p = count / str.length;
    h -= p * Math.log2(p);
  }
  return Number(h.toFixed(3));
}

export function detectEncodingAndBom(buf: Buffer): { encoding: string; hasBom: boolean; text: string } {
  if (buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) {
    return { encoding: 'UTF-8 (BOM)', hasBom: true, text: buf.subarray(3).toString('utf8') };
  }
  if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe) {
    return { encoding: 'UTF-16LE (BOM)', hasBom: true, text: buf.subarray(2).toString('utf16le') };
  }
  if (buf.length >= 2 && buf[0] === 0xfe && buf[1] === 0xff) {
    const swapped = Buffer.allocUnsafe(Math.max(0, buf.length - 2));
    for (let i = 2; i + 1 < buf.length; i += 2) {
      swapped[i - 2] = buf[i + 1];
      swapped[i - 1] = buf[i];
    }
    return { encoding: 'UTF-16BE (BOM)', hasBom: true, text: swapped.toString('utf16le') };
  }
  const hasHigh = buf.some((b) => b >= 0x80);
  return { encoding: hasHigh ? 'UTF-8' : 'ASCII / UTF-8', hasBom: false, text: buf.toString('utf8') };
}

export function detectLanguage(
  fileName: string,
  text: string,
  hint?: string
): { language: string; method: CodeAnalysisReport['detectionMethod'] } {
  if (hint && hint.trim().length > 0 && hint.toLowerCase() !== 'auto') {
    return { language: hint.trim(), method: 'hint' };
  }

  const base = fileName.split(/[/\\]/).pop() ?? fileName;
  const baseLower = base.toLowerCase();
  if (baseLower === 'dockerfile' || baseLower === 'containerfile' || baseLower.startsWith('dockerfile.')) {
    return { language: 'Dockerfile', method: 'extension' };
  }
  if (baseLower === 'makefile' || baseLower === 'gnumakefile') return { language: 'Makefile', method: 'extension' };
  if (baseLower === 'cmakelists.txt') return { language: 'CMake', method: 'extension' };
  if (baseLower === 'gemfile' || baseLower === 'rakefile' || baseLower === 'podfile' || baseLower === 'fastfile' || baseLower === 'brewfile') {
    return { language: 'Ruby', method: 'extension' };
  }
  if (baseLower === 'jenkinsfile') return { language: 'Groovy', method: 'extension' };
  if (baseLower === 'vagrantfile') return { language: 'Ruby', method: 'extension' };
  if (baseLower === 'justfile') return { language: 'Justfile', method: 'extension' };
  if (baseLower === 'build' || baseLower === 'workspace' || baseLower === 'build.bazel' || baseLower === 'workspace.bazel') {
    return { language: 'Starlark/Bazel', method: 'extension' };
  }
  if (baseLower === 'meson.build') return { language: 'Meson', method: 'extension' };
  if (baseLower === '.env' || baseLower.startsWith('.env.')) return { language: 'Dotenv', method: 'extension' };

  const dot = base.lastIndexOf('.');
  if (dot > 0 && dot < base.length - 1) {
    const ext = base.slice(dot + 1).toLowerCase();
    if (EXT_TO_LANG[ext]) {
      return { language: EXT_TO_LANG[ext], method: 'extension' };
    }
  }

  // Shebang check
  const firstLine = text.split(/\r?\n/, 1)[0] ?? '';
  if (firstLine.startsWith('#!')) {
    if (/python/i.test(firstLine)) return { language: 'Python', method: 'shebang' };
    if (/node|deno|bun/i.test(firstLine)) return { language: 'JavaScript', method: 'shebang' };
    if (/tsx|ts-node/i.test(firstLine)) return { language: 'TypeScript', method: 'shebang' };
    if (/\bfish\b/i.test(firstLine)) return { language: 'Fish', method: 'shebang' };
    if (/\b(ba|z|k|da|c|tc)?sh\b/i.test(firstLine)) return { language: 'Shell', method: 'shebang' };
    if (/ruby/i.test(firstLine)) return { language: 'Ruby', method: 'shebang' };
    if (/php/i.test(firstLine)) return { language: 'PHP', method: 'shebang' };
    if (/perl/i.test(firstLine)) return { language: 'Perl', method: 'shebang' };
    if (/lua/i.test(firstLine)) return { language: 'Lua', method: 'shebang' };
    if (/rscript/i.test(firstLine)) return { language: 'R', method: 'shebang' };
    if (/julia/i.test(firstLine)) return { language: 'Julia', method: 'shebang' };
    if (/elixir/i.test(firstLine)) return { language: 'Elixir', method: 'shebang' };
    if (/escript/i.test(firstLine)) return { language: 'Erlang', method: 'shebang' };
    if (/swift/i.test(firstLine)) return { language: 'Swift', method: 'shebang' };
    if (/awk/i.test(firstLine)) return { language: 'AWK', method: 'shebang' };
    if (/pwsh|powershell/i.test(firstLine)) return { language: 'PowerShell', method: 'shebang' };
  }

  // Content heuristics (ordered carefully to avoid JS/Java/C++/Python confusion)
  const sample = text.slice(0, 6000);
  if (/^\s*<\?php/i.test(sample)) return { language: 'PHP', method: 'content' };
  if (/^\s*<!doctype\s+html|<html[\s>]/i.test(sample)) return { language: 'HTML', method: 'content' };
  if (/^\s*<\?xml/i.test(sample)) return { language: 'XML', method: 'content' };
  if (/^\s*[{[]/.test(sample)) {
    try {
      JSON.parse(text);
      return { language: 'JSON', method: 'content' };
    } catch {
      // not valid JSON
    }
  }
  if (/\b(package\s+[\w.]+;|public\s+class\s+\w+|System\.out\.println)\b/.test(sample)) {
    return { language: 'Java', method: 'content' };
  }
  if (/\b(using\s+System;|namespace\s+\w+|Console\.WriteLine)\b/.test(sample)) {
    return { language: 'C#', method: 'content' };
  }
  if (/\b#include\s*<(iostream|vector|string|memory|algorithm)>/i.test(sample) || /\bstd::/.test(sample)) {
    return { language: 'C++', method: 'content' };
  }
  if (/\b#include\s*<(stdio|stdlib|string|unistd|stdint)\.h>/i.test(sample) || /\bint\s+main\s*\(/.test(sample)) {
    return { language: 'C', method: 'content' };
  }
  if (/\bfn\s+\w+\s*\(.*\)\s*(->\s*\w+)?\s*\{|\blet\s+mut\s+|\bimpl\s+\w+/.test(sample)) {
    return { language: 'Rust', method: 'content' };
  }
  if (/\bpackage\s+main\b|\bfunc\s+\w+\s*\([^)]*\)|\bfmt\.Print/.test(sample)) {
    return { language: 'Go', method: 'content' };
  }
  if (/\bdef\s+\w+\s*\([^)]*\)\s*:|\bif\s+__name__\s*==\s*['"]__main__['"]|^\s*(from\s+\S+\s+import|import\s+\w+)/m.test(sample)) {
    return { language: 'Python', method: 'content' };
  }
  if (/\b(interface\s+\w+\s*\{|:\s*(string|number|boolean|unknown)\b|\btype\s+\w+\s*=)/.test(sample)) {
    return { language: 'TypeScript', method: 'content' };
  }
  if (/\b(const|let|var)\s+\w+\s*=|\bfunction\s+\w+\s*\(|=>\s*\{|\bconsole\.log\(|\brequire\(['"]/.test(sample)) {
    return { language: 'JavaScript', method: 'content' };
  }
  if (/\bfun\s+\w+\s*\(|\bval\s+\w+\s*[:=]/.test(sample)) return { language: 'Kotlin', method: 'content' };
  if (/\bimport\s+Foundation\b|\bstruct\s+\w+\s*:\s*View/.test(sample)) return { language: 'Swift', method: 'content' };
  if (/\bpragma\s+solidity\b|\bcontract\s+\w+\s*\{/.test(sample)) return { language: 'Solidity', method: 'content' };
  if (/\bdefmodule\s+[A-Z][\w.]*\s+do\b/.test(sample)) return { language: 'Elixir', method: 'content' };
  if (/\bmodule\s+[A-Z][\w.]*\s+where\b/.test(sample)) return { language: 'Haskell', method: 'content' };
  if (/\blocal\s+\w+\s*=.*\bthen\b|\bfunction\s+[\w.]+\([^)]*\)\s+[\s\S]*\bend\b/.test(sample)) return { language: 'Lua', method: 'content' };
  if (/\b(SELECT\s+.+\s+FROM|CREATE\s+TABLE|INSERT\s+INTO)\b/i.test(sample)) return { language: 'SQL', method: 'content' };
  if (/\bdef\s+\w+.*\bend\b|\bputs\s+['"]/.test(sample)) return { language: 'Ruby', method: 'content' };
  if (/^\s*\$[\w-]+\s*=|Write-Host\b|Get-Process\b/im.test(sample)) return { language: 'PowerShell', method: 'content' };
  if (/^\s*(echo|export|source|chmod|curl|wget)\s+/m.test(sample)) return { language: 'Shell', method: 'content' };

  return { language: 'Plain Text', method: 'content' };
}

function detectLineEndings(text: string): CodeAnalysisReport['lineEndings'] {
  const crlf = (text.match(/\r\n/g) ?? []).length;
  const lf = (text.replace(/\r\n/g, '').match(/\n/g) ?? []).length;
  const cr = (text.replace(/\r\n/g, '').match(/\r/g) ?? []).length;
  const kinds = (crlf > 0 ? 1 : 0) + (lf > 0 ? 1 : 0) + (cr > 0 ? 1 : 0);
  if (kinds === 0) return 'Single-line';
  if (kinds > 1) return 'Mixed';
  if (crlf > 0) return 'CRLF';
  if (cr > 0) return 'CR';
  return 'LF';
}

function parseManifest(
  fileName: string,
  text: string
): { manifestType: CodeAnalysisReport['manifestType']; dependencies: ManifestDependency[] } {
  const lower = (fileName.split(/[/\\]/).pop() ?? fileName).toLowerCase();
  const deps: ManifestDependency[] = [];

  if (lower === 'package.json') {
    try {
      const obj = JSON.parse(text) as {
        dependencies?: Record<string, string>;
        devDependencies?: Record<string, string>;
        optionalDependencies?: Record<string, string>;
      };
      for (const [name, version] of Object.entries(obj.dependencies ?? {})) {
        deps.push({ name, version: String(version), scope: 'runtime', ecosystem: 'npm' });
      }
      for (const [name, version] of Object.entries(obj.devDependencies ?? {})) {
        deps.push({ name, version: String(version), scope: 'dev', ecosystem: 'npm' });
      }
      for (const [name, version] of Object.entries(obj.optionalDependencies ?? {})) {
        deps.push({ name, version: String(version), scope: 'optional', ecosystem: 'npm' });
      }
      return { manifestType: 'package.json', dependencies: deps };
    } catch {
      return { manifestType: 'package.json', dependencies: [] };
    }
  }

  if (lower === 'requirements.txt') {
    for (const rawLine of text.split(/\r?\n/)) {
      const line = rawLine.split('#')[0].trim();
      if (!line || line.startsWith('-')) continue;
      const m = /^([A-Za-z0-9_.-]+(?:\[[^\]]+\])?)\s*(?:([=<>!~]=?)\s*([^;\s]+))?/.exec(line);
      if (m) {
        deps.push({
          name: m[1],
          version: m[3] ? `${m[2] ?? ''}${m[3]}` : 'unspecified',
          scope: 'runtime',
          ecosystem: 'pypi',
        });
      }
    }
    return { manifestType: 'requirements.txt', dependencies: deps };
  }

  if (lower === 'pom.xml') {
    const depRegex = /<dependency>([\s\S]*?)<\/dependency>/gi;
    let m: RegExpExecArray | null;
    while ((m = depRegex.exec(text)) !== null) {
      const body = m[1];
      const g = /<groupId>([^<]+)<\/groupId>/i.exec(body)?.[1]?.trim() ?? '';
      const a = /<artifactId>([^<]+)<\/artifactId>/i.exec(body)?.[1]?.trim() ?? '';
      const v = /<version>([^<]+)<\/version>/i.exec(body)?.[1]?.trim() ?? 'managed';
      const s = /<scope>([^<]+)<\/scope>/i.exec(body)?.[1]?.trim();
      if (a) {
        deps.push({
          name: g ? `${g}:${a}` : a,
          version: v,
          scope: s === 'test' ? 'dev' : 'runtime',
          ecosystem: 'maven',
        });
      }
    }
    return { manifestType: 'pom.xml', dependencies: deps };
  }

  if (lower === 'build.gradle' || lower === 'build.gradle.kts') {
    const reg = /\b(implementation|api|testImplementation|compileOnly|runtimeOnly)\s*\(?\s*['"]([^'":]+):([^'":]+):?([^'"]*)['"]\s*\)?/g;
    let m: RegExpExecArray | null;
    while ((m = reg.exec(text)) !== null) {
      deps.push({
        name: `${m[2]}:${m[3]}`,
        version: m[4] || 'unspecified',
        scope: m[1].startsWith('test') ? 'dev' : 'runtime',
        ecosystem: 'gradle',
      });
    }
    return { manifestType: 'build.gradle', dependencies: deps };
  }

  if (lower === 'cargo.toml') {
    let section: 'none' | 'deps' | 'dev' = 'none';
    for (const rawLine of text.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (/^\[dependencies\]/i.test(line)) {
        section = 'deps';
        continue;
      }
      if (/^\[dev-dependencies\]/i.test(line)) {
        section = 'dev';
        continue;
      }
      if (/^\[/.test(line)) {
        section = 'none';
        continue;
      }
      if (section === 'none' || !line || line.startsWith('#')) continue;
      const eq = /^([A-Za-z0-9_-]+)\s*=\s*(.+)$/.exec(line);
      if (eq) {
        const verMatch = /"([^"]+)"/.exec(eq[2]);
        const inlineVer = /version\s*=\s*"([^"]+)"/.exec(eq[2]);
        deps.push({
          name: eq[1],
          version: inlineVer?.[1] ?? verMatch?.[1] ?? 'workspace',
          scope: section === 'dev' ? 'dev' : 'runtime',
          ecosystem: 'cargo',
        });
      }
    }
    return { manifestType: 'Cargo.toml', dependencies: deps };
  }

  if (lower === 'go.mod') {
    let inRequire = false;
    for (const rawLine of text.split(/\r?\n/)) {
      const line = rawLine.split('//')[0].trim();
      if (/^require\s*\($/.test(line)) {
        inRequire = true;
        continue;
      }
      if (inRequire && line === ')') {
        inRequire = false;
        continue;
      }
      const reqMatch = inRequire
        ? /^(\S+)\s+(v\S+)/.exec(line)
        : /^require\s+(\S+)\s+(v\S+)/.exec(line);
      if (reqMatch) {
        deps.push({ name: reqMatch[1], version: reqMatch[2], scope: 'runtime', ecosystem: 'go' });
      }
    }
    return { manifestType: 'go.mod', dependencies: deps };
  }

  return { manifestType: null, dependencies: [] };
}

function buildCycloneDxSbom(
  fileName: string,
  manifestType: string,
  dependencies: ManifestDependency[]
): Record<string, unknown> {
  return {
    bomFormat: 'CycloneDX',
    specVersion: '1.5',
    serialNumber: `urn:uuid:${crypto.randomUUID()}`,
    version: 1,
    metadata: {
      timestamp: new Date().toISOString(),
      tools: [{ vendor: 'MetaScope', name: 'Static Code & Manifest Analyzer', version: '2.0' }],
      component: {
        type: 'application',
        name: fileName,
        description: `Generated from ${manifestType} by MetaScope static analysis`,
      },
    },
    components: dependencies.map((d) => ({
      type: 'library',
      name: d.name,
      version: d.version,
      scope: d.scope === 'dev' ? 'excluded' : d.scope === 'optional' ? 'optional' : 'required',
      purl:
        d.ecosystem === 'npm'
          ? `pkg:npm/${encodeURIComponent(d.name)}@${encodeURIComponent(d.version.replace(/^[\^~]/, ''))}`
          : d.ecosystem === 'pypi'
            ? `pkg:pypi/${encodeURIComponent(d.name)}@${encodeURIComponent(d.version.replace(/^[=<>!~]+/, ''))}`
            : d.ecosystem === 'cargo'
              ? `pkg:cargo/${encodeURIComponent(d.name)}@${encodeURIComponent(d.version)}`
              : d.ecosystem === 'go'
                ? `pkg:golang/${d.name}@${d.version}`
                : undefined,
    })),
  };
}

const SECRET_PATTERNS: Array<{
  type: string;
  severity: CodeSecretFinding['severity'];
  regex: RegExp;
  note: string;
}> = [
  { type: 'Private Key Block', severity: 'critical', regex: /-----BEGIN\s+(?:RSA|EC|DSA|OPENSSH|PGP|PRIVATE)\s+PRIVATE\s+KEY-----/g, note: 'Embedded asymmetric private key material detected.' },
  { type: 'AWS Access Key ID', severity: 'critical', regex: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g, note: 'Matches AWS IAM access key identifier format.' },
  { type: 'OpenAI / API Secret Key', severity: 'critical', regex: /\bsk-[A-Za-z0-9_-]{16,}\b/g, note: 'Matches sk- prefixed API secret key format.' },
  { type: 'GitHub Token', severity: 'critical', regex: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b/g, note: 'Matches GitHub personal/app token format.' },
  { type: 'Stripe Secret Key', severity: 'critical', regex: /\b(?:sk_live|rk_live)_[A-Za-z0-9]{16,}\b/g, note: 'Matches Stripe live secret key format.' },
  { type: 'Slack Token', severity: 'high', regex: /\bxox[baprs]-[A-Za-z0-9-]{16,}\b/g, note: 'Matches Slack bot/user API token format.' },
  { type: 'Google API Key', severity: 'high', regex: /\bAIza[0-9A-Za-z_-]{30,}\b/g, note: 'Matches Google API key format.' },
  { type: 'Hardcoded Password/Secret Assignment', severity: 'high', regex: /\b(?:password|passwd|pwd|api_key|apikey|secret_key|client_secret|access_token|auth_token)\s*[:=]\s*['"]([^'"\r\n]{6,})['"]/gi, note: 'Literal secret-like value assigned directly in source code.' },
];

const SUSPICIOUS_CALL_PATTERNS: Array<{
  pattern: string;
  regex: RegExp;
  risk: CodeSuspiciousCall['risk'];
  reason: string;
}> = [
  { pattern: 'eval()', regex: /\beval\s*\(/, risk: 'high', reason: 'Dynamic code evaluation may execute untrusted input.' },
  { pattern: 'exec() / system()', regex: /\b(?:exec|system|popen|shell_exec|passthru)\s*\(/, risk: 'high', reason: 'Executes OS commands or dynamic code strings.' },
  { pattern: 'subprocess / child_process', regex: /\b(?:subprocess\.(?:Popen|run|call|check_output)|child_process|Runtime\.getRuntime\(\)\.exec|ProcessBuilder)\b/, risk: 'medium', reason: 'Spawns external OS subprocesses.' },
  { pattern: 'new Function()', regex: /\bnew\s+Function\s*\(/, risk: 'high', reason: 'Compiles strings into executable JavaScript functions.' },
  { pattern: 'Reverse-shell / raw socket pattern', regex: /(?:\/bin\/(?:ba)?sh\s+-i|nc\s+-e|pty\.spawn|socket\.connect\s*\()/, risk: 'high', reason: 'Pattern commonly associated with remote shells or raw network callbacks.' },
  { pattern: 'Unsafe deserialization', regex: /\b(?:pickle\.loads|yaml\.load\s*\(|ObjectInputStream|unserialize\s*\(|Marshal\.load)\b/, risk: 'high', reason: 'Deserializing untrusted payloads may allow arbitrary code execution.' },
  { pattern: 'Memory-unsafe C call', regex: /\b(?:strcpy|strcat|sprintf|gets)\s*\(/, risk: 'medium', reason: 'Classic unbounded C buffer function prone to overflow bugs.' },
];

/**
 * Performs strictly static analysis on source code bytes.
 * NEVER executes, evaluates, compiles, or runs the supplied input.
 */
export function analyzeSourceCode(
  buf: Buffer,
  fileName: string,
  options?: { languageHint?: string; isVirtualPaste?: boolean }
): CodeAnalysisReport {
  const { encoding, hasBom, text } = detectEncodingAndBom(buf);
  const { language, method } = detectLanguage(fileName, text, options?.languageHint);
  const lineEndings = detectLineEndings(text);
  const lines = text.split(/\r\n|\n|\r/);
  const totalLines = lines.length;

  let codeLines = 0;
  let commentLines = 0;
  let blankLines = 0;
  let todoCount = 0;
  let inBlockComment = false;
  let maxLineLen = 0;

  const functionsSet = new Set<string>();
  const classesSet = new Set<string>();
  const importsSet = new Set<string>();
  const copyrightHeaders: string[] = [];
  const authorsDetected = new Set<string>();
  const secretFindings: CodeSecretFinding[] = [];
  const suspiciousCalls: CodeSuspiciousCall[] = [];
  const largeBase64Blobs: CodeAnalysisReport['largeBase64Blobs'] = [];
  const highEntropyStrings: CodeAnalysisReport['highEntropyStrings'] = [];

  for (let i = 0; i < lines.length; i += 1) {
    const lineNum = i + 1;
    const raw = lines[i];
    if (raw.length > maxLineLen) maxLineLen = raw.length;
    const trimmed = raw.trim();

    if (/\b(?:TODO|FIXME|HACK|XXX)\b/i.test(trimmed)) {
      todoCount += 1;
    }

    if (!trimmed) {
      blankLines += 1;
      continue;
    }

    // Comment counting
    if (inBlockComment) {
      commentLines += 1;
      if (/\*\/|"""|'''/.test(trimmed)) inBlockComment = false;
    } else if (
      trimmed.startsWith('//') ||
      trimmed.startsWith('#') ||
      trimmed.startsWith('--') ||
      trimmed.startsWith('<!--')
    ) {
      commentLines += 1;
    } else if (trimmed.startsWith('/*') || trimmed.startsWith('"""') || trimmed.startsWith("'''")) {
      commentLines += 1;
      const singleClosed =
        (trimmed.startsWith('/*') && trimmed.includes('*/')) ||
        (trimmed.startsWith('"""') && trimmed.indexOf('"""', 3) !== -1) ||
        (trimmed.startsWith("'''") && trimmed.indexOf("'''", 3) !== -1);
      if (!singleClosed) inBlockComment = true;
    } else {
      codeLines += 1;
    }

    // Copyright / author headers (first 60 lines)
    if (lineNum <= 60) {
      if (/(?:copyright|\(c\)|©)/i.test(trimmed) && copyrightHeaders.length < 5) {
        copyrightHeaders.push(trimmed.replace(/^[/*#\s]+/, '').slice(0, 160));
      }
      const authorMatch = /@author\s+(.+)|author\s*[:=]\s*['"]?([^'",;\r\n]+)/i.exec(trimmed);
      if (authorMatch) {
        const a = (authorMatch[1] || authorMatch[2] || '').trim().slice(0, 80);
        if (a) authorsDetected.add(a);
      }
    }

    // Functions & classes (bounded sampling for huge files)
    if (functionsSet.size < 80) {
      const fnMatch =
        /\b(?:def|function|func|fn|fun)\s+([A-Za-z_]\w*)\s*\(/.exec(trimmed) ||
        /\b(?:const|let|var)\s+([A-Za-z_]\w*)\s*=\s*(?:async\s*)?(?:\([^)]*\)|[A-Za-z_]\w*)\s*=>/.exec(trimmed) ||
        /\b(?:public|private|protected|static|virtual|inline)?\s*(?:void|int|char|bool|boolean|double|float|String|auto|long)\s+([A-Za-z_]\w*)\s*\([^;]*\)\s*(?:\{|$)/.exec(trimmed);
      if (fnMatch && fnMatch[1] && !['if', 'for', 'while', 'switch', 'catch'].includes(fnMatch[1])) {
        functionsSet.add(fnMatch[1]);
      }
    }
    if (classesSet.size < 40) {
      const clsMatch = /\b(?:class|struct|interface|enum|trait)\s+([A-Za-z_]\w*)/.exec(trimmed);
      if (clsMatch?.[1]) classesSet.add(clsMatch[1]);
    }

    // Imports
    if (importsSet.size < 60) {
      const impMatch =
        /^\s*(?:import|from)\s+['"]?([A-Za-z0-9_./@-]+)/.exec(raw) ||
        /^\s*#include\s+[<"]([^>"]+)[>"]/.exec(raw) ||
        /\brequire\s*\(\s*['"]([^'"]+)['"]\s*\)/.exec(raw) ||
        /^\s*use\s+([A-Za-z0-9_:]+)/.exec(raw) ||
        /^\s*using\s+([A-Za-z0-9_.]+)/.exec(raw);
      if (impMatch?.[1]) importsSet.add(impMatch[1]);
    }

    // Secrets scan (MASKED — never expose raw secret values!)
    if (secretFindings.length < 40) {
      for (const pat of SECRET_PATTERNS) {
        pat.regex.lastIndex = 0;
        let m: RegExpExecArray | null;
        while ((m = pat.regex.exec(raw)) !== null) {
          const val = m[1] ?? m[0];
          // Skip obvious placeholders
          if (/^(your_|example|placeholder|changeme|dummy|test_empty|xxxx|\*+|none|null)/i.test(val.trim())) {
            continue;
          }
          secretFindings.push({
            id: `${pat.type.toLowerCase().replace(/\s+/g, '-')}-${lineNum}-${secretFindings.length}`,
            type: pat.type,
            severity: pat.severity,
            line: lineNum,
            maskedPreview: maskSecret(val),
            note: pat.note,
          });
          if (secretFindings.length >= 40) break;
        }
      }
    }

    // Suspicious calls
    if (suspiciousCalls.length < 40) {
      for (const call of SUSPICIOUS_CALL_PATTERNS) {
        if (call.regex.test(raw)) {
          suspiciousCalls.push({
            pattern: call.pattern,
            line: lineNum,
            snippet: trimmed.slice(0, 110),
            risk: call.risk,
            reason: call.reason,
          });
        }
      }
    }

    // Large Base64 blobs
    if (largeBase64Blobs.length < 10) {
      const b64 = /([A-Za-z0-9+/]{120,}={0,2})/.exec(raw);
      if (b64?.[1]) {
        largeBase64Blobs.push({
          line: lineNum,
          length: b64[1].length,
          preview: `${b64[1].slice(0, 20)}…${b64[1].slice(-8)}`,
        });
      }
    }

    // High-entropy quoted literals (masked)
    if (highEntropyStrings.length < 15) {
      const litRegex = /['"]([A-Za-z0-9+/=_-]{24,})['"]/g;
      let lm: RegExpExecArray | null;
      while ((lm = litRegex.exec(raw)) !== null) {
        const s = lm[1];
        const ent = shannonEntropy(s);
        if (ent >= 4.4 && !/^https?:\/\//.test(s)) {
          highEntropyStrings.push({
            line: lineNum,
            entropy: ent,
            maskedPreview: maskSecret(s),
          });
          if (highEntropyStrings.length >= 15) break;
        }
      }
    }
  }

  // URLs, IPs, emails, domains
  const scanSlice = text.slice(0, 200_000);
  const emailsDetected = Array.from(
    new Set(scanSlice.match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g) ?? [])
  ).slice(0, 30);
  const urlsDetected = Array.from(
    new Set(scanSlice.match(/https?:\/\/[^\s'"<>)\]]{4,120}/g) ?? [])
  ).slice(0, 30);
  const ipsDetected = Array.from(
    new Set(scanSlice.match(/\b(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)\b/g) ?? [])
  ).slice(0, 20);
  const domainsDetected = Array.from(
    new Set(
      urlsDetected
        .map((u) => {
          try {
            return new URL(u).hostname;
          } catch {
            return '';
          }
        })
        .filter(Boolean)
    )
  ).slice(0, 20);

  // License hint
  const headText = text.slice(0, 4000);
  let licenseHint: string | null = null;
  if (/MIT License|Permission is hereby granted, free of charge/i.test(headText)) licenseHint = 'MIT';
  else if (/Apache License[\s\S]{0,40}Version 2\.0/i.test(headText)) licenseHint = 'Apache-2.0';
  else if (/GNU GENERAL PUBLIC LICENSE[\s\S]{0,40}Version 3/i.test(headText)) licenseHint = 'GPL-3.0';
  else if (/BSD [23]-Clause|Redistribution and use in source and binary forms/i.test(headText)) licenseHint = 'BSD';
  else if (/MPL-2\.0|Mozilla Public License/i.test(headText)) licenseHint = 'MPL-2.0';
  else if (/SPDX-License-Identifier:\s*([^\s*#/]+)/i.test(headText)) {
    licenseHint = /SPDX-License-Identifier:\s*([^\s*#/]+)/i.exec(headText)?.[1] ?? null;
  }

  // Minification / obfuscation score
  let obfuscationScore = 0;
  const obfuscationReasons: string[] = [];
  const avgLineLen = totalLines > 0 ? text.length / totalLines : 0;
  if (maxLineLen > 500 && totalLines <= 10) {
    obfuscationScore += 45;
    obfuscationReasons.push(`Single/few ultra-long lines (max ${maxLineLen} chars) — characteristic of minified code.`);
  } else if (avgLineLen > 200) {
    obfuscationScore += 30;
    obfuscationReasons.push(`High average line length (${Math.round(avgLineLen)} chars/line).`);
  }
  if (largeBase64Blobs.length > 0) {
    obfuscationScore += 20;
    obfuscationReasons.push(`${largeBase64Blobs.length} large Base64-like payload(s) found.`);
  }
  if (suspiciousCalls.some((c) => c.pattern.includes('eval') || c.pattern.includes('Function'))) {
    obfuscationScore += 20;
    obfuscationReasons.push('Dynamic evaluation calls present alongside compact or encoded content.');
  }
  if (/\\x[0-9a-fA-F]{2}(?:\\x[0-9a-fA-F]{2}){5,}/.test(scanSlice)) {
    obfuscationScore += 30;
    obfuscationReasons.push('Dense hex-escaped string sequences detected (common in obfuscators).');
  }
  obfuscationScore = Math.min(100, obfuscationScore);

  const { manifestType, dependencies } = parseManifest(fileName, text);
  const cycloneDxSbom =
    manifestType && dependencies.length > 0
      ? buildCycloneDxSbom(fileName, manifestType, dependencies)
      : null;

  return {
    language,
    detectionMethod: method,
    encoding,
    hasBom,
    lineEndings,
    totalLines,
    codeLines,
    commentLines,
    blankLines,
    functionsCount: functionsSet.size,
    classesCount: classesSet.size,
    functionsSample: Array.from(functionsSet).slice(0, 25),
    classesSample: Array.from(classesSet).slice(0, 20),
    imports: Array.from(importsSet).slice(0, 40),
    todoCount,
    minifiedOrObfuscated: obfuscationScore >= 40,
    obfuscationScore,
    obfuscationReasons,
    licenseHint,
    copyrightHeaders,
    authorsDetected: Array.from(authorsDetected).slice(0, 15),
    emailsDetected,
    urlsDetected,
    ipsDetected,
    domainsDetected,
    secretFindings,
    suspiciousCalls,
    largeBase64Blobs,
    highEntropyStrings,
    manifestType,
    dependencies,
    cycloneDxSbom,
    isVirtualPaste: Boolean(options?.isVirtualPaste),
    staticOnlyNotice:
      'Static analysis only. Uploaded and pasted code is never executed, compiled, or evaluated.',
  };
}
