import type { AiDetectionSignal, InspectionResult, MediaCategory } from '../types/metadata';
import {
  AI_TOOL_SIGNATURES,
  scanCodeForAiStylometry,
  scoreAndBuildAiReport,
} from './aiSignatures';
import { ACCEPTED_EXTENSIONS, formatBytesClient } from './validation';

const CRC32_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i += 1) {
  let c = i;
  for (let j = 0; j < 8; j += 1) {
    c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
  }
  CRC32_TABLE[i] = c >>> 0;
}

function computeCrc32Hex(bytes: Uint8Array): string {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i += 1) {
    crc = CRC32_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  }
  return ((crc ^ 0xffffffff) >>> 0).toString(16).padStart(8, '0');
}

const LOCAL_CODE_BASENAMES = new Set([
  'dockerfile', 'containerfile', 'makefile', 'gnumakefile', 'cmakelists.txt',
  'gemfile', 'rakefile', 'jenkinsfile', 'vagrantfile', 'justfile',
  'build', 'workspace', 'meson.build', '.env', '.gitignore', '.dockerignore',
]);

const NON_CODE_EXTS = new Set([
  'jpg', 'jpeg', 'png', 'heic', 'heif', 'avif', 'webp', 'tiff', 'tif', 'gif', 'bmp',
  'cr2', 'nef', 'arw', 'dng', 'mp4', 'mov', 'avi', 'mkv', 'webm', '3gp',
  'mp3', 'wav', 'flac', 'm4a', 'ogg', 'pdf', 'docx', 'xlsx', 'pptx', 'odt', 'ods', 'odp', 'eml',
  'zip', 'jar', 'apk', 'whl', 'tar', 'gz', 'tgz', '7z', 'rar',
  'exe', 'dll', 'so', 'dylib', 'elf', 'class', 'pyc', 'sqlite', 'db', 'pem', 'crt', 'cer', 'ttf', 'otf', 'woff2',
]);

const LOCAL_CODE_EXTS = new Set(ACCEPTED_EXTENSIONS.filter((e) => !NON_CODE_EXTS.has(e)));

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function entropyOf(bytes: Uint8Array): number {
  if (bytes.length === 0) return 0;
  const counts = new Uint32Array(256);
  for (let i = 0; i < bytes.length; i += 1) counts[bytes[i]] += 1;
  let h = 0;
  for (let i = 0; i < 256; i += 1) {
    if (counts[i] > 0) {
      const p = counts[i] / bytes.length;
      h -= p * Math.log2(p);
    }
  }
  return Number(h.toFixed(4));
}

function isLikelyText(bytes: Uint8Array): boolean {
  const len = Math.min(bytes.length, 512);
  if (len === 0) return false;
  let printable = 0;
  for (let i = 0; i < len; i += 1) {
    const b = bytes[i];
    if ((b >= 32 && b <= 126) || b === 9 || b === 10 || b === 13 || b >= 0x80) printable += 1;
  }
  return printable / len > 0.85;
}

