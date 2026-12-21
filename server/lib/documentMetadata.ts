import AdmZip, { type IZipEntry } from 'adm-zip';
import { XMLParser } from 'fast-xml-parser';
import fs from 'node:fs/promises';
import { PDFDocument } from 'pdf-lib';
import type { DocumentMetadata } from '../../src/types/metadata';
import { config } from '../config';

const xmlParser = new XMLParser({
  ignoreAttributes: false,
  removeNSPrefix: true,
  trimValues: true,
  parseTagValue: false,
});

export interface ZipSafetyCheck {
  safe: boolean;
  reason?: string;
}

/**
 * Protects against zip bombs before decompressing OOXML / OpenDocument archives.
 */
export function verifyZipSafety(entries: IZipEntry[]): ZipSafetyCheck {
  const maxOfficeEntries = Math.min(config.zipLimits.maxEntries, 2500);
  if (entries.length > maxOfficeEntries) {
    return {
      safe: false,
      reason: `Archive contains too many entries (${entries.length} > ${maxOfficeEntries}).`,
    };
  }

  let totalUncompressed = 0;
  for (const entry of entries) {
    const uncompressed = entry.header.size;
    const compressed = Math.max(1, entry.header.compressedSize);
    totalUncompressed += uncompressed;

    if (totalUncompressed > config.zipLimits.maxTotalUncompressedBytes) {
      return {
        safe: false,
        reason: 'Archive uncompressed size exceeds safety limit (possible zip bomb).',
      };
    }

    if (uncompressed > 100_000 && uncompressed / compressed > config.zipLimits.maxCompressionRatio) {
      return {
        safe: false,
        reason: `Suspicious compression ratio detected on "${entry.entryName}" (${Math.round(uncompressed / compressed)}:1).`,
      };
    }
  }

  return { safe: true };
}

function asString(val: unknown): string | null {
  if (val === null || val === undefined) return null;
  if (typeof val === 'string') {
    const trimmed = val.trim();
    return trimmed.length > 0 ? trimmed.slice(0, 600) : null;
  }
  if (typeof val === 'number' || typeof val === 'boolean') return String(val);
  if (typeof val === 'object' && '#text' in (val as Record<string, unknown>)) {
    return asString((val as Record<string, unknown>)['#text']);
  }
  return null;
}

export interface PdfValidationInfo {
  loaded: boolean;
  hasEof: boolean;
  hasXref: boolean;
  error: string | null;
}

