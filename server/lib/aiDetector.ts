import type {
  AiDetectionReport,
  AiDetectionSignal,
  ArchiveAnalysisReport,
  AudioForensicsReport,
  AudioMetadata,
  BinaryAnalysisReport,
  CodeAnalysisReport,
  DocumentForensicsExtended,
  DocumentMetadata,
  ExtendedFormatReport,
  FileInfoMetadata,
  ForensicsReport,
  GpsMetadata,
  ImageMetadata,
  IntegrityReport,
  PixelAnalysisReport,
  VideoForensicsReport,
  VideoMetadata,
} from '../../src/types/metadata';
import {
  AI_TOOL_SIGNATURES,
  DIFFUSION_NATIVE_DIMS,
  scanCodeForAiStylometry,
  scoreAndBuildAiReport,
} from '../../src/utils/aiSignatures';
import type { C2paVerificationResult } from './c2paVerifier';
import type { ImageClassifierOutput, VideoClassifierOutput } from './onnxClassifier';
import { buildLayeredVerdict } from './verdictEngine';

const INFO_MENTION_PATTERNS: Array<{ name: string; pattern: RegExp }> = [
  { name: 'Midjourney', pattern: /\bmidjourney\b/i },
  { name: 'Stable Diffusion', pattern: /\bstable\s*diffusion\b|\bautomatic1111\b|\bcomfyui\b|\bsdx[l]?\b/i },
  { name: 'DALL-E / OpenAI', pattern: /\bdall[-·\s]?e\b|\bchatgpt\b|\bgpt-[345o]\b|\bsora\b/i },
  { name: 'Adobe Firefly', pattern: /\bfirefly\b/i },
  { name: 'Flux', pattern: /\bflux\.?1\b|\bblack\s*forest\s*labs\b/i },
  { name: 'Stability AI', pattern: /\bstability\s*ai\b/i },
  { name: 'Ideogram', pattern: /\bideogram\b/i },
  { name: 'Imagen / Gemini / Veo', pattern: /\bimagen\b|\bgemini\b|\bveo\s*\d\b|\bsynthid\b/i },
  { name: 'Runway / Kling / Luma', pattern: /\brunway\s*(?:ml|gen)?\b|\bkling\s*ai\b|\bluma\s*dream\b/i },
  { name: 'Suno / Udio / ElevenLabs', pattern: /\bsuno\b|\budio\b|\belevenlabs\b/i },
  { name: 'Leonardo AI', pattern: /\bleonardo\.?ai\b/i },
];

function scanFreeTextMentions(text: string): string[] {
  if (!text || text.length < 3) return [];
  const hits: string[] = [];
  for (const entry of INFO_MENTION_PATTERNS) {
    if (entry.pattern.test(text)) hits.push(entry.name);
  }
  return hits;
}

function collectInformationalFreeTextBuckets(params: {
  file: FileInfoMetadata;
  image: ImageMetadata | null;
  document: DocumentMetadata | null;
  rawExifTool: Record<string, string | number | boolean | null> | null;
  xmpPacketXml: string | null;
  sampleBuffer?: Buffer | null;
}): AiDetectionSignal[] {
  const signals: AiDetectionSignal[] = [];
  const freeTextParts: string[] = [];

  if (params.image?.iptc) {
    for (const [k, v] of Object.entries(params.image.iptc)) {
      if (!/digitalsourcetype/i.test(k) && v) freeTextParts.push(`${k}: ${v}`);
    }
  }
  if (params.image?.xmp) {
    for (const [k, v] of Object.entries(params.image.xmp)) {
      if (!/(?:creatortool|digitalsourcetype|softwareagent)$/i.test(k.trim()) && v) {
        freeTextParts.push(`${k}: ${v}`);
      }
    }
  }
  if (params.rawExifTool) {
    for (const [k, v] of Object.entries(params.rawExifTool)) {
      if (v === null || v === undefined) continue;
      if (/(?:Caption|Description|Title|Headline|Keywords|Subject|Comment|UserComment|ObjectName|Notes|AltText)/i.test(k)) {
        freeTextParts.push(`${k}: ${String(v)}`);
      }
    }
  }
  if (params.xmpPacketXml) {
    const descMatches = params.xmpPacketXml.match(/<(?:dc:(?:description|title|subject)|photoshop:Headline)[^>]*>[\s\S]{1,2000}?<\/(?:dc:(?:description|title|subject)|photoshop:Headline)>/gi) ?? [];
    for (const m of descMatches) freeTextParts.push(m.replace(/<[^>]+>/g, ' ').trim());
  }

  if (freeTextParts.length > 0) {
    const joined = freeTextParts.join('\n').slice(0, 40_000);
    const hits = scanFreeTextMentions(joined);
    if (hits.length > 0) {
      signals.push({
        id: 'info-free-text-mention',
        label: `Free-text metadata mentions: ${hits.join(', ')} (informational only)`,
        direction: 'neutral',
        category: 'text_mention',
        strength: 'weak',
        weight: 0,
        detail: `Found AI-related term(s) inside captions, descriptions, titles, keywords, comments, or IPTC free text (${hits.join(', ')}). Scanned for transparency and NOT counted toward AI provenance verdicts because ordinary captions frequently mention AI tools.`,
        source: 'Captions / Titles / Keywords / IPTC Free Text',
        sensitive: true,
      });
    }
  }

  // Document body text sample scan (informational only — never triggers ai_markers_found)
  if ((params.file.category === 'document' || params.file.category === 'code') && params.sampleBuffer && params.sampleBuffer.length > 0) {
    const bodyText = params.sampleBuffer.subarray(0, 256 * 1024).toString('utf8');
    const bodyHits = scanFreeTextMentions(bodyText);
    if (bodyHits.length > 0) {
      signals.push({
        id: 'info-body-text-mention',
        label: `Document/body text mentions: ${bodyHits.join(', ')} (informational only)`,
        direction: 'neutral',
        category: 'text_mention',
        strength: 'weak',
        weight: 0,
        detail: `Found AI-related term(s) inside the sampled document/file text (${bodyHits.join(', ')}). Shown for inspection only and NOT counted as provenance because discussing an AI tool does not indicate AI authorship.`,
        source: 'Document / File Body Text Sample',
      });
    }
  }

  // Arbitrary raw file-byte sample scan for known generator names (informational only)
  if (params.file.category !== 'code' && params.file.category !== 'document' && params.sampleBuffer && params.sampleBuffer.length > 0) {
    const asciiSample = params.sampleBuffer
      .subarray(0, 256 * 1024)
      .toString('latin1')
      .replace(/[^\x20-\x7e]+/g, ' ');
    const rawHits = scanFreeTextMentions(asciiSample);
    if (rawHits.length > 0) {
      signals.push({
        id: 'info-raw-byte-mention',
        label: `Raw file-byte sample mentions: ${rawHits.join(', ')} (informational only)`,
        direction: 'neutral',
        category: 'raw_bytes',
        strength: 'weak',
        weight: 0,
        detail: `Found string(s) matching AI tool names inside the first 256 KB raw byte sample (${rawHits.join(', ')}). Informational only — not scored as a provenance marker because embedded captions, previews, or strings can contain those words incidentally.`,
        source: 'Raw File-Byte Sample (first 256 KB)',
        sensitive: true,
      });
    }
  }

  return signals;
}

