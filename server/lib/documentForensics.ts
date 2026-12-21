import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import AdmZip from 'adm-zip';
import type {
  DocumentForensicsExtended,
  DocumentMetadata,
  EmbeddedImageScanResult,
} from '../../src/types/metadata';
import { config } from '../config';
import { verifyC2paFromBuffer } from './c2paVerifier';
import { verifyZipSafety } from './documentMetadata';
import { isTrustmarkAvailable, runOnnxImageClassifier } from './onnxClassifier';
import { BaselinePixelDetector } from './pixelDetector';

const execFileAsync = promisify(execFile);

const MAX_EMBEDDED_IMAGES = 6;
const MAX_SINGLE_EMBEDDED_IMAGE_BYTES = 6 * 1024 * 1024;

let cachedTesseractCheck: Promise<{ available: boolean; engine: string | null }> | null = null;

async function probeTesseract(): Promise<{ available: boolean; engine: string | null }> {
  if (!cachedTesseractCheck) {
    cachedTesseractCheck = execFileAsync('tesseract', ['--version'], { timeout: 2500 })
      .then(({ stdout }) => ({
        available: true,
        engine: stdout.split(/\r?\n/, 1)[0]?.trim().slice(0, 80) || 'tesseract',
      }))
      .catch(() => ({ available: false, engine: null }));
  }
  return cachedTesseractCheck;
}

function guessImageMime(name: string, buf: Buffer): string | null {
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (
    buf.length >= 8 &&
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47
  ) {
    return 'image/png';
  }
  if (buf.length >= 12 && buf.subarray(0, 4).toString('ascii') === 'RIFF' && buf.subarray(8, 12).toString('ascii') === 'WEBP') {
    return 'image/webp';
  }
  const ext = path.extname(name).toLowerCase();
  if (ext === '.jpg' || ext === '.jpeg') return 'image/jpeg';
  if (ext === '.png') return 'image/png';
  if (ext === '.webp') return 'image/webp';
  if (ext === '.gif') return 'image/gif';
  if (ext === '.bmp') return 'image/bmp';
  if (ext === '.tif' || ext === '.tiff') return 'image/tiff';
  return null;
}

/**
 * Safely scans embedded JPEG streams inside a PDF buffer (bounded count and size).
 */
function extractPdfEmbeddedJpegs(pdfBuf: Buffer): Array<{ name: string; mime: string; data: Buffer }> {
  const results: Array<{ name: string; mime: string; data: Buffer }> = [];
  let cursor = 0;
  let idx = 0;

  while (cursor < pdfBuf.length - 16 && results.length < MAX_EMBEDDED_IMAGES) {
    const start = pdfBuf.indexOf(Buffer.from([0xff, 0xd8, 0xff]), cursor);
    if (start === -1) break;
    const end = pdfBuf.indexOf(Buffer.from([0xff, 0xd9]), start + 3);
    if (end === -1) break;
    const len = end + 2 - start;
    if (len >= 2048 && len <= MAX_SINGLE_EMBEDDED_IMAGE_BYTES) {
      idx += 1;
      results.push({
        name: `pdf-embedded-${idx}.jpg`,
        mime: 'image/jpeg',
        data: Buffer.from(pdfBuf.subarray(start, end + 2)),
      });
    }
    cursor = end + 2;
  }

  return results;
}