async function extractPdfMetadata(filePath: string): Promise<{
  document: DocumentMetadata;
  xmpPacketXml: string | null;
  pdfValidation: PdfValidationInfo;
}> {
  const buf = await fs.readFile(filePath);
  const rawLatin = buf.toString('latin1');
  const versionMatch = rawLatin.slice(0, 16).match(/%PDF-(\d+\.\d+)/);
  const pdfVersion = versionMatch ? versionMatch[1] : null;

  const hasEncrypt = /\/Encrypt\s+\d+\s+\d+\s+R\b|\/Encrypt\s*<</.test(rawLatin);
  const hasJavaScript = /\/JavaScript\b|\/JS\s*[<(]/.test(rawLatin);
  const hasAttachments = /\/EmbeddedFiles\b|\/Filespec\b/.test(rawLatin);
  const objMatches = rawLatin.match(/\b\d+\s+\d+\s+obj\b/g);
  const objectCount = objMatches ? objMatches.length : null;

  // Embedded font names
  const fontSet = new Set<string>();
  const fontRegex = /\/BaseFont\s*\/([A-Za-z0-9+_.-]+)/g;
  let fontMatch: RegExpExecArray | null;
  while ((fontMatch = fontRegex.exec(rawLatin)) !== null && fontSet.size < 30) {
    fontSet.add(fontMatch[1]);
  }

  // Attachment file names
  const attachmentSet = new Set<string>();
  const attachRegex = /\/(?:UF|F)\s*\(([^)]{1,120})\)/g;
  let attachMatch: RegExpExecArray | null;
  while ((attachMatch = attachRegex.exec(rawLatin)) !== null && attachmentSet.size < 20) {
    if (attachMatch[1].includes('.')) attachmentSet.add(attachMatch[1]);
  }

  // Embedded XMP XML
  let xmpPacketXml: string | null = null;
  const xmpStart = rawLatin.indexOf('<x:xmpmeta');
  if (xmpStart !== -1) {
    const xmpEnd = rawLatin.indexOf('</x:xmpmeta>', xmpStart);
    if (xmpEnd !== -1) {
      xmpPacketXml = buf.subarray(xmpStart, xmpEnd + '</x:xmpmeta>'.length).toString('utf8').slice(0, 60_000);
    }
  }

  let title: string | null = null;
  let author: string | null = null;
  let subject: string | null = null;
  let keywords: string | null = null;
  let creator: string | null = null;
  let producer: string | null = null;
  let creationDate: string | null = null;
  let modificationDate: string | null = null;
  let pageCount: number | null = null;

  const hasEof = /%%EOF\s*$/.test(rawLatin.slice(-2048)) || rawLatin.includes('%%EOF');
  const hasXref = /\bxref\b/.test(rawLatin) || /\/Type\s*\/XRef\b/.test(rawLatin);
  let pdfLoaded = false;
  let pdfLoadError: string | null = null;

  try {
    const pdfDoc = await PDFDocument.load(buf, {
      ignoreEncryption: true,
      updateMetadata: false,
    });
    pdfLoaded = true;
    pageCount = pdfDoc.getPageCount();
    title = asString(pdfDoc.getTitle());
    author = asString(pdfDoc.getAuthor());
    subject = asString(pdfDoc.getSubject());
    keywords = asString(pdfDoc.getKeywords());
    creator = asString(pdfDoc.getCreator());
    producer = asString(pdfDoc.getProducer());
    const created = pdfDoc.getCreationDate();
    const modified = pdfDoc.getModificationDate();
    creationDate = created && !Number.isNaN(created.getTime()) ? created.toISOString() : null;
    modificationDate = modified && !Number.isNaN(modified.getTime()) ? modified.toISOString() : null;
  } catch (err: unknown) {
    pdfLoaded = false;
    pdfLoadError = err instanceof Error ? err.message : 'PDF parser failed to load document structure.';
    // Fall back to regex inspection of Info dictionary for heavily damaged/encrypted PDFs
    const matchInfo = (key: string): string | null => {
      const m = rawLatin.match(new RegExp(`\\/${key}\\s*\\(([^)]{1,240})\\)`));
      return m ? m[1].trim() : null;
    };
    title = matchInfo('Title');
    author = matchInfo('Author');
    creator = matchInfo('Creator');
    producer = matchInfo('Producer');
    creationDate = matchInfo('CreationDate');
    modificationDate = matchInfo('ModDate');
  }

  const properties: Record<string, string> = {};
  if (pdfVersion) properties.pdfVersion = pdfVersion;
  if (title) properties.title = title;
  if (author) properties.author = author;
  if (creator) properties.creator = creator;
  if (producer) properties.producer = producer;
  if (subject) properties.subject = subject;
  if (keywords) properties.keywords = keywords;

  return {
    document: {
      docType: 'pdf',
      title,
      author,
      subject,
      keywords,
      creator,
      producer,
      lastModifiedBy: null,
      company: null,
      template: null,
      revision: null,
      totalEditTimeMinutes: null,
      creationDate,
      creationDateRaw: creationDate,
      modificationDate,
      modificationDateRaw: modificationDate,
      pageCount,
      wordCount: null,
      slideCount: null,
      sheetCount: null,
      pdfVersion,
      encrypted: hasEncrypt,
      hasJavaScript,
      hasAttachments,
      attachmentNames: Array.from(attachmentSet),
      embeddedFonts: Array.from(fontSet),
      objectCount,
      hasTrackedChanges: null,
      hasComments: null,
      commentCount: null,
      hasMacros: null,
      properties: Object.keys(properties).length > 0 ? properties : null,
    },
    xmpPacketXml,
    pdfValidation: {
      loaded: pdfLoaded,
      hasEof,
      hasXref,
      error: pdfLoadError,
    },
  };
}

