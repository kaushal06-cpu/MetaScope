import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import zlib from 'node:zlib';
import AdmZip from 'adm-zip';
import { PDFDocument } from 'pdf-lib';
import { parseApiJsonResponse } from '../../src/utils/api';
import { buildJsonExportPayload } from '../../src/utils/format';
import { createApiApp } from '../app';
import { config } from '../config';
import { analyzePngForensics } from './forensics/pngDecoder';
import { crc32 } from './forensics/stats';
import { generatePdfReport } from './pdfReport';
import { redactReportFully } from './privacy';
import type { InspectionJobStatus, InspectionResult } from '../../src/types/metadata';

const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function makeChunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([len, body, crcBuf]);
}

function buildRandomNoiseRgbaPng(width: number, height: number, seed = 42): Buffer {
  // Deterministic LCG PRNG so tests and Python cross-checks are 100% reproducible
  let state = seed >>> 0;
  const nextByte = () => {
    state = (Math.imul(1664525, state) + 1013904223) >>> 0;
    return (state >>> 24) & 0xff;
  };

  const stride = width * 4;
  const raw = Buffer.alloc(height * (1 + stride));
  for (let y = 0; y < height; y += 1) {
    const rowOff = y * (1 + stride);
    raw[rowOff] = 0; // None filter
    for (let x = 0; x < stride; x += 1) {
      raw[rowOff + 1 + x] = nextByte();
    }
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  return Buffer.concat([
    PNG_SIG,
    makeChunk('IHDR', ihdr),
    makeChunk('IDAT', zlib.deflateSync(raw, { level: 6 })),
    makeChunk('IEND', Buffer.alloc(0)),
  ]);
}

function buildMinimalJpeg(width = 16, height = 16): Buffer {
  // Generate valid tiny JPEG via ffmpeg so exiftool/exifr accept it cleanly
  return execFileSync('ffmpeg', [
    '-v', 'error',
    '-f', 'lavfi', '-i', `color=c=blue:s=${width}x${height}:d=1`,
    '-frames:v', '1',
    '-f', 'image2pipe', '-vcodec', 'mjpeg', '-',
  ]);
}

function buildMinimalMp4(): Buffer {
  const out = path.join(os.tmpdir(), `metascope-test-${crypto.randomUUID()}.mp4`);
  try {
    execFileSync('ffmpeg', [
      '-v', 'error', '-y',
      '-f', 'lavfi', '-i', 'color=c=red:s=32x32:d=0.5',
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p',
      out,
    ]);
    return execFileSync('cat', [out]);
  } finally {
    void fs.unlink(out).catch(() => undefined);
  }
}

function buildMinimalMp3(): Buffer {
  const out = path.join(os.tmpdir(), `metascope-test-${crypto.randomUUID()}.mp3`);
  try {
    execFileSync('ffmpeg', [
      '-v', 'error', '-y',
      '-f', 'lavfi', '-i', 'sine=frequency=440:duration=0.4',
      '-metadata', 'artist=MetaScope Test Artist',
      '-c:a', 'libmp3lame', '-q:a', '9',
      out,
    ]);
    return execFileSync('cat', [out]);
  } finally {
    void fs.unlink(out).catch(() => undefined);
  }
}

async function buildMinimalPdf(): Promise<Buffer> {
  const doc = await PDFDocument.create();
  doc.setTitle('MetaScope Acceptance PDF');
  doc.setAuthor('SecretAuthorName99');
  doc.setProducer('SecretProducerTool99');
  doc.addPage([200, 200]);
  return Buffer.from(await doc.save());
}

function buildMinimalDocx(): Buffer {
  const zip = new AdmZip();
  zip.addFile(
    '[Content_Types].xml',
    Buffer.from(
      '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/><Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/><Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>'
    )
  );
  zip.addFile(
    'docProps/core.xml',
    Buffer.from(
      '<?xml version="1.0" encoding="UTF-8"?><cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:creator>DocxAuthorSecret</dc:creator><cp:lastModifiedBy>DocxEditorSecret</cp:lastModifiedBy><cp:revision>3</cp:revision></cp:coreProperties>'
    )
  );
  zip.addFile(
    'docProps/app.xml',
    Buffer.from(
      '<?xml version="1.0" encoding="UTF-8"?><Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties"><Company>SecretCorpX</Company><TotalTime>42</TotalTime></Properties>'
    )
  );
  zip.addFile(
    'word/document.xml',
    Buffer.from(
      '<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Hello MetaScope</w:t></w:r></w:p></w:body></w:document>'
    )
  );
  return zip.toBuffer();
}

async function pollJob(baseUrl: string, jobId: string, ownerToken?: string): Promise<InspectionResult> {
  const deadline = Date.now() + 45_000;
  const headers: Record<string, string> = ownerToken ? { 'X-Owner-Token': ownerToken } : {};
  while (Date.now() < deadline) {
    const res = await fetch(`${baseUrl}/api/jobs/${jobId}`, { headers });
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type') ?? '', /application\/json/);
    assert.equal(res.headers.get('cache-control'), 'no-store');
    assert.ok(res.headers.get('x-request-id'));
    const job = (await res.json()) as InspectionJobStatus;
    if (job.status === 'done' && job.result) return job.result;
    if (job.status === 'error') {
      throw new Error(`Job ${jobId} failed: ${job.error}`);
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`Job ${jobId} timed out`);
}

describe('Phase A & B Acceptance Tests', () => {
  let apiServer: http.Server;
  let proxyServer: http.Server;
  let apiUrl: string;
  let proxyUrl: string;
  let tmpDir: string;

  before(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'metascope-accept-'));
    const app = createApiApp();
    apiServer = http.createServer(app);
    await new Promise<void>((resolve) => apiServer.listen(0, '127.0.0.1', resolve));
    const apiAddr = apiServer.address() as { port: number };
    apiUrl = `http://127.0.0.1:${apiAddr.port}`;

    // Simulated host proxy enforcing a strict 10 MB body limit
    const MAX_PROXY_BODY = 10 * 1024 * 1024;
    proxyServer = http.createServer((req, res) => {
      const contentLen = Number(req.headers['content-length'] ?? 0);
      if (contentLen > MAX_PROXY_BODY) {
        res.writeHead(413, { 'Content-Type': 'text/html' });
        res.end('<html><body>413 Request Entity Too Large</body></html>');
        return;
      }

      const chunks: Buffer[] = [];
      let total = 0;
      let rejected = false;
      req.on('data', (chunk: Buffer) => {
        total += chunk.length;
        if (total > MAX_PROXY_BODY) {
          rejected = true;
          res.writeHead(413, { 'Content-Type': 'text/html' });
          res.end('<html><body>413 Request Entity Too Large</body></html>');
          req.destroy();
          return;
        }
        chunks.push(chunk);
      });
      req.on('end', () => {
        if (rejected) return;
        const body = Buffer.concat(chunks);
        const target = new URL(req.url ?? '/', apiUrl);
        const pReq = http.request(
          target,
          { method: req.method, headers: { ...req.headers, 'content-length': String(body.length) } },
          (pRes) => {
            res.writeHead(pRes.statusCode ?? 500, pRes.headers);
            pRes.pipe(res);
          }
        );
        pReq.on('error', (err) => {
          res.writeHead(502, { 'Content-Type': 'text/plain' });
          res.end(err.message);
        });
        if (body.length > 0) pReq.write(body);
        pReq.end();
      });
    });
    await new Promise<void>((resolve) => proxyServer.listen(0, '127.0.0.1', resolve));
    const proxyAddr = proxyServer.address() as { port: number };
    proxyUrl = `http://127.0.0.1:${proxyAddr.port}`;
  });

  after(async () => {
    await new Promise<void>((resolve) => proxyServer?.close(() => resolve()));
    await new Promise<void>((resolve) => apiServer?.close(() => resolve()));
    if (tmpDir) await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it('1. uploads a 100 MB MP4 through a strict 10 MB proxy using 5 MB resumable chunks', async () => {
    const hundredMb = 100 * 1024 * 1024;
    const chunkSize = config.chunkSizeBytes; // 5 MB
    const totalChunks = Math.ceil(hundredMb / chunkSize);

    // Real minimal MP4 from ffmpeg + spec-compliant trailing 'free' box so ffprobe & ExifTool succeed end-to-end
    const baseMp4 = buildMinimalMp4();
    const freeSize = hundredMb - baseMp4.length;
    const freeHeader = Buffer.alloc(8);
    freeHeader.writeUInt32BE(freeSize, 0);
    freeHeader.write('free', 4, 4, 'ascii');

    const zeroChunk = Buffer.alloc(chunkSize, 0x00);
    const firstChunk = Buffer.alloc(chunkSize, 0x00);
    baseMp4.copy(firstChunk, 0);
    freeHeader.copy(firstChunk, baseMp4.length);

    const hasher = crypto.createHash('sha256');
    for (let i = 0; i < totalChunks; i += 1) {
      hasher.update(i === 0 ? firstChunk : zeroChunk);
    }
    const expectedSha256 = hasher.digest('hex');

    const initRes = await fetch(`${proxyUrl}/api/upload/init`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        fileName: 'hundred-mb-test.mp4',
        sizeBytes: hundredMb,
        mimeType: 'video/mp4',
        expectedSha256,
      }),
    });
    assert.equal(initRes.status, 201);
    const ownerToken = initRes.headers.get('x-owner-token') ?? '';
    assert.ok(ownerToken.length >= 16, 'Expected X-Owner-Token on /api/upload/init');
    const initJson = (await initRes.json()) as { uploadId: string; totalChunks: number; chunkSizeBytes: number };
    assert.equal(initJson.totalChunks, totalChunks);
    assert.equal(initJson.chunkSizeBytes, chunkSize);

    for (let i = 0; i < totalChunks; i += 1) {
      const putRes = await fetch(`${proxyUrl}/api/upload/${initJson.uploadId}/chunk/${i}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/octet-stream', 'X-Owner-Token': ownerToken },
        body: i === 0 ? firstChunk : zeroChunk,
      });
      assert.equal(putRes.status, 200, `Chunk ${i} should succeed through 10 MB proxy`);
    }

    const completeRes = await fetch(`${proxyUrl}/api/upload/${initJson.uploadId}/complete`, {
      method: 'POST',
      headers: { 'X-Owner-Token': ownerToken },
    });
    assert.equal(completeRes.status, 202);
    const completeJson = (await completeRes.json()) as { jobId: string; sha256: string; sizeBytes: number };
    assert.equal(completeJson.sizeBytes, hundredMb);
    assert.equal(completeJson.sha256, expectedSha256);

    const jobResult = await pollJob(proxyUrl, completeJson.jobId, ownerToken);
    assert.equal(jobResult.file.sha256, expectedSha256);
    assert.equal(jobResult.file.sizeBytes, hundredMb);
    assert.equal(jobResult.serverDeletedFile, true);
  });

  it('2a. returns JSON 404 with X-Request-Id & Cache-Control: no-store on unknown /api/* route', async () => {
    const res = await fetch(`${apiUrl}/api/does-not-exist`);
    assert.equal(res.status, 404);
    assert.match(res.headers.get('content-type') ?? '', /application\/json/);
    assert.equal(res.headers.get('cache-control'), 'no-store');
    assert.ok(res.headers.get('x-request-id'));
    const body = (await res.json()) as { error?: string };
    assert.ok(body.error);
  });

  it('2b. explains non-JSON HTML host responses clearly (including HTTP 200)', async () => {
    await assert.rejects(
      () => parseApiJsonResponse(200, 'text/html; charset=utf-8', '<!doctype html><html><body>SPA</body></html>', 'PDF upload'),
      (err: unknown) => {
        assert.ok(err instanceof Error);
        assert.match(err.message, /non-JSON response \(HTTP 200\)/i);
        assert.match(err.message, /VITE_API_BASE_URL/i);
        return true;
      }
    );
  });

  it('2b2. returns JSON 405 on GET /api/inspect and supports POST JSON-base64 chunk fallback', async () => {
    const getRes = await fetch(`${apiUrl}/api/inspect`);
    assert.equal(getRes.status, 405);
    assert.match(getRes.headers.get('content-type') ?? '', /application\/json/);

    const pngBuf = buildRandomNoiseRgbaPng(16, 16, 123);
    const sha256 = crypto.createHash('sha256').update(pngBuf).digest('hex');

    const initRes = await fetch(`${apiUrl}/api/upload/init`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        fileName: 'json-fallback.png',
        sizeBytes: pngBuf.length,
        mimeType: 'image/png',
        expectedSha256: sha256,
      }),
    });
    assert.equal(initRes.status, 201);
    const ownerToken = initRes.headers.get('x-owner-token') ?? '';
    assert.ok(ownerToken.length >= 16, 'Expected X-Owner-Token on /api/upload/init');
    const initJson = (await initRes.json()) as { uploadId: string };

    const chunkRes = await fetch(`${apiUrl}/api/upload/${initJson.uploadId}/chunk/0`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json', 'X-Owner-Token': ownerToken },
      body: JSON.stringify({ dataBase64: pngBuf.toString('base64') }),
    });
    assert.equal(chunkRes.status, 200);

    const completeRes = await fetch(`${apiUrl}/api/upload/${initJson.uploadId}/complete`, {
      method: 'POST',
      headers: { Accept: 'application/json', 'X-Owner-Token': ownerToken },
    });
    assert.equal(completeRes.status, 202);
    const completed = (await completeRes.json()) as { jobId: string; sha256: string };
    assert.equal(completed.sha256, sha256);

    const report = await pollJob(apiUrl, completed.jobId, ownerToken);
    assert.equal(report.category, 'image');
    assert.equal(report.file.sha256, sha256);
    assert.equal(report.serverDeletedFile, true);
  });

  it('2c. inspects PDF, DOCX, PNG, JPEG, MP4, and MP3 through async jobs with forensics', async () => {
    const fixtures: Array<{ name: string; mime: string; buf: Buffer; expectedCat: string }> = [
      { name: 'sample.pdf', mime: 'application/pdf', buf: await buildMinimalPdf(), expectedCat: 'document' },
      { name: 'sample.docx', mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', buf: buildMinimalDocx(), expectedCat: 'document' },
      { name: 'sample.png', mime: 'image/png', buf: buildRandomNoiseRgbaPng(16, 16, 7), expectedCat: 'image' },
      { name: 'sample.jpg', mime: 'image/jpeg', buf: buildMinimalJpeg(), expectedCat: 'image' },
      { name: 'sample.mp4', mime: 'video/mp4', buf: buildMinimalMp4(), expectedCat: 'video' },
      { name: 'sample.mp3', mime: 'audio/mpeg', buf: buildMinimalMp3(), expectedCat: 'audio' },
    ];

    for (const fx of fixtures) {
      const form = new FormData();
      form.append('file', new Blob([new Uint8Array(fx.buf)], { type: fx.mime }), fx.name);
      const startRes = await fetch(`${apiUrl}/api/inspect`, { method: 'POST', body: form });
      assert.equal(startRes.status, 202, `Expected HTTP 202 for ${fx.name}`);
      const ownerToken = startRes.headers.get('x-owner-token') ?? '';
      assert.ok(ownerToken.length >= 16, `Expected X-Owner-Token for ${fx.name}`);
      const started = (await startRes.json()) as { jobId: string };
      const report = await pollJob(apiUrl, started.jobId, ownerToken);
      assert.equal(report.category, fx.expectedCat, `Category mismatch for ${fx.name}`);
      assert.ok(report.forensics, `Missing forensics report for ${fx.name}`);
      assert.ok(report.forensics.missingMetadataChecklist.length >= 6);
      assert.ok(report.forensics.stegoAssessment.limits.length >= 1);
      assert.equal(report.serverDeletedFile, true);
    }
  });

  it('3. matches exact Python 3 stdlib PNG forensics on a 64x64 random-noise RGBA PNG', async () => {
    const pngBuf = buildRandomNoiseRgbaPng(64, 64, 1337);
    const pngPath = path.join(tmpDir, 'noise-64x64.png');
    await fs.writeFile(pngPath, pngBuf);

    const tsResult = analyzePngForensics(pngBuf);
    const pyRaw = execFileSync('python3', ['scripts/verify_png_forensics.py', pngPath], { encoding: 'utf8' });
    const pyResult = JSON.parse(pyRaw) as {
      signatureValid: boolean;
      chunkCount: number;
      idatCount: number;
      crcErrors: number;
      trailingBytesCount: number;
      wholeFileEntropy: number;
      color: {
        uniqueRgbaCount: number;
        fullyOpaquePixels: number;
        fullyTransparentPixels: number;
        combinedRgbEntropy: number;
        channels: Record<'R' | 'G' | 'B' | 'A', { min: number; max: number; mean: number; entropy: number }>;
      };
      lsb: Record<'R' | 'G' | 'B', { zerosPercent: number; onesPercent: number }>;
      nistFrequencyPValueR: number;
      neighborCorrelation: Record<'horizontalR' | 'verticalR' | 'horizontalG' | 'verticalG' | 'horizontalB' | 'verticalB', number>;
    };

    assert.equal(tsResult.signatureValid, pyResult.signatureValid);
    assert.equal(tsResult.chunks.length, pyResult.chunkCount);
    assert.equal(tsResult.idatCount, pyResult.idatCount);
    assert.equal(tsResult.crcErrors, pyResult.crcErrors);
    assert.equal(tsResult.trailingBytesCount, pyResult.trailingBytesCount);
    assert.ok(Math.abs(tsResult.entropy.wholeFile - pyResult.wholeFileEntropy) < 1e-4);
    assert.equal(tsResult.colorAnalysis.uniqueRgbaCount, pyResult.color.uniqueRgbaCount);
    assert.equal(tsResult.colorAnalysis.fullyOpaquePixels, pyResult.color.fullyOpaquePixels);
    assert.equal(tsResult.colorAnalysis.fullyTransparentPixels, pyResult.color.fullyTransparentPixels);
    assert.ok(Math.abs((tsResult.entropy.combinedRgb ?? 0) - pyResult.color.combinedRgbEntropy) < 1e-4);

    for (const ch of ['R', 'G', 'B', 'A'] as const) {
      const tsCh = tsResult.colorAnalysis.channels.find((c) => c.channel === ch)!;
      const pyCh = pyResult.color.channels[ch];
      assert.equal(tsCh.min, pyCh.min);
      assert.equal(tsCh.max, pyCh.max);
      assert.ok(Math.abs(tsCh.mean - pyCh.mean) < 1e-3);
      assert.ok(Math.abs(tsCh.entropy - pyCh.entropy) < 1e-4);
    }

    for (const ch of ['R', 'G', 'B'] as const) {
      const tsLsb = tsResult.lsbExtraction.find((l) => l.channel === ch)!;
      assert.ok(Math.abs(tsLsb.zerosPercent - pyResult.lsb[ch].zerosPercent) < 0.01);
      assert.ok(Math.abs(tsLsb.onesPercent - pyResult.lsb[ch].onesPercent) < 0.01);
    }

    const tsFreq = tsResult.nistTests.find((t) => t.name.includes('Frequency (Monobit)'))!;
    assert.ok(Math.abs(tsFreq.pValue - pyResult.nistFrequencyPValueR) < 1e-4);
    assert.ok(Math.abs(tsResult.neighborCorrelation!.horizontalR - pyResult.neighborCorrelation.horizontalR) < 1e-4);
    assert.ok(Math.abs(tsResult.neighborCorrelation!.verticalG - pyResult.neighborCorrelation.verticalG) < 1e-4);
    assert.equal(tsResult.bitPlanes.length, 24);
  });

  it('4. detects both trailing bytes after IEND and corrupt chunk CRC-32 in PNG', () => {
    const clean = buildRandomNoiseRgbaPng(16, 16, 99);
    const trailingPayload = Buffer.from('HIDDEN_TAIL_SECRET_PAYLOAD');
    const withTrailing = Buffer.concat([clean, trailingPayload]);
    const resTrailing = analyzePngForensics(withTrailing);
    assert.equal(resTrailing.trailingBytesCount, trailingPayload.length);
    assert.ok(resTrailing.trailingBytesPreviewHex);

    const corrupt = Buffer.from(clean);
    // Flip a byte inside the IHDR CRC (last 4 bytes of IHDR chunk: 8 sig + 4 len + 4 type + 13 data + 4 crc)
    corrupt[8 + 4 + 4 + 13] ^= 0xff;
    const resCorrupt = analyzePngForensics(corrupt);
    assert.equal(resCorrupt.crcErrors, 1);
    assert.equal(resCorrupt.chunks[0].crcValid, false);
  });

  it('5. ensures redacted JSON and PDF exports contain zero GPS, device, or author strings anywhere', async () => {
    const secrets = [
      '37.774929',
      '-122.419416',
      'SecretCameraModelX',
      'SecretDeviceSerial77',
      'SecretAuthorName99',
      'SecretProducerTool99',
      'SecretCompanyZ',
    ];

    const report: InspectionResult = {
      id: 'redact-test-001',
      inspectedAt: '2026-12-19T00:00:00.000Z',
      processingMs: 12,
      category: 'image',
      file: {
        name: 'privacy-test.png',
        sizeBytes: 1024,
        sizeFormatted: '1 KB',
        mimeType: 'image/png',
        declaredMimeType: 'image/png',
        declaredExtension: 'png',
        detectedExtension: 'png',
        signatureLabel: 'PNG image',
        extensionMismatch: false,
        category: 'image',
        createdAt: null,
        modifiedAt: null,
        md5: '0'.repeat(32),
        sha1: '0'.repeat(40),
        sha256: '0'.repeat(64),
        perceptualHash: null,
      },
      image: {
        width: 16,
        height: 16,
        aspectRatio: '1:1',
        megapixels: '0.01 MP',
        colorSpace: 'sRGB',
        bitDepth: '8-bit',
        dpiX: 72,
        dpiY: 72,
        orientation: null,
        hasAlpha: true,
        frameCount: 1,
        exif: {
          make: 'SecretMake',
          model: 'SecretCameraModelX',
          lensMake: null,
          lensModel: null,
          iso: 100,
          aperture: null,
          shutterSpeed: null,
          focalLength: null,
          focalLength35mm: null,
          flash: null,
          whiteBalance: null,
          exposureMode: null,
          dateTimeOriginal: null,
          offsetTimeOriginal: null,
          software: 'SecretProducerTool99',
          artist: 'SecretAuthorName99',
          copyright: null,
          bodySerialNumber: 'SecretDeviceSerial77',
          lensSerialNumber: null,
          raw: {
            'EXIF:Model': 'SecretCameraModelX',
            'EXIF:Artist': 'SecretAuthorName99',
          },
        },
        iptc: { 'By-line': 'SecretAuthorName99' },
        xmp: { Creator: 'SecretAuthorName99' },
        iccProfile: null,
      },
      video: null,
      audio: null,
      document: null,
      gps: {
        latitude: 37.774929,
        longitude: -122.419416,
        altitudeMeters: 15,
        latitudeRef: 'N',
        longitudeRef: 'W',
        formattedDms: '37°46\'29.7"N 122°25\'9.9"W',
        formattedDecimal: '37.774929, -122.419416',
        googleMapsUrl: 'https://maps.google.com/?q=37.774929,-122.419416',
        openStreetMapUrl: 'https://www.openstreetmap.org/?mlat=37.774929&mlon=-122.419416',
        timestamp: null,
        speed: null,
        direction: null,
      },
      privacy: { hasSensitiveData: true, riskLevel: 'high', findings: [] },
      insights: [
        {
          id: 'gps-1',
          category: 'gps',
          severity: 'high',
          title: 'GPS present',
          explanation: 'Found 37.774929, -122.419416',
          evidenceFields: ['gps.latitude', 'gps.longitude'],
        },
      ],
      integrity: { level: 'caution', label: 'Sensitive metadata', summary: 'Contains GPS' },
      conflicts: [],
      timeline: [{ label: 'GPS', rawValue: '37.774929, -122.419416', source: 'ExifTool', kind: 'gps' }],
      structure: {
        hexPreview: '89 50 4E 47',
        asciiPreview: '.PNG',
        bytesInspected: 4,
        entropy: 5.0,
        entropyLabel: 'Moderate',
        printableStrings: ['SecretAuthorName99', '37.774929'],
        segments: [],
      },
      sections: [
        {
          id: 'gps',
          title: 'GPS',
          subtitle: 'Location',
          entries: [{ key: 'gps.lat', label: 'Latitude', value: '37.774929', sensitive: true }],
        },
      ],
      rawExifTool: {
        'EXIF:GPSLatitude': 37.774929,
        'IFD0:Model': 'SecretCameraModelX',
        'EXIF:Artist': 'SecretAuthorName99',
      },
      rawExifToolInterpreted: {
        'EXIF:GPSLatitude': '37.774929 N',
        'IFD0:Model': 'SecretCameraModelX',
      },
      tools: [{ name: 'ExifTool', version: '13.x', role: 'Primary' }],
      assets: {
        thumbnailDataUrl: null,
        embeddedThumbDataUrl: null,
        embeddedThumbDimensions: null,
        previewDataUrl: null,
        coverArtDataUrl: null,
        xmpPacketXml: '<xmp>37.774929 SecretAuthorName99</xmp>',
        makerNotePresent: false,
      },
      thumbnailDataUrl: null,
      serverDeletedFile: true,
      forensics: {
        category: 'image',
        fullFileEntropy: 7.9,
        fullFileBytes: 1024,
        trailingDataBytes: 0,
        signatureHits: [],
        stringsSummary: { totalCount: 2, sample: ['SecretAuthorName99', '37.774929'], urlCount: 0, emailCount: 0 },
        missingMetadataChecklist: [
          { key: 'camera', label: 'Camera Make/Model', present: true, valuePreview: 'SecretCameraModelX', sensitive: true },
          { key: 'gps', label: 'GPS Coordinates', present: true, valuePreview: '37.774929, -122.419416', sensitive: true },
          { key: 'author', label: 'Author', present: true, valuePreview: 'SecretAuthorName99', sensitive: true },
        ],
        missingMetadataNote: 'Absence does not prove never captured or edited.',
        stegoAssessment: {
          verdict: 'no_evidence',
          verdictLabel: 'No evidence found',
          confidence: 'moderate',
          summary: 'Clean.',
          reasons: [],
          limits: ['Statistical tests cannot rule out low-payload embedding.'],
        },
        overallAssessment: {
          dimensionsClass: 'Small',
          format: 'PNG',
          transparency: 'None',
          metadataRichness: 'Moderate',
          integrityStatus: 'valid',
          integritySummary: 'Valid structure',
          conclusion: 'No structural errors found.',
        },
        pdf: {
          version: '1.7',
          revisionCount: 1,
          incrementalUpdates: false,
          objectCount: 5,
          pageCount: 1,
          encrypted: false,
          encryptDetails: null,
          hasJavaScript: false,
          hasEmbeddedFiles: false,
          embeddedFileNames: [],
          hasForms: false,
          fonts: [],
          xmpHistoryPresent: false,
          producer: 'SecretProducerTool99',
          creator: 'SecretAuthorName99',
          creationDate: null,
          modificationDate: null,
          trailingBytesAfterEof: 0,
          trailingBytesPreviewHex: null,
        },
        office: {
          docType: 'docx',
          author: 'SecretAuthorName99',
          lastModifiedBy: 'SecretAuthorName99',
          company: 'SecretCompanyZ',
          template: null,
          revision: '1',
          totalEditTimeMinutes: 10,
          commentCount: 0,
          hasTrackedChanges: false,
          hasMacros: false,
          vbaProjectPresent: false,
          embeddedObjectsCount: 0,
          externalLinks: [],
          hiddenSheetsOrSlides: [],
        },
      },
    };

    const serverRedactedJson = JSON.stringify(redactReportFully(report, true));
    const clientRedactedJson = buildJsonExportPayload(report, true);
    const pdfBuf = await generatePdfReport({
      report,
      hideSensitive: true,
      includeThumbnail: false,
      includeMap: false,
    });
    const pdfLatin = pdfBuf.toString('latin1');

    for (const secret of secrets) {
      assert.equal(serverRedactedJson.includes(secret), false, `Server redacted JSON leaked: ${secret}`);
      assert.equal(clientRedactedJson.includes(secret), false, `Client redacted JSON leaked: ${secret}`);
      assert.equal(pdfLatin.includes(secret), false, `Redacted PDF leaked: ${secret}`);
    }
  });
});