interface AuthoritativeBucket {
  source: string;
  text: string;
  sensitive?: boolean;
}

const AUTHORITATIVE_EXIF_KEYS = /^(?:(?:IFD0|EXIF|ExifIFD|XMP|XMP-[A-Za-z0-9_]+|PNG|IPTC|QuickTime|Keys|UserData|Track\d*|Matroska|ID3|RIFF|Vorbis|PDF|XML|FlashPix|JUMBF|CBOR|C2PA):)?(?:Software|CreatorTool|DigitalSourceType|ActionsDigitalSourceType|ActionsSoftwareAgent(?:Name|Version)?|Parameters|Workflow|Prompt|ClaimGenerator|Claim_Generator|Claim_Generator_Info[A-Za-z0-9_]*|Encoder|EncodedBy|EncoderSettings|ProcessingSoftware|Producer|Creator|Application|Generator)$/i;

const C2PA_GROUP_KEY = /^(?:CBOR|JUMBF|C2PA):/i;

const AUTHORITATIVE_PNG_KEYWORDS = /^(?:parameters|prompt|workflow|comfyui|invokeai_metadata|sd-metadata)$/i;

const AUTHORITATIVE_DOC_KEYS = /^(?:creator|producer|application|digitalsourcetype|creatortool|software|claim_generator|claimgenerator)$/i;

const KNOWN_AI_CLAIM_PATTERN = /openai|dall|firefly|midjourney|imagen|gemini|runway|stability|flux|sora|ideogram|microsoft.*designer|leonardo|bing|fal\.ai|ai\.fal\.info|kling|luma|hailuo|minimax|suno|udio|elevenlabs|black\s*forest\s*labs|recraft|krea|heygen|synthesia|google\s+deepmind|synthid/i;

const KNOWN_CAMERA_CLAIM_PATTERN = /leica|sony|nikon|canon|hasselblad|pixel|apple|qualcomm|samsung/i;

interface ExifToolC2paExtracted {
  present: boolean;
  actions: string[];
  digitalSourceTypes: string[];
  softwareAgents: string[];
  claimGenerators: string[];
  jumbfLabels: string[];
  rawLines: string[];
}

function extractC2paFromExifTool(rawExifTool: Record<string, string | number | boolean | null> | null): ExifToolC2paExtracted {
  const result: ExifToolC2paExtracted = {
    present: false,
    actions: [],
    digitalSourceTypes: [],
    softwareAgents: [],
    claimGenerators: [],
    jumbfLabels: [],
    rawLines: [],
  };
  if (!rawExifTool) return result;

  for (const [key, rawVal] of Object.entries(rawExifTool)) {
    if (rawVal === null || rawVal === undefined) continue;
    const val = String(rawVal).trim();
    if (!val) continue;

    const isC2paGroup = C2PA_GROUP_KEY.test(key);
    const localKey = key.includes(':') ? key.slice(key.lastIndexOf(':') + 1) : key;

    if (/^ActionsDigitalSourceType$/i.test(localKey) || /c2pa\.actions.*digitalSourceType/i.test(key)) {
      result.present = true;
      result.digitalSourceTypes.push(val);
      result.rawLines.push(`${key}: ${val}`);
    } else if (/^ActionsSoftwareAgent(?:Name|Version)?$/i.test(localKey)) {
      result.present = true;
      result.softwareAgents.push(val);
      result.rawLines.push(`${key}: ${val}`);
    } else if (/^ActionsAction$/i.test(localKey)) {
      result.present = true;
      result.actions.push(val);
      result.rawLines.push(`${key}: ${val}`);
    } else if (/^Claim_Generator_Info/i.test(localKey) || /^Claim_?Generator$/i.test(localKey)) {
      result.present = true;
      result.claimGenerators.push(val);
      result.rawLines.push(`${key}: ${val}`);
    } else if (isC2paGroup && /^(?:JUMD?Label|JUMBFLabel|Label|JUMDType)$/i.test(localKey)) {
      result.present = true;
      result.jumbfLabels.push(val);
      if (/^ai\./i.test(val) || /c2pa|fal/i.test(val)) {
        result.rawLines.push(`${key}: ${val}`);
      }
    } else if (isC2paGroup && /c2pa/i.test(val)) {
      result.present = true;
    }
  }
  return result;
}

