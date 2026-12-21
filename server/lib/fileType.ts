import AdmZip from 'adm-zip';
import fs from 'node:fs/promises';
import type { MediaCategory } from '../../src/types/metadata';

export interface DetectedFileType {
  mimeType: string;
  extension: string;
  category: MediaCategory;
  signatureLabel: string;
  docSubtype?: 'pdf' | 'docx' | 'xlsx' | 'pptx' | 'odt' | 'ods' | 'odp';
}

const HEIC_BRANDS = new Set(['heic', 'heix', 'hevc', 'hevx', 'heim', 'heis', 'hevm', 'hevs', 'mif1', 'msf1']);
const AVIF_BRANDS = new Set(['avif', 'avis']);
const MOV_BRANDS = new Set(['qt  ']);
const M4A_BRANDS = new Set(['M4A ', 'M4B ', 'M4P ']);
const THREEGP_BRANDS = new Set(['3gp4', '3gp5', '3gp6', '3gp7', '3ge6', '3ge7', '3g2a', '3g2b']);
const MP4_BRANDS = new Set([
  'isom', 'iso2', 'iso3', 'iso4', 'iso5', 'iso6',
  'mp41', 'mp42', 'avc1', 'M4V ', 'M4VH', 'M4VP',
  'dash', 'f4v ', 'av01', 'mp71',
]);

function readAscii(buf: Buffer, start: number, end: number): string {
  if (end > buf.length || start < 0) return '';
  return buf.subarray(start, end).toString('ascii');
}

function readEbmlDocType(buf: Buffer): string | null {
  if (buf.length < 16 || buf[0] !== 0x1a || buf[1] !== 0x45 || buf[2] !== 0xdf || buf[3] !== 0xa3) {
    return null;
  }
  const limit = Math.min(buf.length - 4, 512);
  for (let i = 4; i < limit; i += 1) {
    if (buf[i] === 0x42 && buf[i + 1] === 0x82) {
      const sizeByte = buf[i + 2];
      if ((sizeByte & 0x80) === 0x80) {
        const len = sizeByte & 0x7f;
        if (len > 0 && len <= 32 && i + 3 + len <= buf.length) {
          return buf
            .subarray(i + 3, i + 3 + len)
            .toString('ascii')
            .replace(/\0/g, '')
            .trim()
            .toLowerCase();
        }
      }
    }
  }
  return '';
}

function detectIsoBmffBrands(buf: Buffer): string[] {
  if (buf.length < 12) return [];
  const boxType = readAscii(buf, 4, 8);
  if (boxType !== 'ftyp') return [];
  const boxSize = buf.readUInt32BE(0);
  const effectiveEnd = Math.min(boxSize > 12 ? boxSize : buf.length, buf.length, 128);
  const brands: string[] = [];
  if (effectiveEnd >= 12) brands.push(readAscii(buf, 8, 12));
  for (let offset = 16; offset + 4 <= effectiveEnd; offset += 4) {
    brands.push(readAscii(buf, offset, offset + 4));
  }
  return brands;
}

function detectTiffRawVariant(buf: Buffer): DetectedFileType {
  // Canon CR2: TIFF header followed by "CR\x02\x00" at offset 8
  if (buf.length >= 12 && buf[8] === 0x43 && buf[9] === 0x52 && buf[10] === 0x02) {
    return {
      mimeType: 'image/x-canon-cr2',
      extension: 'cr2',
      category: 'image',
      signatureLabel: 'Canon CR2 RAW (TIFF/CR2)',
    };
  }
  // Quick scan for DNG / NEF / ARW signature strings inside header tags
  const headerSlice = buf.subarray(0, Math.min(buf.length, 4096)).toString('ascii');
  if (headerSlice.includes('NIKON')) {
    return {
      mimeType: 'image/x-nikon-nef',
      extension: 'nef',
      category: 'image',
      signatureLabel: 'Nikon NEF RAW (TIFF)',
    };
  }
  if (headerSlice.includes('SONY') && buf.length > 2048) {
    return {
      mimeType: 'image/x-sony-arw',
      extension: 'arw',
      category: 'image',
      signatureLabel: 'Sony ARW RAW (TIFF)',
    };
  }
  // Standard TIFF (also covers DNG until ExifTool refines DNGVersion)
  return {
    mimeType: 'image/tiff',
    extension: 'tiff',
    category: 'image',
    signatureLabel: buf[0] === 0x49 ? 'TIFF (Little-Endian II*)' : 'TIFF (Big-Endian MM*)',
  };
}

