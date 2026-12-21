import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import zlib from 'node:zlib';
import { config, loadConfig } from '../config';
import { analyzeArchiveFile } from './archiveAnalyzer';
import { analyzeBinaryHeader } from './binaryAnalyzer';
import {
  assembleUploadSession,
  deleteUploadSession,
  initUploadSession,
  saveUploadChunk,
} from './chunkStore';
import { sweepStaleTempFiles } from './cleanup';
import { analyzeSourceCode } from './codeAnalyzer';
import { inspectExtendedFormat } from './extendedFormats';
import { analyzeJpegForensics } from './forensics/formatForensics';
import { computeHashesFromBuffer } from './hash';
import { runPasteCodeInspection } from './inspectPipeline';
import { classifyTrailingBytes } from './integrityEngine';
import { redactReportFully } from './privacy';
import { readBoundedForensicSample } from './streamingReader';

/** Minimal valid JPEG with APP0 + SOF0 + DHT + SOS entropy-coded scan + EOI */
function buildMinimalJpeg(trailer: Buffer = Buffer.alloc(0)): Buffer {
  const soi = Buffer.from([0xff, 0xd8]);
  // APP0 JFIF
  const app0 = Buffer.from([
    0xff, 0xe0, 0x00, 0x10,
    0x4a, 0x46, 0x49, 0x46, 0x00,
    0x01, 0x02, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00,
  ]);
  // SOF0 1x1 baseline 1 component
  const sof0 = Buffer.from([
    0xff, 0xc0, 0x00, 0x0b, 0x08, 0x00, 0x01, 0x00, 0x01, 0x01, 0x01, 0x11, 0x00,
  ]);
  // SOS header (1 component)
  const sosHeader = Buffer.from([
    0xff, 0xda, 0x00, 0x08, 0x01, 0x01, 0x00, 0x00, 0x3f, 0x00,
  ]);
  // Entropy-coded scan data including a stuffed 0xFF 0x00 and a restart marker 0xFF 0xD0
  const scanData = Buffer.from([0x12, 0xff, 0x00, 0x34, 0xff, 0xd0, 0x56, 0x78]);
  const eoi = Buffer.from([0xff, 0xd9]);
  return Buffer.concat([soi, app0, sof0, sosHeader, scanData, eoi, trailer]);
}

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    c ^= buf[i];
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

/** Pure Node ZIP builder supporting exact filenames (including ../ zip-slip), deflate, and comments */
function buildZip(
  entries: Array<{ name: string; content: Buffer; deflate?: boolean; comment?: string }>
): Buffer {
  const localParts: Buffer[] = [];
  const cdParts: Buffer[] = [];
  let offset = 0;

  for (const e of entries) {
    const nameBuf = Buffer.from(e.name, 'utf8');
    const commentBuf = Buffer.from(e.comment ?? '', 'utf8');
    const compressed = e.deflate ? zlib.deflateRawSync(e.content) : e.content;
    const method = e.deflate ? 8 : 0;
    const sum = crc32(e.content);

    const lfh = Buffer.alloc(30);
    lfh.writeUInt32LE(0x04034b50, 0);
    lfh.writeUInt16LE(20, 4);
    lfh.writeUInt16LE(0, 6);
    lfh.writeUInt16LE(method, 8);
    lfh.writeUInt16LE(0, 10);
    lfh.writeUInt16LE(0x5421, 12);
    lfh.writeUInt32LE(sum, 14);
    lfh.writeUInt32LE(compressed.length, 18);
    lfh.writeUInt32LE(e.content.length, 22);
    lfh.writeUInt16LE(nameBuf.length, 26);
    lfh.writeUInt16LE(0, 28);

    const localOffset = offset;
    localParts.push(lfh, nameBuf, compressed);
    offset += lfh.length + nameBuf.length + compressed.length;

    const cdh = Buffer.alloc(46);
    cdh.writeUInt32LE(0x02014b50, 0);
    cdh.writeUInt16LE((3 << 8) | 20, 4);
    cdh.writeUInt16LE(20, 6);
    cdh.writeUInt16LE(0, 8);
    cdh.writeUInt16LE(method, 10);
    cdh.writeUInt16LE(0, 12);
    cdh.writeUInt16LE(0x5421, 14);
    cdh.writeUInt32LE(sum, 16);
    cdh.writeUInt32LE(compressed.length, 20);
    cdh.writeUInt32LE(e.content.length, 24);
    cdh.writeUInt16LE(nameBuf.length, 28);
    cdh.writeUInt16LE(0, 30);
    cdh.writeUInt16LE(commentBuf.length, 32);
    cdh.writeUInt16LE(0, 34);
    cdh.writeUInt16LE(0, 36);
    cdh.writeUInt32LE(0, 38);
    cdh.writeUInt32LE(localOffset, 42);

    cdParts.push(cdh, nameBuf, commentBuf);
  }

  const cdBuf = Buffer.concat(cdParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cdBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, cdBuf, eocd]);
}