function detectMagicLabel(
  bytes: Uint8Array,
  fileName: string
): { label: string; mime: string; ext: string; category: MediaCategory } {
  if (bytes.length >= 4) {
    if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
      return { label: 'JPEG (FF D8 FF)', mime: 'image/jpeg', ext: 'jpg', category: 'image' };
    }
    if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
      return { label: 'PNG (89 50 4E 47)', mime: 'image/png', ext: 'png', category: 'image' };
    }
    if (bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46) {
      return { label: 'PDF (%PDF-)', mime: 'application/pdf', ext: 'pdf', category: 'document' };
    }
    if (bytes[0] === 0x50 && bytes[1] === 0x4b && (bytes[2] === 0x03 || bytes[2] === 0x05)) {
      return { label: 'ZIP / OOXML Archive (PK)', mime: 'application/zip', ext: 'zip', category: 'archive' };
    }
    if (bytes[0] === 0x7f && bytes[1] === 0x45 && bytes[2] === 0x4c && bytes[3] === 0x46) {
      return { label: 'ELF Executable', mime: 'application/x-elf', ext: 'elf', category: 'binary' };
    }
    if (bytes[0] === 0x4d && bytes[1] === 0x5a) {
      return { label: 'PE/MZ Executable', mime: 'application/x-msdownload', ext: 'exe', category: 'binary' };
    }
    if (bytes.length >= 8 && String.fromCharCode(...bytes.subarray(4, 8)) === 'ftyp') {
      return { label: 'ISO BMFF (MP4/MOV/HEIC)', mime: 'video/mp4', ext: 'mp4', category: 'video' };
    }
  }

  const baseLower = (fileName.split(/[/\\]/).pop() ?? fileName).toLowerCase();
  const dot = baseLower.lastIndexOf('.');
  const ext = dot > 0 && dot < baseLower.length - 1 ? baseLower.slice(dot + 1) : '';
  const textHeader = isLikelyText(bytes);
  const startsShebang = bytes.length >= 2 && bytes[0] === 0x23 && bytes[1] === 0x21;
  if (
    textHeader &&
    (LOCAL_CODE_EXTS.has(ext) || LOCAL_CODE_BASENAMES.has(baseLower) || baseLower.startsWith('.env.') || startsShebang)
  ) {
    return {
      label: `Source Code (${ext ? ext.toUpperCase() : startsShebang ? 'Shebang' : baseLower})`,
      mime: 'text/plain',
      ext: ext || (baseLower.startsWith('.env') ? 'env' : 'txt'),
      category: 'code',
    };
  }

  return {
    label: textHeader ? 'Plain Text (UTF-8/ASCII)' : 'Local Sampled Binary / Data',
    mime: textHeader ? 'text/plain' : 'application/octet-stream',
    ext: ext || (textHeader ? 'txt' : 'bin'),
    category: 'generic',
  };
}

async function safeDigest(algo: AlgorithmIdentifier, data: Uint8Array): Promise<string | null> {
  if (typeof crypto === 'undefined' || !crypto.subtle) return null;
  try {
    const digest = await crypto.subtle.digest(algo, data as BufferSource);
    return bytesToHex(new Uint8Array(digest));
  } catch {
    return null;
  }
}

/**
 * Pure browser-side Local Mode inspector using File.slice (reads head, interior blocks, and tail).
 * ZERO bytes are uploaded to any server — ideal for 100 GB files or confidential data.
 */