const CODE_EXTENSIONS = new Set([
  // Systems & compiled
  'c', 'h', 'cc', 'cpp', 'cxx', 'c++', 'hh', 'hpp', 'hxx', 'h++', 'ino', 'pde',
  'cs', 'fs', 'fsi', 'fsx', 'vb', 'vbs', 'go', 'rs', 'zig', 'nim', 'cr', 'd',
  'v', 'sv', 'svh', 'vhdl', 'vhd', 'asm', 's', 'nasm', 'f', 'f90', 'f95', 'for',
  'cob', 'cbl', 'ada', 'adb', 'ads', 'pas', 'pp', 'wat', 'wasm',
  // JVM / .NET / Mobile
  'java', 'kt', 'kts', 'scala', 'sc', 'groovy', 'gvy', 'clj', 'cljs', 'cljc', 'edn',
  'swift', 'm', 'mm', 'dart', 'gradle',
  // Web / Scripting
  'js', 'mjs', 'cjs', 'jsx', 'ts', 'mts', 'cts', 'tsx',
  'html', 'htm', 'xhtml', 'css', 'scss', 'sass', 'less', 'styl',
  'vue', 'svelte', 'astro', 'ejs', 'hbs', 'pug', 'jade', 'twig', 'liquid', 'jinja', 'jinja2', 'j2',
  'php', 'phtml', 'rb', 'erb', 'rake', 'py', 'pyw', 'pyi', 'ipynb', 'pl', 'pm', 't',
  'lua', 'r', 'rmd', 'jl', 'ex', 'exs', 'erl', 'hrl', 'hs', 'lhs', 'ml', 'mli',
  'lisp', 'lsp', 'cl', 'scm', 'ss', 'rkt', 'el', 'pro', 'p', 'tcl', 'coffee', 'elm', 'purs', 're', 'rei',
  // Shell & automation
  'sh', 'bash', 'zsh', 'fish', 'ksh', 'csh', 'tcsh', 'dash', 'bat', 'cmd', 'ps1', 'psm1', 'psd1', 'awk', 'sed',
  // Data / Query / Schema / Smart Contracts
  'sql', 'psql', 'plsql', 'graphql', 'gql', 'proto', 'prisma', 'avro', 'thrift',
  'sol', 'vy', 'move', 'cairo', 'wat',
  // Shaders
  'glsl', 'vert', 'frag', 'geom', 'comp', 'hlsl', 'wgsl', 'metal', 'cu', 'cuh',
  // Config / IaC / Build / Docs
  'json', 'jsonc', 'json5', 'yaml', 'yml', 'toml', 'ini', 'cfg', 'conf', 'properties', 'env',
  'xml', 'xsd', 'xsl', 'xslt', 'svg', 'plist', 'csv', 'tsv', 'tf', 'tfvars', 'hcl', 'nix',
  'cmake', 'mk', 'bzl', 'dockerfile', 'containerfile', 'md', 'mdx', 'rst', 'adoc',
  'tex', 'bib', 'typ', 'mod', 'sum', 'work', 'lock', 'diff', 'patch', 'reg', 'desktop',
]);