function extractPngAuthoritativeText(forensics: ForensicsReport | null): string[] {
  if (!forensics?.png) return [];
  const lines: string[] = [];
  for (const chunk of forensics.png.ancillaryChunks) {
    if (chunk.type !== 'tEXt' && chunk.type !== 'zTXt' && chunk.type !== 'iTXt') continue;
    const summary = chunk.summary ?? '';
    // pngDecoder formats summaries as `tEXt "parameters": ...` — extract the real chunk keyword first.
    const quotedChunkMatch = /^(?:tEXt|zTXt|iTXt)\s+"([A-Za-z0-9_-]{2,40})"\s*:\s*([\s\S]*)$/i.exec(summary.trim());
    if (quotedChunkMatch && AUTHORITATIVE_PNG_KEYWORDS.test(quotedChunkMatch[1])) {
      lines.push(`${quotedChunkMatch[1]}: ${quotedChunkMatch[2]}`);
      continue;
    }
    // Match chunk summaries formatted like "parameters: ..." or "prompt=..." or "workflow: ..."
    const keyMatch = /^\s*([A-Za-z0-9_-]{2,40})\s*[:=\0]/.exec(summary);
    if (keyMatch && AUTHORITATIVE_PNG_KEYWORDS.test(keyMatch[1])) {
      lines.push(summary);
    } else if (/^"(?:parameters|prompt|workflow|comfyui|invokeai_metadata|sd-metadata)"/i.test(summary.trim())) {
      lines.push(summary);
    }
  }
  return lines;
}

function extractXmpAuthoritativeFields(xmpPacketXml: string | null): string[] {
  if (!xmpPacketXml) return [];
  const hits: string[] = [];
  // Attribute syntax: xmp:CreatorTool="..." or Iptc4xmpExt:DigitalSourceType="..."
  const attrRegex = /\b(?:[A-Za-z0-9_-]+:)?(CreatorTool|DigitalSourceType|SoftwareAgent)\s*=\s*["']([^"']{1,500})["']/gi;
  let m: RegExpExecArray | null;
  while ((m = attrRegex.exec(xmpPacketXml)) !== null) {
    hits.push(`${m[1]}: ${m[2]}`);
  }
  // Element syntax: <xmp:CreatorTool>...</xmp:CreatorTool>
  const elemRegex = /<(?:[A-Za-z0-9_-]+:)?(CreatorTool|DigitalSourceType|SoftwareAgent)[^>]*>([^<]{1,500})<\/(?:[A-Za-z0-9_-]+:)?\1>/gi;
  while ((m = elemRegex.exec(xmpPacketXml)) !== null) {
    hits.push(`${m[1]}: ${m[2]}`);
  }
  return hits;
}

function extractCodeCommentLines(codeText: string): string {
  const commentLines: string[] = [];
  for (const line of codeText.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (
      trimmed.startsWith('//') ||
      trimmed.startsWith('#') ||
      trimmed.startsWith('/*') ||
      trimmed.startsWith('*') ||
      trimmed.startsWith('--') ||
      trimmed.startsWith('<!--')
    ) {
      commentLines.push(trimmed);
    }
  }
  return commentLines.join('\n').slice(0, 60_000);
}

/**
 * Collects ONLY authoritative provenance/generator fields.
 * Explicitly EXCLUDES: captions, descriptions, titles, keywords, comments, IPTC free text,
 * document body text, and raw file-byte samples.
 */