function readSafeXml(zip: AdmZip, entryName: string): Record<string, unknown> | null {
  const entry = zip.getEntry(entryName);
  if (!entry || entry.header.size > config.zipLimits.maxSingleXmlBytes) return null;
  try {
    const raw = entry.getData().toString('utf8');
    return xmlParser.parse(raw) as Record<string, unknown>;
  } catch {
    return null;
  }
}

function extractOoxmlMetadata(
  filePath: string,
  docType: 'docx' | 'xlsx' | 'pptx'
): DocumentMetadata {
  const zip = new AdmZip(filePath);
  const entries = zip.getEntries();
  const safety = verifyZipSafety(entries);
  if (!safety.safe) {
    throw new Error(safety.reason || 'Document archive failed safety checks.');
  }

  const entryNames = entries.map((e) => e.entryName);
  const coreParsed = readSafeXml(zip, 'docProps/core.xml');
  const appParsed = readSafeXml(zip, 'docProps/app.xml');
  const core = (coreParsed?.coreProperties ?? {}) as Record<string, unknown>;
  const app = (appParsed?.Properties ?? {}) as Record<string, unknown>;

  const hasMacros = entryNames.some((n) => /vbaProject\.bin/i.test(n));
  const commentEntries = entryNames.filter((n) => /comments\d*\.xml$/i.test(n));
  let commentCount: number | null = null;
  if (commentEntries.length > 0) {
    let total = 0;
    for (const cName of commentEntries) {
      const cEntry = zip.getEntry(cName);
      if (cEntry && cEntry.header.size < config.zipLimits.maxSingleXmlBytes) {
        const xml = cEntry.getData().toString('utf8');
        total += (xml.match(/<w:comment\s|<comment\s|<p:cm>/g) ?? []).length;
      }
    }
    commentCount = total;
  }

  // Tracked changes check inside Word document XML
  let hasTrackedChanges = false;
  if (docType === 'docx') {
    const docEntry = zip.getEntry('word/document.xml');
    if (docEntry && docEntry.header.size < config.zipLimits.maxSingleXmlBytes) {
      const docXml = docEntry.getData().toString('utf8');
      hasTrackedChanges = /<w:ins\b|<w:del\b|<w:trackRevisions\b/.test(docXml);
    }
  }

  const editTimeRaw = asString(app.TotalTime);
  const totalEditTimeMinutes =
    editTimeRaw && /^\d+$/.test(editTimeRaw) ? Number.parseInt(editTimeRaw, 10) : null;

  const properties: Record<string, string> = {};
  for (const [k, v] of Object.entries({ ...core, ...app })) {
    const s = asString(v);
    if (s && !k.startsWith('@_')) properties[k] = s;
  }

  return {
    docType,
    title: asString(core.title),
    author: asString(core.creator),
    subject: asString(core.subject),
    keywords: asString(core.keywords),
    creator: asString(app.Application),
    producer: asString(app.AppVersion ? `${asString(app.Application) ?? 'Office'} ${asString(app.AppVersion)}` : app.Application),
    lastModifiedBy: asString(core.lastModifiedBy),
    company: asString(app.Company),
    template: asString(app.Template),
    revision: asString(core.revision),
    totalEditTimeMinutes,
    creationDate: asString(core.created),
    creationDateRaw: asString(core.created),
    modificationDate: asString(core.modified),
    modificationDateRaw: asString(core.modified),
    pageCount: asString(app.Pages) ? Number.parseInt(asString(app.Pages)!, 10) || null : null,
    wordCount: asString(app.Words) ? Number.parseInt(asString(app.Words)!, 10) || null : null,
    slideCount: asString(app.Slides) ? Number.parseInt(asString(app.Slides)!, 10) || null : null,
    sheetCount:
      docType === 'xlsx'
        ? entryNames.filter((n) => /^xl\/worksheets\/sheet\d+\.xml$/i.test(n)).length || null
        : null,
    pdfVersion: null,
    encrypted: false,
    hasJavaScript: false,
    hasAttachments: entryNames.some((n) => /embeddings\//i.test(n)),
    attachmentNames: entryNames.filter((n) => /embeddings\//i.test(n)).slice(0, 20),
    embeddedFonts: entryNames.filter((n) => /fonts\//i.test(n)).slice(0, 20),
    objectCount: entries.length,
    hasTrackedChanges,
    hasComments: commentEntries.length > 0,
    commentCount,
    hasMacros,
    properties: Object.keys(properties).length > 0 ? properties : null,
  };
}

function extractOpenDocumentMetadata(
  filePath: string,
  docType: 'odt' | 'ods' | 'odp'
): DocumentMetadata {
  const zip = new AdmZip(filePath);
  const entries = zip.getEntries();
  const safety = verifyZipSafety(entries);
  if (!safety.safe) {
    throw new Error(safety.reason || 'Document archive failed safety checks.');
  }

  const parsed = readSafeXml(zip, 'meta.xml');
  const metaRoot = (parsed?.['document-meta'] ?? {}) as Record<string, unknown>;
  const meta = (metaRoot.meta ?? {}) as Record<string, unknown>;
  const stats = (meta['document-statistic'] ?? {}) as Record<string, unknown>;

  const properties: Record<string, string> = {};
  for (const [k, v] of Object.entries(meta)) {
    const s = asString(v);
    if (s && !k.startsWith('@_')) properties[k] = s;
  }

  return {
    docType,
    title: asString(meta.title),
    author: asString(meta['initial-creator']),
    subject: asString(meta.subject),
    keywords: asString(meta.keyword),
    creator: asString(meta.generator),
    producer: asString(meta.generator),
    lastModifiedBy: asString(meta.creator),
    company: null,
    template: asString((meta.template as Record<string, unknown> | undefined)?.['@_title']),
    revision: asString(meta['editing-cycles']),
    totalEditTimeMinutes: null,
    creationDate: asString(meta['creation-date']),
    creationDateRaw: asString(meta['creation-date']),
    modificationDate: asString(meta.date),
    modificationDateRaw: asString(meta.date),
    pageCount: asString(stats['@_page-count']) ? Number.parseInt(asString(stats['@_page-count'])!, 10) || null : null,
    wordCount: asString(stats['@_word-count']) ? Number.parseInt(asString(stats['@_word-count'])!, 10) || null : null,
    slideCount: null,
    sheetCount: asString(stats['@_table-count']) ? Number.parseInt(asString(stats['@_table-count'])!, 10) || null : null,
    pdfVersion: null,
    encrypted: false,
    hasJavaScript: false,
    hasAttachments: false,
    attachmentNames: [],
    embeddedFonts: [],
    objectCount: entries.length,
    hasTrackedChanges: null,
    hasComments: null,
    commentCount: null,
    hasMacros: false,
    properties: Object.keys(properties).length > 0 ? properties : null,
  };
}

export async function extractDocumentMetadata(
  filePath: string,
  docType: DocumentMetadata['docType']
): Promise<{ document: DocumentMetadata; xmpPacketXml: string | null; pdfValidation?: PdfValidationInfo }> {
  if (docType === 'pdf') {
    return extractPdfMetadata(filePath);
  }
  if (docType === 'docx' || docType === 'xlsx' || docType === 'pptx') {
    return { document: extractOoxmlMetadata(filePath, docType), xmpPacketXml: null };
  }
  return { document: extractOpenDocumentMetadata(filePath, docType), xmpPacketXml: null };
}