test('Phase 1: Sparse 100 GB file sampled reading keeps RSS under 500 MB ceiling', async () => {
  assert.equal(config.maxUploadGb, 2, `Expected conservative default maxUploadGb=2, got ${config.maxUploadGb}`);
  assert.equal(config.perUserQuotaBytes, 5 * 1024 * 1024 * 1024);
  const raised = loadConfig({ MAX_UPLOAD_GB: '100', PER_USER_QUOTA_GB: '200' });
  assert.equal(raised.maxUploadGb, 100);
  assert.throws(() => loadConfig({ PIXEL_DETECTOR: 'http', PIXEL_DETECTOR_URL: 'ftp://bad.example' }), /Invalid environment configuration/);
  const tempFile = path.join(os.tmpdir(), `metascope-sparse-${Date.now()}.bin`);
  const targetSize = 100 * 1024 * 1024 * 1024; // 100 GB sparse file

  try {
    const fh = await fs.open(tempFile, 'w');
    await fh.write(Buffer.from('METASCOPE_HEADER_TEST_BYTES'), 0, 27, 0);
    await fh.truncate(targetSize);
    await fh.close();

    const stat = await fs.stat(tempFile);
    assert.equal(stat.size, targetSize);

    const view = await readBoundedForensicSample(tempFile, stat.size, {
      fullThresholdBytes: 32 * 1024 * 1024,
      blockBytes: 256 * 1024,
      blockCount: 8,
    });

    assert.equal(view.mode, 'sampled');
    assert.equal(view.blocks.length, 8);
    assert.ok(view.combinedBuffer.length <= 8 * 256 * 1024);
    assert.ok(view.combinedBuffer.subarray(0, 27).toString('utf8').startsWith('METASCOPE_HEADER'));

    const rssMb = process.memoryUsage().rss / (1024 * 1024);
    assert.ok(rssMb < 500, `Expected RSS < 500 MB after 100 GB sparse sample, got ${rssMb.toFixed(1)} MB`);
  } finally {
    await fs.rm(tempFile, { force: true }).catch(() => {});
  }
});

test('Phase 1: Chunked upload works through a simulated 10 MB proxy with active session sweeper protection', async () => {
  const chunkPayload = crypto.randomBytes(3 * 1024 * 1024); // 3 MB x 4 = 12 MB total
  const fullData = Buffer.concat([chunkPayload, chunkPayload, chunkPayload, chunkPayload]);
  const fullSha = crypto.createHash('sha256').update(fullData).digest('hex');

  const init = await initUploadSession({
    fileName: 'proxy-test-12mb.bin',
    sizeBytes: fullData.length,
    expectedSha256: fullSha,
    preferredChunkSizeBytes: 3 * 1024 * 1024,
    ownerKey: 'test-proxy-owner',
  });

  // Ensure active session is NEVER deleted by sweeper
  const swept = await sweepStaleTempFiles();
  assert.ok(swept >= 0);

  // Simulated proxy rejecting any single request body > 10 MB
  const proxyLimit = 10 * 1024 * 1024;
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    let total = 0;
    req.on('data', (c: Buffer) => {
      total += c.length;
      if (total > proxyLimit) {
        res.statusCode = 413;
        res.end('Payload Too Large');
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      res.statusCode = 200;
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ ok: true, size: total }));
    });
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  assert.ok(addr && typeof addr === 'object');

  let assembledPath: string | null = null;
  try {
    for (let i = 0; i < init.meta.totalChunks; i += 1) {
      const start = i * init.meta.chunkSizeBytes;
      const end = Math.min(fullData.length, start + init.meta.chunkSizeBytes);
      const part = fullData.subarray(start, end);
      const partSha = crypto.createHash('sha256').update(part).digest('hex');

      // Verify part passes under the 10 MB proxy ceiling
      const proxyRes: Response = await fetch(`http://127.0.0.1:${addr.port}/chunk/${i}`, {
        method: 'PUT',
        body: part,
      });
      assert.equal(proxyRes.status, 200);

      await saveUploadChunk(init.meta.uploadId, i, part, { expectedChunkSha256: partSha });
    }

    const assembled = await assembleUploadSession(init.meta.uploadId);
    assembledPath = assembled.assembledPath;
    assert.equal(assembled.sha256, fullSha);
    assert.equal(assembled.actualSizeBytes, fullData.length);

    const rssMb = process.memoryUsage().rss / (1024 * 1024);
    assert.ok(rssMb < 500, `RSS exceeded 500 MB ceiling: ${rssMb.toFixed(1)} MB`);
  } finally {
    server.close();
    if (assembledPath) await fs.rm(assembledPath, { force: true }).catch(() => {});
    await deleteUploadSession(init.meta.uploadId).catch(() => {});
  }
});