function collectAuthoritativeBuckets(params: {
  file: FileInfoMetadata;
  image: ImageMetadata | null;
  video: VideoMetadata | null;
  audio: AudioMetadata | null;
  document: DocumentMetadata | null;
  rawExifTool: Record<string, string | number | boolean | null> | null;
  xmpPacketXml: string | null;
  forensics: ForensicsReport | null;
  integrityReport: IntegrityReport | null;
  binaryReport: BinaryAnalysisReport | null;
  archiveReport: ArchiveAnalysisReport | null;
  codeText: string;
}): AuthoritativeBucket[] {
  const buckets: AuthoritativeBucket[] = [];

  // 1. Image authoritative fields only
  if (params.image) {
    if (params.image.exif?.software) {
      buckets.push({
        source: 'EXIF Software',
        text: params.image.exif.software,
        sensitive: true,
      });
    }

    if (params.image.exif?.raw) {
      const authExif = Object.entries(params.image.exif.raw)
        .filter(([k]) => AUTHORITATIVE_EXIF_KEYS.test(k))
        .map(([k, v]) => `${k}: ${v}`);
      if (authExif.length > 0) {
        buckets.push({
          source: 'EXIF Authoritative Tags',
          text: authExif.join('\n').slice(0, 40_000),
          sensitive: true,
        });
      }
    }

    // IPTC: ONLY DigitalSourceType — never caption, headline, keywords, description, credit, etc.
    if (params.image.iptc) {
      const authIptc = Object.entries(params.image.iptc)
        .filter(([k]) => /digitalsourcetype/i.test(k))
        .map(([k, v]) => `${k}: ${v}`);
      if (authIptc.length > 0) {
        buckets.push({
          source: 'IPTC DigitalSourceType',
          text: authIptc.join('\n').slice(0, 10_000),
          sensitive: true,
        });
      }
    }

    // XMP: ONLY CreatorTool / DigitalSourceType / SoftwareAgent
    if (params.image.xmp) {
      const authXmp = Object.entries(params.image.xmp)
        .filter(([k]) => /(?:creatortool|digitalsourcetype|softwareagent)$/i.test(k.trim()))
        .map(([k, v]) => `${k}: ${v}`);
      if (authXmp.length > 0) {
        buckets.push({
          source: 'XMP Authoritative Fields',
          text: authXmp.join('\n').slice(0, 20_000),
          sensitive: true,
        });
      }
    }
  }

  // 2. Raw XMP XML packet: ONLY CreatorTool / DigitalSourceType / SoftwareAgent attributes/elements
  const xmpAuthLines = extractXmpAuthoritativeFields(params.xmpPacketXml);
  if (xmpAuthLines.length > 0) {
    buckets.push({
      source: 'XMP CreatorTool / DigitalSourceType',
      text: xmpAuthLines.join('\n').slice(0, 20_000),
      sensitive: true,
    });
  }

  // 3. ExifTool dual-pass map: ONLY authoritative provenance/generator keys (incl. CBOR/JUMBF C2PA)
  if (params.rawExifTool) {
    const authEntries = Object.entries(params.rawExifTool)
      .filter(([k, v]) => {
        if (v === null || v === undefined) return false;
        if (AUTHORITATIVE_EXIF_KEYS.test(k)) return true;
        if (/c2pa\.actions.*digitalSourceType/i.test(k)) return true;
        if (C2PA_GROUP_KEY.test(k) && /(?:^|:)(?:JUMD?Label|JUMBFLabel|Label)$/i.test(k) && /(?:^|\b)(?:ai\.fal\.info|fal\.ai)\b/i.test(String(v))) {
          return true;
        }
        return false;
      })
      .map(([k, v]) => `${k}: ${String(v)}`);
    if (authEntries.length > 0) {
      buckets.push({
        source: 'ExifTool Authoritative Tags',
        text: authEntries.join('\n').slice(0, 40_000),
        sensitive: true,
      });
    }
  }

  // 4. PNG tEXt / iTXt / zTXt chunks: ONLY parameters / prompt / workflow keys
  const pngAuthLines = extractPngAuthoritativeText(params.forensics);
  if (pngAuthLines.length > 0) {
    buckets.push({
      source: 'PNG Generation Chunks',
      text: pngAuthLines.join('\n').slice(0, 40_000),
      sensitive: true,
    });
  }

  // 5. Video container encoder tags ONLY (no title/comment/description/keywords)
  if (params.video) {
    const parts: string[] = [];
    if (params.video.encoder) parts.push(`encoder: ${params.video.encoder}`);
    for (const [k, v] of Object.entries(params.video.tags ?? {})) {
      if (/^(?:encoder|encoded_by|software|creatortool|digitalsourcetype|writing_library|writing_application|handler_name)$/i.test(k)) {
        parts.push(`${k}: ${v}`);
      }
    }
    if (parts.length > 0) {
      buckets.push({
        source: 'Video Encoder Tags',
        text: parts.join('\n').slice(0, 20_000),
        sensitive: true,
      });
    }
  }

  // 6. Audio container encoder tags ONLY (no comment, lyrics, title, artist, album)
  if (params.audio) {
    const parts: string[] = [];
    if (params.audio.encoder) parts.push(`encoder: ${params.audio.encoder}`);
    for (const [k, v] of Object.entries(params.audio.tags ?? {})) {
      if (/^(?:encoder|encodedby|encoded_by|encoding_settings|software|creatortool|digitalsourcetype|tool)$/i.test(k)) {
        parts.push(`${k}: ${v}`);
      }
    }
    if (parts.length > 0) {
      buckets.push({
        source: 'Audio Encoder Tags',
        text: parts.join('\n').slice(0, 20_000),
        sensitive: true,
      });
    }
  }

  // 7. Document creator / producer / DigitalSourceType headers ONLY (never body text, title, subject, keywords)
  if (params.document) {
    const parts: string[] = [];
    if (params.document.creator) parts.push(`creator: ${params.document.creator}`);
    if (params.document.producer) parts.push(`producer: ${params.document.producer}`);
    for (const [k, v] of Object.entries(params.document.properties ?? {})) {
      if (AUTHORITATIVE_DOC_KEYS.test(k.trim())) {
        parts.push(`${k}: ${v}`);
      }
    }
    if (parts.length > 0) {
      buckets.push({
        source: 'Document Creator / Producer Headers',
        text: parts.join('\n').slice(0, 20_000),
        sensitive: true,
      });
    }
  }

  // 8. Code: ONLY comment lines (for explicit AI attribution comments)
  if (params.file.category === 'code' && params.codeText) {
    const comments = extractCodeCommentLines(params.codeText);
    if (comments) {
      buckets.push({
        source: 'Source Code Attribution Comments',
        text: comments,
        sensitive: false,
      });
    }
  }

  // 9. Archive entry paths (ONLY for ML weight files like .safetensors/.gguf/.ckpt)
  if (params.file.category === 'archive' && params.archiveReport) {
    const entryNames = params.archiveReport.entries
      .slice(0, 400)
      .map((e) => e.path)
      .join('\n');
    if (entryNames) {
      buckets.push({
        source: 'Archive Entry Filenames',
        text: entryNames.slice(0, 30_000),
      });
    }
  }

  // 10. Binary headers/imports (ONLY for ML runtime artifacts)
  if (params.file.category === 'binary' && params.binaryReport) {
    const binParts = [
      params.binaryReport.versionDetail,
      ...params.binaryReport.importsSample,
    ].filter(Boolean);
    if (binParts.length > 0) {
      buckets.push({
        source: 'Binary Headers / Imports',
        text: binParts.join('\n').slice(0, 20_000),
      });
    }
  }

  return buckets;
}