const SPECIAL_CODE_FILENAMES = new Set([
  'dockerfile', 'containerfile', 'makefile', 'gnumakefile', 'cmakelists.txt',
  'gemfile', 'rakefile', 'podfile', 'fastfile', 'brewfile', 'justfile', 'taskfile.yml',
  'jenkinsfile', 'vagrantfile', 'procfile', 'tiltfile', 'skaffold.yaml',
  'build', 'workspace', 'build.bazel', 'workspace.bazel', 'meson.build',
  'package.json', 'requirements.txt', 'pom.xml', 'build.gradle', 'build.gradle.kts',
  'cargo.toml', 'cargo.lock', 'go.mod', 'go.sum', 'go.work',
  'pyproject.toml', 'setup.py', 'setup.cfg', 'pipfile', 'pipfile.lock',
  'composer.json', 'mix.exs', 'rebar.config', 'pubspec.yaml', 'stack.yaml',
  'flake.nix', 'default.nix', 'shell.nix', 'tsconfig.json', 'vite.config.ts',
  '.env', '.gitignore', '.gitattributes', '.dockerignore', '.editorconfig',
  '.eslintrc', '.prettierrc', '.npmrc', '.babelrc',
]);

function isDotEnvFile(baseLower: string): boolean {
  return baseLower === '.env' || baseLower.startsWith('.env.');
}

function detectShebangExtension(asciiStart: string): string | null {
  if (!asciiStart.startsWith('#!')) return null;
  const firstLine = asciiStart.split(/\r?\n/, 1)[0].toLowerCase();
  if (/python/.test(firstLine)) return 'py';
  if (/\bnode\b|\bdeno\b|\bbun\b/.test(firstLine)) return 'js';
  if (/perl/.test(firstLine)) return 'pl';
  if (/ruby/.test(firstLine)) return 'rb';
  if (/php/.test(firstLine)) return 'php';
  if (/zsh/.test(firstLine)) return 'zsh';
  if (/bash/.test(firstLine)) return 'sh';
  if (/\bfish\b/.test(firstLine)) return 'fish';
  if (/\b(da|a|k|tc|c)?sh\b/.test(firstLine)) return 'sh';
  if (/awk/.test(firstLine)) return 'awk';
  return 'sh';
}