test('Phase 2: Detects Python, Java, JS, C, C++ and masks planted fake secrets + CycloneDX SBOM', async () => {
  const fakeOpenAiKey = 'sk-proj-fakeTestSecretKey9876543210abcdef';
  const fakeAwsKey = 'AKIAIOSFODNN7EXAMPLE';

  const samples = [
    {
      name: 'app.py',
      expectedLang: 'Python',
      code: `#!/usr/bin/env python3\n# @author alice@example.com\nimport os, subprocess\ndef run(cmd):\n    key = "${fakeOpenAiKey}"\n    return subprocess.run(cmd, shell=True)\n`,
    },
    {
      name: 'Main.java',
      expectedLang: 'Java',
      code: `import java.io.*;\npublic class Main {\n    static String KEY = "${fakeAwsKey}";\n    public static void main(String[] args) {}\n}\n`,
    },
    {
      name: 'index.js',
      expectedLang: 'JavaScript',
      code: `// Copyright (c) 2026 Test Corp\nimport fs from 'node:fs';\nexport function go(x) { return eval(x); }\n`,
    },
    {
      name: 'main.c',
      expectedLang: 'C',
      code: `#include <stdio.h>\n#include <stdlib.h>\nint main() { system("ls"); return 0; }\n`,
    },
    {
      name: 'engine.cpp',
      expectedLang: 'C++',
      code: `#include <iostream>\nclass Engine { public: void start() {} };\nint main() { Engine e; e.start(); }\n`,
    },
  ];

  for (const s of samples) {
    const report = analyzeSourceCode(Buffer.from(s.code, 'utf8'), s.name);
    assert.equal(report.language, s.expectedLang, `Expected ${s.expectedLang} for ${s.name}`);
    assert.ok(!JSON.stringify(report).includes(fakeOpenAiKey), 'Raw fake OpenAI key MUST be masked!');
    assert.ok(!JSON.stringify(report).includes(fakeAwsKey), 'Raw fake AWS key MUST be masked!');
  }

  // Test virtual paste pipeline & strict redaction
  const pasteResult = await runPasteCodeInspection({
    code: samples[0].code,
    fileName: 'pasted_test.py',
  });
  assert.equal(pasteResult.category, 'code');
  assert.ok(pasteResult.codeReport);
  assert.ok(pasteResult.codeReport.secretFindings.length >= 1);
  assert.ok(!JSON.stringify(pasteResult).includes(fakeOpenAiKey), 'Pasted secret must never leak unmasked');

  const redacted = redactReportFully(pasteResult, true);
  assert.ok(!JSON.stringify(redacted).includes('alice@example.com'), 'Redacted report must strip emails');

  // Test package.json manifest -> CycloneDX 1.5 SBOM
  const pkgJson = JSON.stringify({
    name: 'demo-app',
    version: '1.0.0',
    dependencies: { express: '^4.21.0', lodash: '^4.17.21' },
    devDependencies: { typescript: '^5.6.0' },
  });
  const pkgReport = analyzeSourceCode(Buffer.from(pkgJson, 'utf8'), 'package.json');
  assert.ok(pkgReport.cycloneDxSbom, 'Expected CycloneDX SBOM');
  assert.equal(pkgReport.cycloneDxSbom.bomFormat, 'CycloneDX');
  assert.equal(pkgReport.cycloneDxSbom.specVersion, '1.5');
  const components = pkgReport.cycloneDxSbom.components;
  assert.ok(Array.isArray(components) && components.length >= 3);
});