export async function analyzeDocumentForensics(
  filePath: string,
  docMeta: DocumentMetadata,
  options?: { runOnnx?: boolean; c2paOnlineVerify?: boolean }
): Promise<DocumentForensicsExtended> {
  const ocrInfo = await probeTesseract();
  const extractedImages: Array<{ name: string; mime: string; data: Buffer }> = [];
  const externalLinks = new Set<string>();
  const commentAuthors = new Set<string>();
  const xmlAnomalies: string[] = [];
  let totalEmbeddedImagesFound = 0;
  let pdfImageFilterCounts: DocumentForensicsExtended['pdfImageFilterCounts'] | undefined;
  let extractedTextChars = 0;
  let extractedTextWords = 0;
  let textExtractionSource: 'ooxml_xml' | 'odf_xml' | 'not_extracted' = 'not_extracted';

  if (docMeta.docType === 'pdf') {
    const pdfBuf = await fs.readFile(filePath);
    const pdfJpegs = extractPdfEmbeddedJpegs(pdfBuf);
    totalEmbeddedImagesFound = pdfJpegs.length;
    extractedImages.push(...pdfJpegs);

    const latin = pdfBuf.subarray(0, Math.min(pdfBuf.length, 600_000)).toString('latin1');
    const imgObjMatches = latin.matchAll(/<<[^>]{0,600}\/Subtype\s*\/Image[^>]{0,600}>>/gs);
    const counts = { dctDecode: 0, flateDecode: 0, jpxDecode: 0, other: 0 };
    for (const m of imgObjMatches) {
      const dict = m[0];
      if (/\/DCTDecode\b/i.test(dict)) counts.dctDecode += 1;
      else if (/\/FlateDecode\b/i.test(dict)) counts.flateDecode += 1;
      else if (/\/JPXDecode\b/i.test(dict)) counts.jpxDecode += 1;
      else counts.other += 1;
    }
    pdfImageFilterCounts = counts;
    const totalPdfXObjs = counts.dctDecode + counts.flateDecode + counts.jpxDecode + counts.other;
    if (totalPdfXObjs > totalEmbeddedImagesFound) {
      totalEmbeddedImagesFound = totalPdfXObjs;
    }

    const uriMatches = latin.matchAll(/\/URI\s*\((https?:\/\/[^)]{3,160})\)/gi);
    for (const m of uriMatches) {
      externalLinks.add(m[1]);
      if (externalLinks.size >= 25) break;
    }
    if (docMeta.hasJavaScript) {
      xmlAnomalies.push('PDF contains JavaScript action objects (/JS or /JavaScript).');
    }
  } else {
    try {
      const zip = new AdmZip(filePath);
      const entries = zip.getEntries();
      const safety = verifyZipSafety(entries);
      if (!safety.safe) {
        xmlAnomalies.push(`Archive safety warning: ${safety.reason ?? 'zip limits exceeded'}`);
      } else {
        for (const entry of entries) {
          if (entry.isDirectory) continue;
          const entryName = entry.entryName;

          // Embedded media in OOXML (word/media, ppt/media, xl/media) or ODF (Pictures/)
          if (/(?:^(?:word|ppt|xl)\/media\/|^Pictures\/)/i.test(entryName)) {
            if (/\.(?:jpe?g|png|webp|gif|bmp|tiff?)$/i.test(entryName)) {
              totalEmbeddedImagesFound += 1;
              if (
                extractedImages.length < MAX_EMBEDDED_IMAGES &&
                entry.header.size >= 512 &&
                entry.header.size <= MAX_SINGLE_EMBEDDED_IMAGE_BYTES
              ) {
                try {
                  const data = entry.getData();
                  const mime = guessImageMime(entryName, data);
                  if (mime) {
                    extractedImages.push({ name: entryName, mime, data });
                  }
                } catch {
                  xmlAnomalies.push(`Failed to extract embedded image "${entryName}".`);
                }
              }
            }
          }

          // External relationships inside OOXML
          if (/\.rels$/i.test(entryName) && entry.header.size < config.zipLimits.maxSingleXmlBytes) {
            const relsXml = entry.getData().toString('utf8');
            const targetMatches = relsXml.matchAll(
              /<Relationship\b[^>]*?(?:TargetMode="External"[^>]*?Target="([^"]{3,180})"|Target="([^"]{3,180})"[^>]*?TargetMode="External")/gi
            );
            for (const m of targetMatches) {
              const targetUrl = m[1] || m[2];
              if (targetUrl) externalLinks.add(targetUrl);
              if (externalLinks.size >= 25) break;
            }
          }

          // Comment authors
          if (/comments\d*\.xml$/i.test(entryName) && entry.header.size < config.zipLimits.maxSingleXmlBytes) {
            const xml = entry.getData().toString('utf8');
            const authors = xml.matchAll(/w:author="([^"]{1,80})"/gi);
            for (const m of authors) {
              commentAuthors.add(m[1]);
              if (commentAuthors.size >= 20) break;
            }
          }

          // External template or remote data connection hints
          if (/settings\.xml$/i.test(entryName) && entry.header.size < config.zipLimits.maxSingleXmlBytes) {
            const xml = entry.getData().toString('utf8');
            if (/attachedTemplate/i.test(xml)) {
              xmlAnomalies.push('Document references an attached Word template.');
            }
          }

          // Bounded text-content stats from OOXML/ODF XML (structural counts only; never used for AI authorship)
          if (
            /(?:^word\/document\.xml$|^ppt\/slides\/slide\d+\.xml$|^xl\/sharedStrings\.xml$|^content\.xml$)/i.test(
              entryName
            ) &&
            entry.header.size < config.zipLimits.maxSingleXmlBytes &&
            extractedTextChars < 500_000
          ) {
            try {
              const xml = entry.getData().toString('utf8');
              const stripped = xml.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
              if (stripped.length > 0) {
                extractedTextChars += stripped.length;
                extractedTextWords += stripped.split(' ').filter(Boolean).length;
                textExtractionSource = /^content\.xml$/i.test(entryName) ? 'odf_xml' : 'ooxml_xml';
              }
            } catch {
              // ignore unreadable XML text segment
            }
          }
        }
      }
    } catch {
      xmlAnomalies.push('Document container could not be parsed as a valid ZIP/OOXML/ODF archive.');
    }
  }

  const baseline = new BaselinePixelDetector(6000);
  const embeddedResults: EmbeddedImageScanResult[] = [];
  const runOnnx = options?.runOnnx !== false;

  for (const item of extractedImages) {
    let c2paStatus: EmbeddedImageScanResult['c2paStatus'] = 'absent';
    let c2paClaimGenerator: string | null = null;
    let c2paIsAiDeclared = false;
    try {
      const c2pa = await verifyC2paFromBuffer(item.data, item.mime, {
        onlineVerify: Boolean(options?.c2paOnlineVerify),
      });
      c2paStatus = c2pa.cryptoStatus;
      c2paClaimGenerator = c2pa.claimGenerator;
      c2paIsAiDeclared = c2pa.isAiDeclared;
    } catch {
      c2paStatus = 'absent';
    }

    let pixelAnomalyScore: number | null = null;
    try {
      const px = await baseline.analyze(item.data, item.mime);
      pixelAnomalyScore = px.score;
    } catch {
      pixelAnomalyScore = null;
    }

    let classifierStatus: EmbeddedImageScanResult['classifierStatus'] = 'unavailable';
    let calibratedProbability: number | null = null;
    let band: EmbeddedImageScanResult['band'] = null;
    let watermarkStatus: EmbeddedImageScanResult['watermarkStatus'] = 'not_checked';
    let note = 'Scanned C2PA provenance and pixel editing/compression indicators.';

    if (runOnnx && ['image/jpeg', 'image/png', 'image/webp'].includes(item.mime)) {
      try {
        const cls = await runOnnxImageClassifier(item.data, {
          timeoutMs: 8000,
          checkWatermark: isTrustmarkAvailable(),
        });
        watermarkStatus = cls.watermark.status;
        if (cls.status === 'ok') {
          classifierStatus = 'ok';
          calibratedProbability = cls.calibratedProbability;
          band = cls.band;
          note = `ONNX probability ${((cls.calibratedProbability ?? 0) * 100).toFixed(1)}% (${cls.advisoryOnly ? 'advisory' : cls.band ?? 'unknown'}).`;
        } else {
          classifierStatus = cls.status === 'unavailable' ? 'unavailable' : 'skipped';
          note = cls.note;
        }
      } catch {
        classifierStatus = 'error';
      }
    }

    embeddedResults.push({
      entryName: item.name,
      sizeBytes: item.data.length,
      mimeType: item.mime,
      c2paStatus,
      c2paClaimGenerator,
      c2paIsAiDeclared,
      classifierStatus,
      calibratedProbability,
      band,
      pixelAnomalyScore,
      watermarkStatus,
      note,
    });
  }

  return {
    docType: docMeta.docType,
    embeddedImagesFound: totalEmbeddedImagesFound,
    embeddedImagesScanned: embeddedResults.length,
    embeddedImages: embeddedResults,
    pdfImageFilterCounts,
    textExtractionSummary: {
      extractedWordCount: extractedTextWords,
      extractedCharCount: extractedTextChars,
      source: textExtractionSource,
      note:
        textExtractionSource === 'not_extracted'
          ? 'Text extraction skipped (PDF text or OCR requires external extractor).'
          : 'Extracted XML text volume for structural context only — NEVER used to claim AI authorship.',
    },
    structure: {
      fontCount: docMeta.embeddedFonts.length,
      fontsSample: docMeta.embeddedFonts.slice(0, 15),
      externalLinksCount: externalLinks.size,
      externalLinksSample: Array.from(externalLinks).slice(0, 12),
      revisionCount:
        docMeta.revision && /^\d+$/.test(docMeta.revision) ? Number.parseInt(docMeta.revision, 10) : null,
      commentAuthors: Array.from(commentAuthors),
      hasTrackedChanges: docMeta.hasTrackedChanges,
      hasMacros: docMeta.hasMacros,
      xmlAnomalies,
    },
    ocr: {
      available: ocrInfo.available,
      engine: ocrInfo.engine,
      status: ocrInfo.available ? 'available_not_run' : 'unsupported',
      note: ocrInfo.available
        ? `${ocrInfo.engine} is installed locally; scanned-page OCR is opt-in and was not executed automatically.`
        : 'Tesseract OCR is not installed in this runtime, so OCR on scanned documents is unsupported.',
    },
    textAiDetection: {
      status: 'unsupported',
      note: 'Statistical AI-text authorship detection is intentionally disabled because it is unreliable and biased. Author names, timestamps, and software strings never prove AI writing.',
    },
    limits: [
      `Embedded image extraction is bounded to ${MAX_EMBEDDED_IMAGES} images (<= 6 MB each) for safety.`,
      'PDF extraction scans embedded JPEG streams; compressed FlateDecode PNG XObjects require specialized PDF rasterization.',
      'Document text authorship is never inferred from metadata properties (author, creation time, or software).',
    ],
    note:
      embeddedResults.length > 0
        ? `Extracted and scanned ${embeddedResults.length} of ${totalEmbeddedImagesFound} embedded image(s) for C2PA provenance, watermarks, pixel anomalies, and local ONNX classification.`
        : totalEmbeddedImagesFound > 0
          ? `Found ${totalEmbeddedImagesFound} embedded image(s), none eligible for bounded extraction.`
          : 'No embedded JPEG/PNG/WebP images found inside document container.',
  };
}