export async function inspectFileLocally(
  file: File,
  onProgress?: (percent: number, detail: string) => void
): Promise<InspectionResult> {
  const started = performance.now();
  const blockSize = 256 * 1024;
  const blockCount = file.size <= blockSize * 2 ? 1 : 8;
  const entropyMap: Array<{ offsetBytes: number; lengthBytes: number; entropy: number; label: string }> = [];
  const sampleChunks: Uint8Array[] = [];

  for (let i = 0; i < blockCount; i += 1) {
    const frac = blockCount === 1 ? 0 : i / (blockCount - 1);
    const offset = Math.min(Math.max(0, file.size - blockSize), Math.floor(frac * Math.max(0, file.size - blockSize)));
    const end = Math.min(file.size, offset + blockSize);
    const buf = new Uint8Array(await file.slice(offset, end).arrayBuffer());
    sampleChunks.push(buf);
    const label = i === 0 ? 'Header' : i === blockCount - 1 ? 'Tail' : `Sample ${Math.round(frac * 100)}%`;
    entropyMap.push({ offsetBytes: offset, lengthBytes: buf.length, entropy: entropyOf(buf), label });
    onProgress?.(Math.round(((i + 1) / (blockCount + 1)) * 90), `Reading ${label} via File.slice…`);
  }

  const header = sampleChunks[0] ?? new Uint8Array(0);
  const magic = detectMagicLabel(header, file.name);
  const totalSampleLen = sampleChunks.reduce((a, b) => a + b.length, 0);
  const combined = new Uint8Array(totalSampleLen);
  let cursor = 0;
  for (const c of sampleChunks) {
    combined.set(c, cursor);
    cursor += c.length;
  }

  const isSampled = file.size > totalSampleLen;
  const suffix = isSampled ? ' (sampled-blocks)' : '';
  const crc32Hex = computeCrc32Hex(combined);
  const [sha1Hex, sha256Hex, sha384Hex, sha512Hex] = await Promise.all([
    safeDigest('SHA-1', combined),
    safeDigest('SHA-256', combined),
    safeDigest('SHA-384', combined),
    safeDigest('SHA-512', combined),
  ]);
  const avgEntropy = entropyOf(combined);

  // Zero-upload local authoritative provenance screening (never scans captions, body text, or raw arbitrary bytes)
  const localTextDecoder = new TextDecoder('latin1');
  const sampledLatin = localTextDecoder.decode(combined.subarray(0, Math.min(combined.length, 300_000)));
  const localSignals: AiDetectionSignal[] = [];
  let localDetectedTool: string | null = null;
  let localDetectedFamily: string | null = null;
  const localMatched = new Set<string>();
  let localC2paStatus: 'none' | 'present_unverified' | 'verified' = 'none';

  const localBuckets: Array<{ source: string; text: string }> = [];
  if (magic.category === 'code') {
    const utf8Text = new TextDecoder('utf-8', { fatal: false }).decode(
      combined.subarray(0, Math.min(combined.length, 200_000))
    );
    const commentOnly = utf8Text
      .split(/\r?\n/)
      .filter((l) => /^\s*(?:\/\/|#|\/\*|\*|--|<!--)/.test(l))
      .join('\n');
    if (commentOnly) {
      localBuckets.push({ source: 'Local Code Comments', text: commentOnly });
    }
    localSignals.push(...scanCodeForAiStylometry(utf8Text));
  } else if (magic.category === 'image') {
    // Extract ONLY authoritative XMP CreatorTool / DigitalSourceType attributes/elements
    const xmpHits: string[] = [];
    const xmpRegex = /(?:CreatorTool|DigitalSourceType|SoftwareAgent)(?:\s*=\s*["']([^"']{1,300})["']|>([^<]{1,300})<)/gi;
    let xm: RegExpExecArray | null;
    while ((xm = xmpRegex.exec(sampledLatin)) !== null) {
      xmpHits.push(xm[1] ?? xm[2] ?? '');
    }
    if (xmpHits.length > 0) {
      localBuckets.push({ source: 'Local XMP Authoritative Fields', text: xmpHits.join('\n') });
    }
    // PNG tEXt/iTXt parameters / prompt / workflow chunk keywords only
    if (magic.ext === 'png') {
      const pngMatch = sampledLatin.match(/(?:tEXt|iTXt|zTXt)(?:parameters|prompt|workflow)\0[\s\S]{0,4000}/gi);
      if (pngMatch) {
        localBuckets.push({ source: 'Local PNG Generation Chunks', text: pngMatch.join('\n') });
      }
    }
    // C2PA claim_generator presence (always unverified locally)
    if (sampledLatin.includes('c2pa') || (sampledLatin.includes('jumb') && sampledLatin.includes('urn:c2pa'))) {
      localC2paStatus = 'present_unverified';
      const cgMatch = /claim_generator["']?\s*[:=]\s*["']([^"']{2,80})/i.exec(sampledLatin);
      if (cgMatch?.[1]) {
        localBuckets.push({ source: 'Local C2PA claim_generator', text: cgMatch[1] });
      }
      localSignals.push({
        id: 'local-c2pa-unverified',
        label: 'C2PA present, not verified',
        direction: 'neutral',
        category: 'provenance',
        strength: 'weak',
        weight: 0,
        detail: 'C2PA manifest bytes detected locally, but cryptographic verification was not performed.',
        source: 'Local C2PA Scan',
      });
    }
  }

  for (const sig of AI_TOOL_SIGNATURES) {
    if (!sig.categories.includes(magic.category) && magic.category !== 'generic') continue;
    for (const bucket of localBuckets) {
      if (sig.pattern.test(bucket.text)) {
        if (localMatched.has(sig.id)) break;
        localMatched.add(sig.id);
        localSignals.push({
          id: `local-sig-${sig.id}`,
          label: sig.name,
          direction: 'ai',
          category: sig.id.startsWith('iptc-') || sig.id === 'synthid-marker' ? 'provenance' : 'generator_tag',
          strength: sig.strength,
          weight: sig.weight,
          requiresCorroboration: sig.requiresCorroboration,
          detail: `${sig.note} Found in ${bucket.source}.`,
          source: bucket.source,
        });
        if (!sig.requiresCorroboration && !localDetectedTool && sig.family !== 'IPTC / C2PA') {
          localDetectedTool = sig.name;
          localDetectedFamily = sig.family;
        }
        break;
      }
    }
  }

  const aiDetection = scoreAndBuildAiReport({
    signals: localSignals,
    detectedTool: localDetectedTool,
    detectedFamily: localDetectedFamily,
    c2paStatus: localC2paStatus,
    analyzedScope: `${magic.category.toUpperCase()} (local authoritative markers — 0 bytes uploaded)`,
  });

  onProgress?.(100, 'Local inspection complete (0 bytes uploaded)');

  const hexPreview = Array.from(header.subarray(0, 128))
    .map((b) => b.toString(16).toUpperCase().padStart(2, '0'))
    .join(' ');
  const asciiPreview = Array.from(header.subarray(0, 128))
    .map((b) => (b >= 32 && b <= 126 ? String.fromCharCode(b) : '.'))
    .join('');

  const fileEntries = [
    { key: 'file.name', label: 'File name', value: file.name, group: 'File', source: 'Local Worker' as const, origin: 'stored' as const },
    { key: 'file.size', label: 'File size', value: `${formatBytesClient(file.size)} (${file.size.toLocaleString()} bytes)`, group: 'File', source: 'Local Worker' as const, origin: 'stored' as const, mono: true },
    { key: 'file.signature', label: 'Detected magic signature', value: magic.label, group: 'Magic Bytes', source: 'Local Worker' as const, origin: 'derived' as const, mono: true },
    { key: 'file.crc32', label: isSampled ? 'Sampled CRC-32 (blocks)' : 'CRC-32 checksum', value: crc32Hex, group: 'Checksum', source: 'Local Worker' as const, origin: 'derived' as const, mono: true },
    ...(sha1Hex ? [{ key: 'file.sha1', label: isSampled ? 'Sampled SHA-1 (blocks)' : 'SHA-1 hash', value: sha1Hex, group: 'Checksum', source: 'Local Worker' as const, origin: 'derived' as const, mono: true }] : []),
    { key: 'file.sha256', label: isSampled ? 'Sampled SHA-256 (blocks)' : 'SHA-256 hash', value: sha256Hex ?? 'unavailable-in-insecure-context', group: 'Checksum', source: 'Local Worker' as const, origin: 'derived' as const, mono: true },
    ...(sha384Hex ? [{ key: 'file.sha384', label: isSampled ? 'Sampled SHA-384 (blocks)' : 'SHA-384 hash', value: sha384Hex, group: 'Checksum', source: 'Local Worker' as const, origin: 'derived' as const, mono: true }] : []),
    ...(sha512Hex ? [{ key: 'file.sha512', label: isSampled ? 'Sampled SHA-512 (blocks)' : 'SHA-512 hash', value: sha512Hex, group: 'Checksum', source: 'Local Worker' as const, origin: 'derived' as const, mono: true }] : []),
    { key: 'file.entropy', label: 'Sampled entropy', value: `${avgEntropy} bits/byte`, group: 'Statistics', source: 'Local Worker' as const, origin: 'statistical' as const, mono: true },
    { key: 'file.analysisMode', label: 'Scan mode', value: 'local-sampled (0 bytes uploaded)', group: 'Inspection', source: 'Local Worker' as const, origin: 'derived' as const, mono: true },
  ];

  return {
    id: `MS-LOC-${Math.random().toString(16).slice(2, 8).toUpperCase()}`,
    inspectedAt: new Date().toISOString(),
    processingMs: Math.round(performance.now() - started),
    category: magic.category,
    analysisMode: 'local-sampled',
    file: {
      name: file.name,
      sizeBytes: file.size,
      sizeFormatted: formatBytesClient(file.size),
      mimeType: file.type || magic.mime,
      declaredMimeType: file.type || 'application/octet-stream',
      declaredExtension: file.name.includes('.') ? file.name.split('.').pop()?.toLowerCase() ?? '' : '',
      detectedExtension: magic.ext,
      signatureLabel: magic.label,
      extensionMismatch: false,
      category: magic.category,
      createdAt: null,
      modifiedAt: file.lastModified ? new Date(file.lastModified).toISOString() : null,
      crc32: `${crc32Hex}${suffix}`,
      md5: '— (local sampled mode)',
      sha1: sha1Hex ? `${sha1Hex}${suffix}` : 'unavailable-in-insecure-context',
      sha256: sha256Hex ? `${sha256Hex}${suffix}` : 'unavailable-in-insecure-context',
      sha384: sha384Hex ? `${sha384Hex}${suffix}` : undefined,
      sha512: sha512Hex ? `${sha512Hex}${suffix}` : undefined,
      analysisMode: 'local-sampled',
    },
    image: null,
    video: null,
    audio: null,
    document: null,
    gps: null,
    privacy: { hasSensitiveData: false, riskLevel: 'none', findings: [] },
    insights: [
      {
        id: 'local-mode-notice',
        severity: 'info',
        category: 'missing',
        title: 'Analyzed locally in browser — nothing uploaded',
        explanation: `Inspected ${blockCount} block(s) (${formatBytesClient(totalSampleLen)}) directly from disk using File.slice and computed local CRC-32, SHA-1, SHA-256, SHA-384, and SHA-512. Switch to Server Mode for full ExifTool, ffprobe, archive, or deep PNG/code forensics.`,
        evidenceFields: ['file.analysisMode'],
      },
    ],
    integrity: {
      level: 'clean',
      label: 'Local sampled scan',
      summary: `Zero bytes left your device. Sampled Shannon entropy: ${avgEntropy} bits/byte.`,
    },
    conflicts: [],
    timeline: [],
    structure: {
      hexPreview,
      asciiPreview,
      bytesInspected: Math.min(header.length, 128),
      entropy: avgEntropy,
      entropyLabel: avgEntropy > 7.2 ? 'Compressed / High entropy' : avgEntropy > 4 ? 'Structured / Mixed' : 'Low entropy / Repetitive',
      printableStrings: [],
      segments: entropyMap.map((e) => ({
        offset: `0x${e.offsetBytes.toString(16).toUpperCase()}`,
        name: e.label,
        size: e.lengthBytes,
        detail: `Entropy ${e.entropy.toFixed(3)} bits/byte`,
      })),
    },
    sections: [
      {
        id: 'file',
        title: 'Local Mode File Summary',
        subtitle: 'Computed strictly in-browser via File.slice (zero network upload)',
        entries: fileEntries,
      },
    ],
    rawExifTool: null,
    rawExifToolInterpreted: null,
    tools: [{ name: 'Local Browser Engine', version: '2.1', role: 'File.slice zero-upload sampler, CRC-32 & Web Crypto SHA family' }],
    assets: {
      thumbnailDataUrl: null,
      embeddedThumbDataUrl: null,
      embeddedThumbDimensions: null,
      previewDataUrl: null,
      coverArtDataUrl: null,
      xmpPacketXml: null,
      makerNotePresent: false,
    },
    thumbnailDataUrl: null,
    serverDeletedFile: true,
    forensics: {
      category: magic.category,
      fullFileEntropy: avgEntropy,
      fullFileBytes: file.size,
      trailingDataBytes: 0,
      signatureHits: [],
      stringsSummary: { totalCount: 0, sample: [], urlCount: 0, emailCount: 0 },
      missingMetadataChecklist: [],
      missingMetadataNote: 'Local Mode inspects sampled byte ranges only; upload in Server Mode for full metadata extraction.',
      stegoAssessment: {
        verdict: 'no_evidence',
        verdictLabel: 'No evidence found',
        confidence: 'low',
        summary: 'Local sampled mode checks header/tail/block entropy without decoding containers.',
        reasons: ['Zero-upload local sampling performed.'],
        limits: ['Only sampled blocks were read locally.'],
      },
      overallAssessment: {
        dimensionsClass: 'Local sampled view',
        format: magic.label,
        transparency: 'Not applicable',
        metadataRichness: 'Sampled only',
        integrityStatus: 'valid',
        integritySummary: 'Local File.slice scan succeeded with zero bytes uploaded.',
        conclusion: 'Use Server Mode for ExifTool, ffprobe, archive tree, static code scan, and deep PNG forensics.',
      },
      entropyMap,
      analysisMode: 'local-sampled',
    },
    aiDetection,
  };
}