test('Phase 3: Streaming ZIP detects nested folder, nested ZIP, zip-slip, and zip-bomb ratio without extraction', async () => {
  const nestedZip = buildZip([{ name: 'inner/secret.txt', content: Buffer.from('nested content') }]);
  const repetitiveBombLike = Buffer.alloc(1024 * 1024, 0x41); // 1 MB of 'A' compresses > 1000:1

  const archiveBuf = buildZip([
    { name: 'docs/readme.txt', content: Buffer.from('hello world'), comment: 'author@corp.com' },
    { name: 'nested/inner.zip', content: nestedZip },
    { name: '../../evil.txt', content: Buffer.from('traversal payload') },
    { name: 'bomb/zeros.bin', content: repetitiveBombLike, deflate: true },
  ]);

  const tempZip = path.join(os.tmpdir(), `metascope-test-${Date.now()}.zip`);
  try {
    await fs.writeFile(tempZip, archiveBuf);
    const report = await analyzeArchiveFile(tempZip, 'fixture.zip', 'application/zip');

    assert.ok(report.totalEntries >= 5, `Expected >= 5 entries including nested zip child, got ${report.totalEntries}`);
    const anomalyTypes = new Set(report.anomalies.map((a) => a.type));
    assert.ok(anomalyTypes.has('zip_slip'), `Expected zip_slip anomaly, got ${[...anomalyTypes].join(', ')}`);
    assert.ok(anomalyTypes.has('nested_archive'), `Expected nested_archive anomaly, got ${[...anomalyTypes].join(', ')}`);
    assert.ok(anomalyTypes.has('zip_bomb'), `Expected zip_bomb anomaly, got ${[...anomalyTypes].join(', ')}`);
    assert.ok(report.nestedArchivesFound.length >= 1);
  } finally {
    await fs.rm(tempZip, { force: true }).catch(() => {});
  }
});

test('Phase 4: JPEG with 35-byte Samsung/phone trailer classifies as Info/Notice (not tampering)', () => {
  const trailer = Buffer.alloc(35, 0x20);
  Buffer.from('SEFT_UTC_PHONE_TRAILER').copy(trailer, 0);
  const jpegBuf = buildMinimalJpeg(trailer);

  const parsed = analyzeJpegForensics(jpegBuf);
  assert.equal(parsed.bytesAfterEoi, 35, `Expected 35 trailing bytes, got ${parsed.bytesAfterEoi}`);

  const classification = classifyTrailingBytes('JPEG', trailer, jpegBuf.length - 35, jpegBuf.length);
  assert.ok(
    classification.severity === 'info' || classification.severity === 'notice',
    `Expected info/notice severity, got ${classification.severity}`
  );
  assert.equal(classification.isTamperingLikely, false);
});

test('Phase 5: BLAKE3, SHA-512, rolling fuzzy hash, binary ELF header & extended formats work', () => {
  const payload = Buffer.from('MetaScope forensic hash verification test payload 1234567890 ABCDEFGHIJKLMNOPQRSTUVWXYZ');
  const hashes = computeHashesFromBuffer(payload);
  assert.equal(hashes.md5.length, 32);
  assert.equal(hashes.sha1.length, 40);
  assert.equal(hashes.sha256.length, 64);
  assert.equal(hashes.sha512.length, 128);
  assert.equal(hashes.blake3.length, 64);
  assert.ok(hashes.fuzzyHash && hashes.fuzzyHash.length > 0);
  assert.ok(hashes.fuzzyHashAlgo?.startsWith('ms-fuzzy-v1'));

  // Minimal ELF64 x86_64 header
  const elf = Buffer.alloc(64);
  Buffer.from([0x7f, 0x45, 0x4c, 0x46, 2, 1, 1, 0]).copy(elf, 0);
  elf.writeUInt16LE(2, 16); // ET_EXEC
  elf.writeUInt16LE(0x3e, 18); // x86_64
  const binReport = analyzeBinaryHeader(elf, 'sample.elf');
  assert.equal(binReport.format, 'ELF');
  assert.equal(binReport.architecture, 'x86-64');

  // Extended format: SQLite magic
  const sqlite = Buffer.alloc(100);
  Buffer.from('SQLite format 3\0').copy(sqlite, 0);
  sqlite.writeUInt16BE(4096, 16);
  const ext = inspectExtendedFormat(sqlite, 'test.sqlite');
  assert.ok(ext && ext.kind === 'sqlite');
});