export function detectAiGeneratedContent(params: {
  file: FileInfoMetadata;
  image: ImageMetadata | null;
  video: VideoMetadata | null;
  audio: AudioMetadata | null;
  document: DocumentMetadata | null;
  gps: GpsMetadata | null;
  rawExifTool: Record<string, string | number | boolean | null> | null;
  xmpPacketXml: string | null;
  forensics: ForensicsReport | null;
  integrityReport: IntegrityReport | null;
  codeReport: CodeAnalysisReport | null;
  binaryReport: BinaryAnalysisReport | null;
  archiveReport: ArchiveAnalysisReport | null;
  extendedFormat: ExtendedFormatReport | null;
  sampleBuffer?: Buffer | null;
  c2paVerification?: C2paVerificationResult | null;
  imageClassifier?: ImageClassifierOutput | null;
  videoClassifier?: VideoClassifierOutput | null;
  pixelAnalysis?: PixelAnalysisReport | null;
  videoForensics?: VideoForensicsReport | null;
  audioForensics?: AudioForensicsReport | null;
  documentForensics?: DocumentForensicsExtended | null;
}): AiDetectionReport {
  const {
    file,
    image,
    video,
    audio,
    document,
    gps,
    rawExifTool,
    xmpPacketXml,
    forensics,
    integrityReport,
    codeReport,
    binaryReport,
    archiveReport,
    sampleBuffer,
  } = params;

  const codeText = file.category === 'code' && sampleBuffer ? sampleBuffer.toString('utf8') : '';

  const signals: AiDetectionSignal[] = [];
  let detectedTool: string | null = null;
  let detectedFamily: string | null = null;

  const buckets = collectAuthoritativeBuckets({
    file,
    image,
    video,
    audio,
    document,
    rawExifTool,
    xmpPacketXml,
    forensics,
    integrityReport,
    binaryReport,
    archiveReport,
    codeText,
  });

  // 1. Scan authoritative buckets ONLY against AI tool & provenance signature catalog
  const matchedIds = new Set<string>();
  for (const sig of AI_TOOL_SIGNATURES) {
    if (!sig.categories.includes(file.category) && file.category !== 'generic') continue;
    for (const bucket of buckets) {
      if (sig.pattern.test(bucket.text)) {
        if (matchedIds.has(sig.id)) break;
        matchedIds.add(sig.id);
        signals.push({
          id: `sig-${sig.id}`,
          label: sig.name,
          direction: 'ai',
          category: sig.id.startsWith('iptc-') || sig.id === 'synthid-marker' ? 'provenance' : 'generator_tag',
          strength: sig.strength,
          weight: sig.weight,
          requiresCorroboration: sig.requiresCorroboration,
          detail: `${sig.note} Found in ${bucket.source}.`,
          source: bucket.source,
          sensitive: bucket.sensitive,
        });
        if (!sig.requiresCorroboration && !detectedTool && sig.family !== 'IPTC / C2PA') {
          detectedTool = sig.name;
          detectedFamily = sig.family;
        }
        break;
      }
    }
  }

  // 2. Check C2PA manifests explicitly (both binary scan and ExifTool CBOR/JUMBF tags)
  //    and respect cryptographic verification status.
  const exifC2pa = extractC2paFromExifTool(rawExifTool);
  const c2paPresent = Boolean(integrityReport?.c2pa?.present || exifC2pa.present);
  let c2paStatus: 'none' | 'present_unverified' | 'verified' = 'none';
  if (c2paPresent) {
    const isVerified = Boolean(
      integrityReport?.c2pa?.verified &&
        integrityReport?.c2pa?.trustedIssuer &&
        integrityReport?.c2pa?.hashesMatch
    );
    c2paStatus = isVerified ? 'verified' : 'present_unverified';

    const combinedGenerators = [
      integrityReport?.c2pa?.claimGenerator ?? '',
      ...exifC2pa.softwareAgents,
      ...exifC2pa.claimGenerators,
    ]
      .map((s) => s.trim())
      .filter(Boolean);
    const primaryGenerator = combinedGenerators[0] ?? '';

    const allActions = [
      ...(integrityReport?.c2pa?.actionsDetected ?? []),
      ...exifC2pa.actions,
    ];
    const hasCreatedAction = allActions.some((a) => /c2pa\.created/i.test(a));
    const hasTrainedSourceType = exifC2pa.digitalSourceTypes.some((t) =>
      /trainedAlgorithmicMedia|compositeWithTrainedAlgorithmicMedia/i.test(t)
    );
    const hasAlgorithmicSourceType = exifC2pa.digitalSourceTypes.some((t) =>
      /algorithmicMedia|compositeSynthetic/i.test(t)
    );
    const hasAiJumbfLabel = exifC2pa.jumbfLabels.some((l) => /ai\.fal\.info/i.test(l));
    const matchedAiGenerator = combinedGenerators.find((g) => KNOWN_AI_CLAIM_PATTERN.test(g)) ?? '';
    const isAiClaim =
      hasTrainedSourceType ||
      hasAlgorithmicSourceType ||
      Boolean(matchedAiGenerator) ||
      hasAiJumbfLabel;
    const isCameraClaim = !isAiClaim && KNOWN_CAMERA_CLAIM_PATTERN.test(primaryGenerator);

    if (isAiClaim) {
      const toolDisplay = matchedAiGenerator || (hasAiJumbfLabel ? 'fal.ai' : primaryGenerator) || null;
      const evidenceSummaryParts: string[] = [];
      if (hasCreatedAction && hasTrainedSourceType) {
        evidenceSummaryParts.push('c2pa.created with trainedAlgorithmicMedia');
      } else if (hasTrainedSourceType) {
        evidenceSummaryParts.push('ActionsDigitalSourceType: trainedAlgorithmicMedia');
      } else if (hasAlgorithmicSourceType) {
        evidenceSummaryParts.push('ActionsDigitalSourceType: algorithmicMedia');
      }
      if (matchedAiGenerator) {
        evidenceSummaryParts.push(`generator/agent: ${matchedAiGenerator}`);
      }
      if (hasAiJumbfLabel) {
        evidenceSummaryParts.push('JUMBF label: ai.fal.info');
      }

      signals.push({
        id: 'c2pa-ai-generator',
        label: isVerified
          ? 'C2PA Content Credentials (AI Generator, verified)'
          : 'declared in C2PA manifest, signature not verified',
        direction: 'ai',
        category: 'provenance',
        strength: 'strong',
        weight: 60,
        detail: isVerified
          ? `Verified C2PA manifest declares AI generation (${evidenceSummaryParts.join('; ')}).`
          : `Declared in C2PA manifest, signature not verified (${evidenceSummaryParts.join('; ')}). Cryptographic signature, trusted issuer, and asset hashes were not verified locally.`,
        source: exifC2pa.present ? 'C2PA Manifest (CBOR / JUMBF)' : 'C2PA claim_generator',
        sensitive: true,
      });
      if (!detectedTool && toolDisplay) {
        detectedTool = toolDisplay;
        detectedFamily = isVerified ? 'C2PA Verified Claim' : 'C2PA Claim (Unverified)';
      } else if (!detectedTool && hasTrainedSourceType) {
        detectedTool = 'C2PA trainedAlgorithmicMedia';
        detectedFamily = isVerified ? 'C2PA Verified Claim' : 'C2PA Claim (Unverified)';
      }
    } else if (isCameraClaim) {
      signals.push({
        id: 'c2pa-camera-generator',
        label: isVerified
          ? 'C2PA Content Credentials (Camera, verified)'
          : 'C2PA present, not verified (Camera claim)',
        direction: 'human',
        category: 'provenance',
        strength: isVerified ? 'strong' : 'weak',
        weight: isVerified ? 40 : 10,
        detail: isVerified
          ? `Cryptographically verified C2PA claim_generator from trusted camera issuer (${primaryGenerator}).`
          : `C2PA present, not verified — claim_generator references camera hardware (${primaryGenerator}), but signature, trusted issuer, and asset hashes could not be verified locally.`,
        source: exifC2pa.present ? 'C2PA Manifest (CBOR / JUMBF)' : 'C2PA claim_generator',
        sensitive: true,
      });
    } else {
      signals.push({
        id: 'c2pa-present-neutral',
        label: 'C2PA present, not verified',
        direction: 'neutral',
        category: 'provenance',
        strength: 'weak',
        weight: 0,
        detail: 'Content Credentials manifest exists with no AI declaration, and its signature chain was not verified locally.',
        source: exifC2pa.present ? 'C2PA Manifest (CBOR / JUMBF)' : 'C2PA Manifest',
      });
    }
  }

  // 3. Category-specific advisory camera signals & neutral informational notes
  // NOTE: Neither missing EXIF nor diffusion-native dimensions EVER contribute to AI scoring.
  // NOTE: Unverified camera EXIF/MakerNote/lens/GPS NEVER prove origin or camera capture.
  if (file.category === 'image' && image) {
    const dims = image.width && image.height ? `${image.width}x${image.height}` : null;
    if (dims && DIFFUSION_NATIVE_DIMS.has(dims)) {
      signals.push({
        id: 'img-diffusion-dims',
        label: 'Common square/standard canvas dimensions (informational)',
        direction: 'neutral',
        category: 'structure',
        strength: 'weak',
        weight: 0,
        detail: `Resolution ${image.width} × ${image.height} is used by both real cameras/crops/social media and generative models. Not scored.`,
        source: 'Image Header',
      });
    }

    const hasCameraMakeModel = Boolean(image.exif?.make && image.exif?.model);
    const hasCameraExposure = Boolean(
      image.exif?.iso || image.exif?.shutterSpeed || image.exif?.aperture || image.exif?.focalLength
    );
    const hasMakerNote = Boolean(image.exif?.makerNotePresent);
    const hasLens = Boolean(image.exif?.lensModel || image.exif?.lensMake);
    const hasSerial = Boolean(image.exif?.bodySerialNumber || image.exif?.lensSerialNumber);

    if (hasCameraMakeModel && hasCameraExposure) {
      signals.push({
        id: 'img-camera-hardware',
        label: 'Camera make, model & exposure EXIF (unverified)',
        direction: 'human',
        category: 'hardware',
        strength: 'weak',
        weight: 12,
        detail: 'Advisory only: camera EXIF parameters are present, but EXIF can be copied onto any file or forged.',
        source: 'EXIF IFD0 / ExifIFD',
        sensitive: true,
      });
    } else if (hasCameraMakeModel) {
      signals.push({
        id: 'img-camera-make',
        label: 'Camera make/model tag present (unverified)',
        direction: 'human',
        category: 'hardware',
        strength: 'weak',
        weight: 8,
        detail: 'Advisory only: hardware identifier is present without full exposure triad and can be copied/forged.',
        source: 'EXIF IFD0',
        sensitive: true,
      });
    }

    if (hasMakerNote) {
      signals.push({
        id: 'img-makernote',
        label: 'Proprietary camera MakerNote present (unverified)',
        direction: 'human',
        category: 'hardware',
        strength: 'weak',
        weight: 10,
        detail: 'Advisory only: MakerNote blocks are typically written by cameras, but can be transplanted between files.',
        source: 'EXIF MakerNote',
      });
    }

    if (hasLens || hasSerial) {
      signals.push({
        id: 'img-lens-serial',
        label: 'Lens or hardware serial metadata (unverified)',
        direction: 'human',
        category: 'hardware',
        strength: 'weak',
        weight: 6,
        detail: 'Advisory only: optics or serial metadata is present, but can be copied or forged and does not prove origin.',
        source: 'EXIF Hardware',
        sensitive: true,
      });
    }

    if (gps) {
      signals.push({
        id: 'img-gps-present',
        label: 'Embedded capture GPS coordinates (unverified)',
        direction: 'human',
        category: 'metadata',
        strength: 'weak',
        weight: 6,
        detail: 'Advisory only: GPS coordinates are present, but can be added or spoofed easily.',
        source: 'EXIF GPS',
        sensitive: true,
      });
    }

    // Missing EXIF is strictly NEUTRAL — never pushes toward AI
    if (!hasCameraMakeModel && !hasCameraExposure && !hasMakerNote && !gps) {
      signals.push({
        id: 'img-no-camera-meta',
        label: 'No camera sensor or capture EXIF',
        direction: 'neutral',
        category: 'metadata',
        strength: 'weak',
        weight: 0,
        detail:
          'No camera make, lens, exposure, or MakerNote metadata found. Expected for screenshots, WhatsApp, social-media shares, and stripped photos — not scored as an AI indicator.',
        source: 'EXIF Absence Check',
      });
    }

    if (forensics?.png?.neighborCorrelation) {
      const avgCorr =
        (forensics.png.neighborCorrelation.horizontalR +
          forensics.png.neighborCorrelation.horizontalG +
          forensics.png.neighborCorrelation.horizontalB) /
        3;
      if (avgCorr > 0.985) {
        signals.push({
          id: 'img-ultra-smooth-corr',
          label: 'Very high neighbor-pixel correlation',
          direction: 'neutral',
          category: 'structure',
          strength: 'weak',
          weight: 0,
          detail: `Horizontal RGB correlation is ${avgCorr.toFixed(3)} — smooth gradients occur in clean graphics, renders, and AI art alike. Not scored.`,
          source: 'PNG Pixel Stats',
        });
      }
    }
  } else if (file.category === 'video' && video) {
    if (video.deviceMake || video.deviceModel) {
      signals.push({
        id: 'vid-camera-device',
        label: 'Recording device metadata present (unverified)',
        direction: 'human',
        category: 'hardware',
        strength: 'weak',
        weight: 10,
        detail: 'Advisory only: container records device identifiers, which can be copied or forged.',
        source: 'QuickTime / MP4 Tags',
        sensitive: true,
      });
    }
    if (gps) {
      signals.push({
        id: 'vid-gps-present',
        label: 'Video GPS coordinates present (unverified)',
        direction: 'human',
        category: 'metadata',
        strength: 'weak',
        weight: 6,
        detail: 'Advisory only: location coordinates are embedded in the video container and can be spoofed.',
        source: 'Video GPS',
        sensitive: true,
      });
    }
    if (video.width && video.height && DIFFUSION_NATIVE_DIMS.has(`${video.width}x${video.height}`)) {
      signals.push({
        id: 'vid-diffusion-dims',
        label: 'Standard canvas dimensions (informational)',
        direction: 'neutral',
        category: 'structure',
        strength: 'weak',
        weight: 0,
        detail: `Video frame ${video.width} × ${video.height} occurs in both normal exports/crops and generative video outputs. Not scored.`,
        source: 'Video Stream Header',
      });
    }
    if (!video.deviceMake && !video.deviceModel && video.encoder && /lavf|ffmpeg/i.test(video.encoder)) {
      signals.push({
        id: 'vid-lavf-no-device',
        label: 'Generic encoder (Lavf/FFmpeg) with no device tags',
        direction: 'neutral',
        category: 'structure',
        strength: 'weak',
        weight: 0,
        detail: 'FFmpeg/Lavf is used by both ordinary web exporters and AI video pipelines. Not scored.',
        source: 'Container Encoder',
      });
    }
  } else if (file.category === 'audio' && audio) {
    if (
      audio.channels === 1 &&
      (audio.sampleRateHz === 22050 || audio.sampleRateHz === 24000) &&
      !audio.artist &&
      !audio.album
    ) {
      signals.push({
        id: 'aud-tts-profile',
        label: 'Mono 22.05/24 kHz export profile (informational)',
        direction: 'neutral',
        category: 'structure',
        strength: 'weak',
        weight: 0,
        detail: `Mono ${audio.sampleRateHz} Hz audio with no release tags occurs in voice memos, podcasts, and TTS exports alike. Not scored.`,
        source: 'Audio Stream Header',
      });
    }
    if (audio.artist && audio.album && audio.year && matchedIds.size === 0) {
      signals.push({
        id: 'aud-release-tags',
        label: 'Release metadata tags present (unverified)',
        direction: 'human',
        category: 'metadata',
        strength: 'weak',
        weight: 8,
        detail: 'Advisory only: artist/album/year tags can be freely edited on any audio file.',
        source: 'ID3 / Vorbis Tags',
        sensitive: true,
      });
    }
  } else if (file.category === 'document' && document) {
    if (document.author && document.company && matchedIds.size === 0) {
      signals.push({
        id: 'doc-org-author',
        label: 'Author & organization metadata present (unverified)',
        direction: 'human',
        category: 'metadata',
        strength: 'weak',
        weight: 8,
        detail: 'Advisory only: document properties can be edited or templated freely.',
        source: 'Document Core Properties',
        sensitive: true,
      });
    }
    if (document.totalEditTimeMinutes !== null && document.totalEditTimeMinutes >= 15) {
      signals.push({
        id: 'doc-edit-time',
        label: 'Recorded editing time (unverified)',
        direction: 'human',
        category: 'metadata',
        strength: 'weak',
        weight: 8,
        detail: `Document properties record ${document.totalEditTimeMinutes} minutes of edit time (can be modified).`,
        source: 'OOXML / ODF Properties',
      });
    }
  } else if (file.category === 'code' && codeReport) {
    signals.push(...scanCodeForAiStylometry(codeText));
  }

  // 4. Informational-only scans (captions, descriptions, titles, keywords, comments, IPTC free text,
  //    document body text sample, and arbitrary raw file bytes). Strictly neutral / weight=0 so they
  //    are accurately visible WITHOUT creating false-positive AI provenance verdicts.
  signals.push(
    ...collectInformationalFreeTextBuckets({
      file,
      image,
      document,
      rawExifTool,
      xmpPacketXml,
      sampleBuffer,
    })
  );

  // Sync c2paStatus with real cryptographic verification when available
  const effectiveC2paStatus: 'none' | 'present_unverified' | 'verified' =
    params.c2paVerification?.cryptoStatus === 'verified'
      ? 'verified'
      : params.c2paVerification?.present
        ? 'present_unverified'
        : c2paStatus;

  if (params.c2paVerification?.cryptoStatus === 'verified' && params.c2paVerification.isAiDeclared) {
    if (!signals.some((s) => s.id === 'c2pa-ai-generator')) {
      signals.unshift({
        id: 'c2pa-ai-generator',
        label: params.c2paVerification.claimGenerator
          ? `Verified C2PA AI manifest (${params.c2paVerification.claimGenerator})`
          : 'Verified C2PA AI-generated manifest',
        direction: 'ai',
        category: 'provenance',
        strength: 'strong',
        weight: 85,
        detail: params.c2paVerification.note,
        source: 'C2PA Verified Signature Chain',
        sensitive: true,
      });
    }
  } else if (params.c2paVerification?.cryptoStatus === 'verified' && params.c2paVerification.isCameraDeclared) {
    if (!signals.some((s) => s.id === 'c2pa-camera-generator')) {
      signals.push({
        id: 'c2pa-camera-generator',
        label: params.c2paVerification.claimGenerator
          ? `Verified C2PA camera manifest (${params.c2paVerification.claimGenerator})`
          : 'Verified C2PA camera manifest',
        direction: 'human',
        category: 'provenance',
        strength: 'strong',
        weight: 50,
        detail: params.c2paVerification.note,
        source: 'C2PA Verified Signature Chain',
        sensitive: true,
      });
    }
  }

  const classifierRan =
    (file.category === 'image' && params.imageClassifier?.status === 'ok') ||
    (file.category === 'video' && params.videoClassifier?.status === 'ok');
  const watermarkChecked =
    file.category === 'image' &&
    params.imageClassifier?.watermark &&
    params.imageClassifier.watermark.status !== 'not_checked';

  const onlineC2paChecked = Boolean(params.c2paVerification?.onlineChecksEnabled);
  const checkedItems: string[] = [
    'Authoritative EXIF/XMP Software, CreatorTool & DigitalSourceType tags',
    'IPTC DigitalSourceType URI / controlled vocabulary',
    'PNG tEXt / iTXt / zTXt parameters, prompt & workflow chunks',
    onlineC2paChecked
      ? 'Cryptographic C2PA signature, asset hash binding & official trust-list validation + online OCSP/remote manifests (@contentauth/c2pa-node)'
      : 'Cryptographic C2PA signature, asset hash binding & official trust-list validation (@contentauth/c2pa-node, offline)',
    'Container encoder tags (video/audio/document producer & creator)',
    'Image captions, descriptions, titles, keywords, comments & IPTC free text (informational only — not scored)',
    'Document body text sample & bounded raw file-byte sample for generator names (informational only — not scored)',
    'Camera EXIF / MakerNote / lens / GPS presence (advisory only)',
  ];
  if (classifierRan) {
    checkedItems.push(
      file.category === 'video'
        ? `Local ONNX visual classifier on ${params.videoClassifier?.framesAnalyzed ?? 0} sampled video frame(s) (per-frame stats)`
        : `Local ONNX visual classifier (${params.imageClassifier?.modelName ?? 'ViT-S'} — ${params.imageClassifier?.samplingMode ?? '384x384'})`
    );
  }
  if (watermarkChecked) {
    checkedItems.push(`Public Adobe Trustmark invisible watermark (${params.imageClassifier?.watermark.decoder}, local offline decoder)`);
  }

  if (params.videoForensics?.status === 'ok' || params.videoForensics?.status === 'partial') {
    checkedItems.push(
      `Adaptive multi-frame video forensics (${params.videoForensics.framesAnalyzed} frames, ${params.videoForensics.sceneChangesDetected} scene cut(s), temporal & A/V sync)`
    );
  }
  if (params.audioForensics?.status === 'ok') {
    checkedItems.push(
      `Multi-segment audio spectral & codec forensics (${params.audioForensics.segmentsAnalyzed} segments at ${params.audioForensics.sampleRateAnalyzedHz / 1000} kHz)`
    );
  }
  if (params.documentForensics && params.documentForensics.embeddedImagesScanned > 0) {
    checkedItems.push(
      `Embedded document image scanning (${params.documentForensics.embeddedImagesScanned}/${params.documentForensics.embeddedImagesFound} images checked for C2PA & pixel/ONNX signals)`
    );
  }

  const notCheckedItems: string[] = [
    "Proprietary closed-source invisible watermarks (Google DeepMind has not released a public local decoder for SynthID images, video, or audio; check manually via Google's official SynthID Detector web tool)",
  ];
  if (!onlineC2paChecked) {
    notCheckedItems.push(
      'External online C2PA OCSP revocation lookups or remote manifests (disabled by default for privacy — enable via C2PA_ONLINE_VERIFY=true or the upload toggle)'
    );
  }
  if (!watermarkChecked && file.category !== 'code' && file.category !== 'document') {
    const wmNote = params.imageClassifier?.watermark?.note;
    notCheckedItems.push(
      wmNote
        ? `Public Adobe Trustmark invisible watermark (${wmNote})`
        : 'Public Adobe Trustmark invisible watermark (not run for this file)'
    );
  }
  if (file.category === 'audio') {
    notCheckedItems.push('Neural synthetic speech, voice-cloning, and AI music classification (no validated local audio deepfake model bundled — spectral & metadata forensics only)');
  } else if (file.category === 'code' || file.category === 'document') {
    notCheckedItems.push('Statistical AI text or source-code classification (intentionally disabled because text detectors are unreliable and biased)');
  } else if (!classifierRan) {
    const reason =
      params.imageClassifier?.note ||
      params.videoClassifier?.note ||
      'Local ONNX classifier is disabled (set PIXEL_DETECTOR=onnx to enable offline neural classification)';
    notCheckedItems.push(`Neural image/frame classification (${reason})`);
  }

  const baseReport = scoreAndBuildAiReport({
    signals,
    detectedTool,
    detectedFamily,
    category: file.category,
    c2paStatus: effectiveC2paStatus,
    checkedItems,
    notCheckedItems,
    analyzedScope:
      file.category === 'code'
        ? `${codeReport?.language ?? 'Source code'} (explicit comment attribution + informational text scan)`
        : `${file.category.toUpperCase()} (authoritative provenance + C2PA crypto + content analysis + informational text/byte scan)`,
  });

  const layers = buildLayeredVerdict({
    category: file.category,
    baseReport,
    c2paVerification: params.c2paVerification,
    imageClassifier: params.imageClassifier,
    videoClassifier: params.videoClassifier,
    pixelAnalysis: params.pixelAnalysis,
    integrityReport,
    videoForensics: params.videoForensics,
    audioForensics: params.audioForensics,
    documentForensics: params.documentForensics,
  });

  return {
    ...baseReport,
    // Single authoritative verdict derived directly from layers.finalVerdict
    verdict: layers.finalVerdict,
    verdictLabel: layers.finalVerdictLabel,
    confidence: layers.confidence,
    // Labelled metadata-layer (Layer A) sub-result preserved separately
    metadataVerdict: baseReport.verdict as AiDetectionReport['metadataVerdict'],
    metadataVerdictLabel: baseReport.verdictLabel,
    metadataConfidence: baseReport.confidence,
    layers,
  };
}