function detectTextOrGeneric(buf: Buffer, originalName?: string): DetectedFileType {
  const sample = buf.subarray(0, Math.min(buf.length, 4096));
  const ext = originalName ? normalizeExtension(originalName) : '';
  const baseLower = (originalName?.split(/[/\\]/).pop() ?? '').toLowerCase();

  // Executables & bytecode (binary)
  if (sample.length >= 2 && sample[0] === 0x4d && sample[1] === 0x5a) {
    return { mimeType: 'application/x-msdownload', extension: 'exe', category: 'binary', signatureLabel: 'PE/MZ Executable' };
  }
  if (sample.length >= 4 && sample[0] === 0x7f && sample[1] === 0x45 && sample[2] === 0x4c && sample[3] === 0x46) {
    return { mimeType: 'application/x-elf', extension: 'elf', category: 'binary', signatureLabel: 'ELF Binary' };
  }
  if (sample.length >= 4) {
    const m = sample.readUInt32BE(0);
    if (m === 0xfeedface || m === 0xfeedfacf || m === 0xcefaedfe || m === 0xcffaedfe) {
      return { mimeType: 'application/x-mach-binary', extension: 'macho', category: 'binary', signatureLabel: 'Mach-O Binary' };
    }
    if (m === 0xcafebabe) {
      const major = sample.length >= 8 ? sample.readUInt16BE(6) : 0;
      return major >= 45 && major <= 80
        ? { mimeType: 'application/java-vm', extension: 'class', category: 'binary', signatureLabel: `Java Class (v${major})` }
        : { mimeType: 'application/x-mach-binary', extension: 'macho', category: 'binary', signatureLabel: 'Universal Mach-O' };
    }
  }
  if (ext === 'pyc') {
    return { mimeType: 'application/x-python-code', extension: 'pyc', category: 'binary', signatureLabel: 'Python Bytecode (.pyc)' };
  }

  // Archives
  if (sample.length >= 4 && sample[0] === 0x50 && sample[1] === 0x4b && (sample[2] === 0x03 || sample[2] === 0x05)) {
    const subExt = ext === 'jar' || ext === 'apk' || ext === 'whl' || ext === 'war' ? ext : 'zip';
    return {
      mimeType: subExt === 'jar' ? 'application/java-archive' : subExt === 'apk' ? 'application/vnd.android.package-archive' : 'application/zip',
      extension: subExt,
      category: 'archive',
      signatureLabel: `${subExt.toUpperCase()} Archive (PK)`,
    };
  }
  if (sample.length >= 2 && sample[0] === 0x1f && sample[1] === 0x8b) {
    return { mimeType: 'application/gzip', extension: 'gz', category: 'archive', signatureLabel: 'GZIP / TAR.GZ Archive' };
  }
  if (sample.length >= 6 && sample[0] === 0x37 && sample[1] === 0x7a && sample[2] === 0xbc && sample[3] === 0xaf && sample[4] === 0x27 && sample[5] === 0x1c) {
    return { mimeType: 'application/x-7z-compressed', extension: '7z', category: 'archive', signatureLabel: '7-Zip Archive (7z)' };
  }
  if (sample.length >= 6 && sample[0] === 0x52 && sample[1] === 0x61 && sample[2] === 0x72 && sample[3] === 0x21) {
    return { mimeType: 'application/vnd.rar', extension: 'rar', category: 'archive', signatureLabel: 'RAR Archive' };
  }
  if (sample.length >= 263 && sample.subarray(257, 262).toString('ascii') === 'ustar') {
    return { mimeType: 'application/x-tar', extension: 'tar', category: 'archive', signatureLabel: 'POSIX TAR Archive (ustar)' };
  }

  // SQLite / Font / Cert
  if (sample.length >= 16 && sample.subarray(0, 16).toString('ascii') === 'SQLite format 3\0') {
    return { mimeType: 'application/x-sqlite3', extension: 'sqlite', category: 'generic', signatureLabel: 'SQLite 3 Database' };
  }

  // Text / Source code / Manifests
  let printable = 0;
  const checkLen = Math.min(sample.length, 512);
  for (let i = 0; i < checkLen; i += 1) {
    const b = sample[i];
    if ((b >= 32 && b <= 126) || b === 9 || b === 10 || b === 13 || b >= 0x80) printable += 1;
  }
  const isText = checkLen > 0 && printable / checkLen > 0.85;
  const asciiStart = sample.toString('utf8').trimStart();

  const isManifest =
    baseLower === 'package.json' ||
    baseLower === 'requirements.txt' ||
    baseLower === 'pom.xml' ||
    baseLower === 'build.gradle' ||
    baseLower === 'build.gradle.kts' ||
    baseLower === 'cargo.toml' ||
    baseLower === 'go.mod';

  if (isManifest) {
    return { mimeType: 'text/plain', extension: ext || 'txt', category: 'code', signatureLabel: `Project Manifest (${baseLower})` };
  }

  if (isText && isDotEnvFile(baseLower)) {
    return {
      mimeType: 'text/plain',
      extension: 'env',
      category: 'code',
      signatureLabel: `Environment File (${baseLower})`,
    };
  }

  if (isText && (asciiStart.startsWith('#!') || asciiStart.startsWith('<?php'))) {
    const scriptExt = asciiStart.startsWith('#!') ? (detectShebangExtension(asciiStart) ?? 'sh') : 'php';
    return {
      mimeType: scriptExt === 'php' ? 'application/x-httpd-php' : 'text/x-shellscript',
      extension: scriptExt,
      category: 'code',
      signatureLabel: scriptExt === 'php' ? 'PHP Script (<?php)' : `Executable Script (#! ${scriptExt.toUpperCase()})`,
    };
  }

  if (asciiStart.startsWith('<?xml') || asciiStart.startsWith('<svg') || (ext === 'svg' && isText)) {
    const isSvg = asciiStart.startsWith('<svg') || ext === 'svg' || /<svg[\s>]/i.test(asciiStart.slice(0, 512));
    return {
      mimeType: isSvg ? 'image/svg+xml' : 'application/xml',
      extension: isSvg ? 'svg' : 'xml',
      category: 'code',
      signatureLabel: isSvg ? 'SVG Vector Markup (XML — never rendered)' : 'XML Document',
    };
  }

  if (isText && (CODE_EXTENSIONS.has(ext) || SPECIAL_CODE_FILENAMES.has(baseLower))) {
    const label = ext
      ? ext.toUpperCase()
      : SPECIAL_CODE_FILENAMES.has(baseLower)
        ? baseLower
        : 'TEXT';
    return {
      mimeType: 'text/plain',
      extension: ext || (SPECIAL_CODE_FILENAMES.has(baseLower) ? baseLower.replace(/^\./, '') : 'txt'),
      category: 'code',
      signatureLabel: `Source Code (${label})`,
    };
  }

  if (asciiStart.startsWith('{') || asciiStart.startsWith('[')) {
    return { mimeType: 'application/json', extension: 'json', category: 'code', signatureLabel: 'Text / JSON' };
  }

  return {
    mimeType: isText ? 'text/plain' : 'application/octet-stream',
    extension: isText ? ext || 'txt' : ext || 'bin',
    category: 'generic',
    signatureLabel: isText ? 'Plain Text (UTF-8/ASCII)' : 'Binary Data',
  };
}

/**
 * Pure magic-byte content detector. Never trusts filename extensions or client MIME headers.
 */
export function detectFileTypeFromBuffer(buf: Buffer): DetectedFileType | null {
  if (!buf || buf.length < 3) return null;

  // JPEG: FF D8 FF (allow 3-byte magic-only files to reach structural validity gate)
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return {
      mimeType: 'image/jpeg',
      extension: 'jpg',
      category: 'image',
      signatureLabel: 'JPEG (SOI FF D8 FF)',
    };
  }

  if (buf.length < 4) return null;

  // PDF: %PDF-
  if (readAscii(buf, 0, 5) === '%PDF-') {
    const version = readAscii(buf, 5, 8).replace(/[^0-9.]/g, '');
    return {
      mimeType: 'application/pdf',
      extension: 'pdf',
      category: 'document',
      docSubtype: 'pdf',
      signatureLabel: `PDF ${version || 'Document'} (%PDF-)`,
    };
  }

  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    buf.length >= 8 &&
    buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47 &&
    buf[4] === 0x0d && buf[5] === 0x0a && buf[6] === 0x1a && buf[7] === 0x0a
  ) {
    return {
      mimeType: 'image/png',
      extension: 'png',
      category: 'image',
      signatureLabel: 'PNG (89 50 4E 47)',
    };
  }

  // GIF: GIF87a / GIF89a
  if (buf.length >= 6) {
    const header = readAscii(buf, 0, 6);
    if (header === 'GIF87a' || header === 'GIF89a') {
      return {
        mimeType: 'image/gif',
        extension: 'gif',
        category: 'image',
        signatureLabel: header,
      };
    }
  }

  // BMP: BM
  if (buf[0] === 0x42 && buf[1] === 0x4d && buf.length >= 14) {
    return {
      mimeType: 'image/bmp',
      extension: 'bmp',
      category: 'image',
      signatureLabel: 'BMP (BM Header)',
    };
  }

  // TIFF & RAW (CR2 / NEF / ARW / DNG)
  if (
    (buf[0] === 0x49 && buf[1] === 0x49 && buf[2] === 0x2a && buf[3] === 0x00) ||
    (buf[0] === 0x4d && buf[1] === 0x4d && buf[2] === 0x00 && buf[3] === 0x2a)
  ) {
    return detectTiffRawVariant(buf);
  }

  // RIFF containers: WEBP, AVI, WAV
  if (buf.length >= 12 && readAscii(buf, 0, 4) === 'RIFF') {
    const formType = readAscii(buf, 8, 12);
    if (formType === 'WEBP') {
      return {
        mimeType: 'image/webp',
        extension: 'webp',
        category: 'image',
        signatureLabel: 'RIFF/WEBP',
      };
    }
    if (formType === 'AVI ') {
      return {
        mimeType: 'video/x-msvideo',
        extension: 'avi',
        category: 'video',
        signatureLabel: 'RIFF/AVI',
      };
    }
    if (formType === 'WAVE') {
      return {
        mimeType: 'audio/wav',
        extension: 'wav',
        category: 'audio',
        signatureLabel: 'RIFF/WAVE',
      };
    }
  }

  // FLAC: fLaC
  if (readAscii(buf, 0, 4) === 'fLaC') {
    return {
      mimeType: 'audio/flac',
      extension: 'flac',
      category: 'audio',
      signatureLabel: 'FLAC (fLaC)',
    };
  }

  // OGG: OggS
  if (readAscii(buf, 0, 4) === 'OggS') {
    return {
      mimeType: 'audio/ogg',
      extension: 'ogg',
      category: 'audio',
      signatureLabel: 'Ogg Container (OggS)',
    };
  }

  // MP3: ID3v2 tag or MPEG-1 Layer III frame sync (FF FB / FF F3 / FF F2 / FF FA)
  if (
    readAscii(buf, 0, 3) === 'ID3' ||
    (buf[0] === 0xff && (buf[1] === 0xfb || buf[1] === 0xf3 || buf[1] === 0xf2 || buf[1] === 0xfa))
  ) {
    return {
      mimeType: 'audio/mpeg',
      extension: 'mp3',
      category: 'audio',
      signatureLabel: readAscii(buf, 0, 3) === 'ID3' ? 'MP3 (ID3v2 Header)' : 'MP3 (MPEG Audio Frame)',
    };
  }

  // EBML containers: WebM or Matroska (MKV)
  const docType = readEbmlDocType(buf);
  if (docType !== null) {
    if (docType === 'webm') {
      return {
        mimeType: 'video/webm',
        extension: 'webm',
        category: 'video',
        signatureLabel: 'EBML/WebM',
      };
    }
    if (docType === 'matroska' || docType === '') {
      return {
        mimeType: 'video/x-matroska',
        extension: 'mkv',
        category: 'video',
        signatureLabel: 'EBML/Matroska',
      };
    }
  }

  // ISO BMFF containers: AVIF, HEIC/HEIF, M4A, 3GP, MOV, MP4
  const brands = detectIsoBmffBrands(buf);
  if (brands.length > 0) {
    const major = brands[0];
    if (AVIF_BRANDS.has(major) || brands.some((b) => AVIF_BRANDS.has(b))) {
      return {
        mimeType: 'image/avif',
        extension: 'avif',
        category: 'image',
        signatureLabel: `ISO BMFF ftyp (${major.trim()})`,
      };
    }
    if (M4A_BRANDS.has(major)) {
      return {
        mimeType: 'audio/mp4',
        extension: 'm4a',
        category: 'audio',
        signatureLabel: `ISO BMFF Audio (${major.trim()})`,
      };
    }
    if (THREEGP_BRANDS.has(major) || brands.some((b) => THREEGP_BRANDS.has(b))) {
      return {
        mimeType: 'video/3gpp',
        extension: '3gp',
        category: 'video',
        signatureLabel: `3GPP ftyp (${major.trim()})`,
      };
    }
    if (HEIC_BRANDS.has(major) && !brands.some((b) => MP4_BRANDS.has(b) && b !== 'isom')) {
      return {
        mimeType: 'image/heic',
        extension: 'heic',
        category: 'image',
        signatureLabel: `ISO BMFF ftyp (${major.trim()})`,
      };
    }
    if (brands.some((b) => b === 'heic' || b === 'heix' || b === 'hevc' || b === 'hevx' || b === 'heim')) {
      return {
        mimeType: 'image/heic',
        extension: 'heic',
        category: 'image',
        signatureLabel: `ISO BMFF ftyp (${major.trim()})`,
      };
    }
    if (MOV_BRANDS.has(major)) {
      return {
        mimeType: 'video/quicktime',
        extension: 'mov',
        category: 'video',
        signatureLabel: `QuickTime ftyp (${major.trim()})`,
      };
    }
    if (MP4_BRANDS.has(major) || brands.some((b) => MP4_BRANDS.has(b))) {
      return {
        mimeType: 'video/mp4',
        extension: 'mp4',
        category: 'video',
        signatureLabel: `ISO BMFF ftyp (${major.trim()})`,
      };
    }
    if (major === 'mif1' || major === 'msf1') {
      return {
        mimeType: 'image/heic',
        extension: 'heic',
        category: 'image',
        signatureLabel: `ISO BMFF ftyp (${major.trim()})`,
      };
    }
  }

  // Legacy QuickTime MOV without ftyp box
  if (buf.length >= 8) {
    const atomType = readAscii(buf, 4, 8);
    if (atomType === 'moov' || atomType === 'wide' || atomType === 'mdat') {
      const atomSize = buf.readUInt32BE(0);
      if (atomSize >= 8 && atomSize <= 2_000_000_000) {
        return {
          mimeType: 'video/quicktime',
          extension: 'mov',
          category: 'video',
          signatureLabel: `QuickTime atom (${atomType})`,
        };
      }
    }
  }

  return null;
}

/**
 * Inspects ZIP container central directory safely to classify DOCX/XLSX/PPTX and ODT/ODS/ODP.
 */
function inspectZipDocumentType(filePath: string): DetectedFileType | null {
  try {
    const zip = new AdmZip(filePath);
    const entries = zip.getEntries();
    if (entries.length === 0 || entries.length > 5000) return null;

    const names = new Set(entries.map((e) => e.entryName));

    // OpenDocument formats store an uncompressed `mimetype` entry
    const mimetypeEntry = zip.getEntry('mimetype');
    if (mimetypeEntry && mimetypeEntry.header.size < 200) {
      const text = mimetypeEntry.getData().toString('utf8').trim();
      if (text === 'application/vnd.oasis.opendocument.text') {
        return {
          mimeType: text,
          extension: 'odt',
          category: 'document',
          docSubtype: 'odt',
          signatureLabel: 'OpenDocument Text (ZIP/ODF)',
        };
      }
      if (text === 'application/vnd.oasis.opendocument.spreadsheet') {
        return {
          mimeType: text,
          extension: 'ods',
          category: 'document',
          docSubtype: 'ods',
          signatureLabel: 'OpenDocument Spreadsheet (ZIP/ODF)',
        };
      }
      if (text === 'application/vnd.oasis.opendocument.presentation') {
        return {
          mimeType: text,
          extension: 'odp',
          category: 'document',
          docSubtype: 'odp',
          signatureLabel: 'OpenDocument Presentation (ZIP/ODF)',
        };
      }
    }

    // OOXML Office formats
    if (names.has('[Content_Types].xml')) {
      if (Array.from(names).some((n) => n.startsWith('word/'))) {
        return {
          mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
          extension: 'docx',
          category: 'document',
          docSubtype: 'docx',
          signatureLabel: 'Microsoft Word (OOXML/ZIP)',
        };
      }
      if (Array.from(names).some((n) => n.startsWith('xl/'))) {
        return {
          mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
          extension: 'xlsx',
          category: 'document',
          docSubtype: 'xlsx',
          signatureLabel: 'Microsoft Excel (OOXML/ZIP)',
        };
      }
      if (Array.from(names).some((n) => n.startsWith('ppt/'))) {
        return {
          mimeType: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
          extension: 'pptx',
          category: 'document',
          docSubtype: 'pptx',
          signatureLabel: 'Microsoft PowerPoint (OOXML/ZIP)',
        };
      }
    }
  } catch {
    return null;
  }
  return null;
}

export async function detectFileTypeFromPath(
  filePath: string,
  options?: { allowGeneric?: boolean; originalName?: string; allowCategories?: ReadonlySet<string> }
): Promise<DetectedFileType | null> {
  const handle = await fs.open(filePath, 'r');
  let header: Buffer;
  try {
    const buf = Buffer.alloc(65536);
    const { bytesRead } = await handle.read(buf, 0, buf.length, 0);
    header = buf.subarray(0, bytesRead);
  } finally {
    await handle.close();
  }

  // ZIP-based Office / OpenDocument check (skip generic ZIPs to avoid loading huge archives via adm-zip)
  if (header.length >= 4 && header[0] === 0x50 && header[1] === 0x4b && header[2] === 0x03 && header[3] === 0x04) {
    const stat = await fs.stat(filePath);
    if (stat.size <= 150 * 1024 * 1024) {
      const docType = inspectZipDocumentType(filePath);
      if (docType) return docType;
    }
  }

  const detected = detectFileTypeFromBuffer(header);
  if (detected) return detected;

  if (header.length > 0 && (options?.allowGeneric || (options?.allowCategories && options.allowCategories.size > 0))) {
    const extended = detectTextOrGeneric(header, options.originalName);
    if (options.allowGeneric) return extended;
    if (options.allowCategories?.has(extended.category)) return extended;
    // Allow SVG when either "code" or "image" is explicitly enabled (still analyzed as sanitized code, never rendered)
    if (extended.extension === 'svg' && options.allowCategories?.has('image')) return extended;
  }

  return null;
}

/**
 * Inspects a file header purely to explain why a strict-policy upload was blocked
 * when its recognized category is disabled in ALLOWED_CATEGORIES.
 */
export async function detectRecognizedCategoryHint(
  filePath: string,
  originalName?: string
): Promise<DetectedFileType | null> {
  const handle = await fs.open(filePath, 'r');
  let header: Buffer;
  try {
    const buf = Buffer.alloc(65536);
    const { bytesRead } = await handle.read(buf, 0, buf.length, 0);
    header = buf.subarray(0, bytesRead);
  } finally {
    await handle.close();
  }
  if (header.length === 0) return null;
  const fromMagic = detectFileTypeFromBuffer(header);
  if (fromMagic) return fromMagic;
  const extended = detectTextOrGeneric(header, originalName);
  return extended.category === 'generic' ? null : extended;
}

export function normalizeExtension(filename: string): string {
  const base = filename.split(/[/\\]/).pop() ?? '';
  const dot = base.lastIndexOf('.');
  if (dot <= 0 || dot === base.length - 1) return '';
  return base.slice(dot + 1).toLowerCase().replace(/[^a-z0-9]/g, '');
}

export async function detectRestrictedSignature(filePath: string): Promise<string | null> {
  const handle = await fs.open(filePath, 'r');
  try {
    const buf = Buffer.alloc(1024);
    const { bytesRead } = await handle.read(buf, 0, buf.length, 0);
    const sample = buf.subarray(0, bytesRead);
    if (sample.length >= 2 && sample[0] === 0x4d && sample[1] === 0x5a) return 'PE/MZ executable';
    if (sample.length >= 4 && sample[0] === 0x7f && sample[1] === 0x45 && sample[2] === 0x4c && sample[3] === 0x46) return 'ELF binary';
    if (sample.length >= 4) {
      const m = sample.readUInt32BE(0);
      if (m === 0xfeedface || m === 0xfeedfacf || m === 0xcefaedfe || m === 0xcffaedfe) return 'Mach-O binary';
      if (m === 0xcafebabe) return 'Java Class / Universal Mach-O binary';
    }
    const asciiStart = sample.toString('utf8').trimStart();
    if (asciiStart.startsWith('#!')) {
      const ext = detectShebangExtension(asciiStart) ?? 'sh';
      return `executable script (#! ${ext})`;
    }
    if (asciiStart.startsWith('<?php')) return 'PHP script';
    return null;
  } finally {
    await handle.close();
  }
}

export function extensionsEquivalent(declared: string, detected: string): boolean {
  if (!declared) return true;
  if (declared === detected) return true;
  const groups = [
    new Set(['jpg', 'jpeg', 'jpe']),
    new Set(['tif', 'tiff', 'dng']),
    new Set(['heic', 'heif']),
    new Set(['mp4', 'm4v']),
  ];
  return groups.some((g) => g.has(declared) && g.has(detected));
}
