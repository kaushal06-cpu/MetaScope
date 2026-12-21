import assert from 'node:assert/strict';
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { exiftool } from 'exiftool-vendored';
import { generateCorpus } from './make-corpus';

interface ServerHandle {
  baseUrl: string;
  uploadDir: string;
  stop: () => Promise<void>;
}

async function getFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      server.close(() => {
        if (addr && typeof addr === 'object') resolve(addr.port);
        else reject(new Error('Could not allocate free port'));
      });
    });
    server.on('error', reject);
  });
}

async function startServer(envOverrides: Record<string, string>): Promise<ServerHandle> {
  const port = await getFreePort();
  const uploadDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ms-e2e-uploads-'));
  const baseUrl = `http://127.0.0.1:${port}`;
  let logs = '';

  const child: ChildProcess = spawn('node', ['dist/server.js'], {
    env: {
      ...process.env,
      PORT: String(port),
      MAX_UPLOAD_MB: '8',
      RATE_LIMIT_MAX_API: '10000',
      RATE_LIMIT_MAX_INSPECT: '1000',
      RATE_LIMIT_MAX_REPORT: '1000',
      TEMP_DIR: uploadDir,
      UPLOAD_DIR: uploadDir,
      ...envOverrides,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout?.on('data', (chunk: Buffer) => {
    logs += chunk.toString('utf8');
  });
  child.stderr?.on('data', (chunk: Buffer) => {
    logs += chunk.toString('utf8');
  });

  const deadline = Date.now() + 20_000;
  let healthy = false;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${baseUrl}/api/health`);
      if (res.ok) {
        healthy = true;
        break;
      }
    } catch {
      // Wait for boot
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  if (!healthy) {
    child.kill('SIGKILL');
    await fs.rm(uploadDir, { recursive: true, force: true });
    throw new Error(`Server failed to become healthy on ${baseUrl}. Logs:\n${logs}`);
  }

  return {
    baseUrl,
    uploadDir,
    stop: async () => {
      if (!child.killed && child.exitCode === null) {
        child.kill('SIGTERM');
        await new Promise<void>((resolve) => {
          const timer = setTimeout(() => {
            if (child.exitCode === null) child.kill('SIGKILL');
            resolve();
          }, 5000);
          child.once('exit', () => {
            clearTimeout(timer);
            resolve();
          });
        });
      }
      await fs.rm(uploadDir, { recursive: true, force: true });
    },
  };
}

async function uploadAndInspect(
  baseUrl: string,
  filePath: string,
  filename?: string,
  mimeType?: string,
  timeoutMs = 120_000
): Promise<{ status: number; body: Record<string, any> }> {
  const buf = await fs.readFile(filePath);
  const name = filename ?? path.basename(filePath);
  const form = new FormData();
  const blob = new Blob([new Uint8Array(buf)], mimeType ? { type: mimeType } : undefined);
  form.append('file', blob, name);

  const res = await fetch(`${baseUrl}/api/inspect`, { method: 'POST', body: form });
  const ownerToken = res.headers.get('x-owner-token') ?? '';
  const body = (await res.json()) as Record<string, any>;

  if (res.status === 202 && body.jobId) {
    const deadline = Date.now() + timeoutMs;
    const jobHeaders: Record<string, string> = ownerToken ? { 'X-Owner-Token': ownerToken } : {};
    while (Date.now() < deadline) {
      const jr = await fetch(`${baseUrl}/api/jobs/${body.jobId}`, { headers: jobHeaders });
      if (jr.status === 429) {
        await new Promise((r) => setTimeout(r, 300));
        continue;
      }
      if (!jr.ok) {
        throw new Error(`Polling job ${body.jobId} for ${name} returned HTTP ${jr.status}: ${await jr.text()}`);
      }
      const jb = (await jr.json()) as Record<string, any>;
      if (jb.status === 'done') return { status: 200, body: jb.result };
      if (jb.status === 'error') {
        const errStatus =
          jb.code === 'CORRUPT_FILE' || jb.code === 'EXTENSION_MISMATCH'
            ? 422
            : jb.code === 'UNSUPPORTED_TYPE'
              ? 415
              : jb.code === 'EMPTY_FILE'
                ? 400
                : 500;
        return { status: errStatus, body: jb };
      }
      await new Promise((r) => setTimeout(r, 250));
    }
    throw new Error(`Job ${body.jobId} timed out for ${name}`);
  }

  return { status: res.status, body };
}

function extractPdfText(pdfBuffer: Buffer): string {
  const parts: string[] = [pdfBuffer.toString('latin1')];
  const streamMarker = Buffer.from('stream');
  const endMarker = Buffer.from('endstream');
  let pos = 0;
  while (pos < pdfBuffer.length) {
    const start = pdfBuffer.indexOf(streamMarker, pos);
    if (start === -1) break;
    let dataStart = start + streamMarker.length;
    if (pdfBuffer[dataStart] === 0x0d && pdfBuffer[dataStart + 1] === 0x0a) dataStart += 2;
    else if (pdfBuffer[dataStart] === 0x0a) dataStart += 1;
    const end = pdfBuffer.indexOf(endMarker, dataStart);
    if (end === -1) break;
    const raw = pdfBuffer.subarray(dataStart, end);
    try {
      parts.push(zlib.inflateSync(raw).toString('latin1'));
    } catch {
      parts.push(raw.toString('latin1'));
    }
    pos = end + endMarker.length;
  }
  const combined = parts.join('\n');
  const tjDecoded = combined.replace(/\[([^\]]*)\]\s*TJ/g, (_, body: string) => {
    const hexChunks = [...body.matchAll(/<([0-9A-Fa-f]+)>/g)].map((m) => m[1]);
    if (hexChunks.length > 0) {
      return hexChunks.map((h) => Buffer.from(h, 'hex').toString('latin1')).join('');
    }
    const litChunks = [...body.matchAll(/\(([^)]*)\)/g)].map((m) => m[1]);
    return litChunks.join('');
  });
  const hexDecoded = combined.replace(/<([0-9A-Fa-f]{4,})>/g, (_, hex: string) => {
    try {
      return Buffer.from(hex, 'hex').toString('latin1');
    } catch {
      return '';
    }
  });
  return `${combined}\n${tjDecoded}\n${hexDecoded}`;
}

function sha256Of(buf: Buffer): string {
  return crypto.createHash('sha256').update(buf).digest('hex');
}
function md5Of(buf: Buffer): string {
  return crypto.createHash('md5').update(buf).digest('hex');
}

async function run(): Promise<void> {
  console.log('1) Building production client & server...');
  execFileSync('npm', ['run', 'build'], { stdio: 'inherit' });

  const corpusDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ms-corpus-'));
  try {
    console.log('2) Generating reproducible test corpus...');
    await generateCorpus(corpusDir);

    // === STRICT MODE ===
    console.log('3) Testing STRICT mode (STRICT_VALIDATION=true, UPLOAD_POLICY=strict, MAX_UPLOAD_MB=8)...');
    const strictServer = await startServer({
      NODE_ENV: 'production',
      STRICT_VALIDATION: 'true',
      UPLOAD_POLICY: 'strict',
    });

    try {
      // mp4_meta.mp4 matches ffprobe
      const mp4Path = path.join(corpusDir, 'mp4_meta.mp4');
      const probeJson = JSON.parse(
        execFileSync('ffprobe', ['-v', 'quiet', '-print_format', 'json', '-show_format', '-show_streams', mp4Path], {
          encoding: 'utf8',
        })
      );
      const probeVideo = probeJson.streams.find((s: any) => s.codec_type === 'video');
      const mp4Res = await uploadAndInspect(strictServer.baseUrl, mp4Path, 'mp4_meta.mp4', 'video/mp4');
      assert.equal(mp4Res.status, 200, 'mp4_meta.mp4 should succeed');
      assert.equal(mp4Res.body.video.width, probeVideo.width);
      assert.equal(mp4Res.body.video.height, probeVideo.height);
      assert.equal(String(mp4Res.body.video.videoCodec).toLowerCase(), String(probeVideo.codec_name).toLowerCase());
      assert.ok(Math.abs(mp4Res.body.video.durationSeconds - Number(probeJson.format.duration)) < 0.25);
      assert.equal(mp4Res.body.video.tags?.title, 'MetaScope E2E Test Clip');
      const mp4Bytes = await fs.readFile(mp4Path);
      assert.equal(mp4Res.body.file.sha256, sha256Of(mp4Bytes));
      assert.equal(mp4Res.body.file.md5, md5Of(mp4Bytes));
      console.log('  ✓ mp4_meta.mp4 matches ffprobe and local SHA-256/MD5');

      // x_QuickTime.mov (ExifTool t/images) -> deviceMake = PENTAX DIGITAL CAMERA
      const qtPath = path.join(corpusDir, 'x_QuickTime.mov');
      const qtRes = await uploadAndInspect(strictServer.baseUrl, qtPath, 'x_QuickTime.mov', 'video/quicktime');
      assert.equal(qtRes.status, 200, `x_QuickTime.mov should succeed, got ${qtRes.status}: ${JSON.stringify(qtRes.body)}`);
      assert.equal(qtRes.body.video?.deviceMake, 'PENTAX DIGITAL CAMERA');
      console.log('  ✓ x_QuickTime.mov parses deviceMake = PENTAX DIGITAL CAMERA');

      // Corrupt files -> 422 CORRUPT_FILE in strict mode
      for (const name of ['corrupt.jpg', 'magic_only.jpg', 'truncated.mp4', 'corrupt.pdf', 'corrupt.docx']) {
        const res = await uploadAndInspect(strictServer.baseUrl, path.join(corpusDir, name), name);
        assert.equal(res.status, 422, `${name} expected 422 in strict mode, got ${res.status} (${JSON.stringify(res.body)})`);
        assert.equal(res.body.code, 'CORRUPT_FILE', `${name} expected CORRUPT_FILE`);
        assert.ok(res.body.requestId || res.body.id, `${name} error missing requestId`);
      }
      console.log('  ✓ corrupt/truncated/magic-only fixtures rejected 422 CORRUPT_FILE');

      // Disguised binaries/scripts/unsupported -> 415 or 422 in strict mode
      for (const name of ['fake_elf.jpg', 'fake_mz.pdf', 'script.png', 'malware.exe', 'notes.xyz']) {
        const res = await uploadAndInspect(strictServer.baseUrl, path.join(corpusDir, name), name);
        assert.ok(
          res.status === 415 || res.status === 422,
          `${name} expected 415 or 422 in strict mode, got ${res.status}: ${JSON.stringify(res.body)}`
        );
        assert.ok(
          res.body.code === 'UNSUPPORTED_TYPE' || res.body.code === 'EXTENSION_MISMATCH',
          `${name} unexpected code: ${res.body.code}`
        );
      }
      console.log('  ✓ fake ELF/MZ, script.png, malware.exe, notes.xyz rejected 415/422');

      // empty.jpg -> 400 EMPTY_FILE
      const emptyRes = await uploadAndInspect(strictServer.baseUrl, path.join(corpusDir, 'empty.jpg'), 'empty.jpg', 'image/jpeg');
      assert.equal(emptyRes.status, 400);
      assert.equal(emptyRes.body.code, 'EMPTY_FILE');
      assert.ok(emptyRes.body.requestId);
      console.log('  ✓ empty.jpg rejected 400 EMPTY_FILE');

      // 9 MB with 8 MB limit -> 413 naming 8 MB
      const overRes = await uploadAndInspect(strictServer.baseUrl, path.join(corpusDir, 'oversize_9mb.jpg'), 'oversize_9mb.jpg', 'image/jpeg');
      assert.equal(overRes.status, 413, `oversize_9mb expected 413, got ${overRes.status}`);
      assert.match(String(overRes.body.error), /8 MB/, `Expected error message naming "8 MB", got: ${overRes.body.error}`);
      assert.ok(overRes.body.requestId);
      console.log('  ✓ oversize_9mb.jpg rejected 413 naming 8 MB');

      // Malformed EXIF warning
      const malExif = await uploadAndInspect(strictServer.baseUrl, path.join(corpusDir, 'malformed_exif.jpg'), 'malformed_exif.jpg', 'image/jpeg');
      assert.equal(malExif.status, 200);
      assert.ok(
        malExif.body.insights.some((i: any) => i.id === 'malformed-exif-warning' || /malformed|exif/i.test(i.title)),
        'malformed_exif.jpg should emit a warning insight'
      );
      console.log('  ✓ malformed_exif.jpg emits warning insight');

      // Stripped photo -> authoritative no_ai_evidence, metadata sub-result no_provenance_data
      const strippedRes = await uploadAndInspect(strictServer.baseUrl, path.join(corpusDir, 'stripped_1200.jpg'), 'stripped_1200.jpg', 'image/jpeg');
      assert.equal(strippedRes.status, 200);
      assert.equal(strippedRes.body.aiDetection?.verdict, strippedRes.body.aiDetection?.layers?.finalVerdict);
      assert.equal(strippedRes.body.aiDetection?.verdict, 'no_ai_evidence');
      assert.equal(strippedRes.body.aiDetection?.metadataVerdict, 'no_provenance_data');
      console.log('  ✓ stripped_1200.jpg -> verdict=no_ai_evidence (metadata=no_provenance_data)');

      // A1111 PNG -> authoritative verdict matches finalVerdict, Layer A "AI markers found", label always states self-declared, unverified
      const a1111Res = await uploadAndInspect(strictServer.baseUrl, path.join(corpusDir, 'a1111.png'), 'a1111.png', 'image/png');
      assert.equal(a1111Res.status, 200);
      assert.equal(a1111Res.body.aiDetection?.verdict, a1111Res.body.aiDetection?.layers?.finalVerdict);
      assert.equal(a1111Res.body.aiDetection?.verdictLabel, a1111Res.body.aiDetection?.layers?.finalVerdictLabel);
      assert.equal(a1111Res.body.aiDetection?.metadataVerdict, 'ai_markers_found');
      assert.equal(a1111Res.body.aiDetection?.layers?.provenance?.label, 'AI markers found');
      assert.match(a1111Res.body.aiDetection?.verdictLabel ?? '', /^AI markers found \(self-declared, unverified\)/);
      console.log('  ✓ a1111.png -> consistent verdict + "AI markers found (self-declared, unverified)"');

      // ComfyUI PNG -> authoritative verdict matches finalVerdict, label always states self-declared, unverified
      const comfyRes = await uploadAndInspect(strictServer.baseUrl, path.join(corpusDir, 'comfyui.png'), 'comfyui.png', 'image/png');
      assert.equal(comfyRes.status, 200);
      assert.equal(comfyRes.body.aiDetection?.verdict, comfyRes.body.aiDetection?.layers?.finalVerdict);
      assert.equal(comfyRes.body.aiDetection?.verdictLabel, comfyRes.body.aiDetection?.layers?.finalVerdictLabel);
      assert.equal(comfyRes.body.aiDetection?.metadataVerdict, 'ai_markers_found');
      assert.match(comfyRes.body.aiDetection?.verdictLabel ?? '', /^AI markers found \(self-declared, unverified\)/);
      console.log('  ✓ comfyui.png -> consistent verdict + "AI markers found (self-declared, unverified)"');

      // Forged conflict JPEG -> authoritative inconclusive with hasConflict, metadata sub-result conflicting_signals
      const conflictRes = await uploadAndInspect(strictServer.baseUrl, path.join(corpusDir, 'forged_conflict.jpg'), 'forged_conflict.jpg', 'image/jpeg');
      assert.equal(conflictRes.status, 200);
      assert.equal(conflictRes.body.aiDetection?.verdict, conflictRes.body.aiDetection?.layers?.finalVerdict);
      assert.equal(conflictRes.body.aiDetection?.verdictLabel, conflictRes.body.aiDetection?.layers?.finalVerdictLabel);
      assert.equal(conflictRes.body.aiDetection?.verdict, 'inconclusive');
      assert.equal(conflictRes.body.aiDetection?.layers?.hasConflict, true);
      assert.equal(conflictRes.body.aiDetection?.metadataVerdict, 'conflicting_signals');
      console.log('  ✓ forged_conflict.jpg -> inconclusive + hasConflict (metadata=conflicting_signals)');

      // Caption mentioning Midjourney -> NO AI marker
      const captionRes = await uploadAndInspect(strictServer.baseUrl, path.join(corpusDir, 'caption_midjourney.jpg'), 'caption_midjourney.jpg', 'image/jpeg');
      assert.equal(captionRes.status, 200);
      assert.equal(captionRes.body.aiDetection?.verdict, captionRes.body.aiDetection?.layers?.finalVerdict);
      assert.notEqual(captionRes.body.aiDetection?.metadataVerdict, 'ai_markers_found');
      assert.notEqual(captionRes.body.aiDetection?.metadataVerdict, 'conflicting_signals');
      console.log('  ✓ caption_midjourney.jpg -> no AI marker verdict');

      // Valid WAV, DOCX, PDF (in ALLOWED_EXTENSIONS)
      for (const name of ['sample.wav', 'sample.docx', 'sample.pdf']) {
        const res = await uploadAndInspect(strictServer.baseUrl, path.join(corpusDir, name), name);
        assert.equal(res.status, 200, `${name} should succeed`);
        const raw = await fs.readFile(path.join(corpusDir, name));
        assert.equal(res.body.file.sha256, sha256Of(raw));
        assert.equal(res.body.file.md5, md5Of(raw));
      }
      // Generic ZIP is outside ALLOWED_EXTENSIONS -> 415 UNSUPPORTED_TYPE in strict mode
      const zipStrictRes = await uploadAndInspect(strictServer.baseUrl, path.join(corpusDir, 'sample.zip'), 'sample.zip');
      assert.equal(zipStrictRes.status, 415);
      assert.equal(zipStrictRes.body.code, 'UNSUPPORTED_TYPE');
      console.log('  ✓ sample.wav, sample.docx, sample.pdf verified; sample.zip rejected 415 in strict mode');

      // Malformed JSON to /api/report/pdf and /api/inspect/paste -> 400 INVALID_JSON
      for (const endpoint of ['/api/report/pdf', '/api/inspect/paste']) {
        const badJsonRes = await fetch(`${strictServer.baseUrl}${endpoint}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: '{invalid json',
        });
        const badJsonBody = (await badJsonRes.json()) as Record<string, any>;
        assert.equal(badJsonRes.status, 400, `${endpoint} expected 400`);
        assert.equal(badJsonBody.code, 'INVALID_JSON', `${endpoint} expected INVALID_JSON`);
        assert.ok(badJsonBody.requestId, `${endpoint} missing requestId`);
      }
      console.log('  ✓ malformed JSON to /api/report/pdf & /api/inspect/paste -> 400 INVALID_JSON');

      // Oversized JSON (>15 MB) -> 413 PAYLOAD_TOO_LARGE
      const bigJson = JSON.stringify({ pad: 'a'.repeat(16 * 1024 * 1024) });
      const bigJsonRes = await fetch(`${strictServer.baseUrl}/api/report/pdf`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: bigJson,
      });
      const bigJsonBody = (await bigJsonRes.json()) as Record<string, any>;
      assert.equal(bigJsonRes.status, 413);
      assert.equal(bigJsonBody.code, 'PAYLOAD_TOO_LARGE');
      assert.ok(bigJsonBody.requestId);
      console.log('  ✓ oversized JSON body -> 413 PAYLOAD_TOO_LARGE');

      // /api/upload/init empty file -> 400 EMPTY_FILE
      const initEmptyRes = await fetch(`${strictServer.baseUrl}/api/upload/init`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ fileName: 'empty.jpg', sizeBytes: 0, mimeType: 'image/jpeg' }),
      });
      const initEmptyBody = (await initEmptyRes.json()) as Record<string, any>;
      assert.equal(initEmptyRes.status, 400);
      assert.equal(initEmptyBody.code, 'EMPTY_FILE');
      assert.ok(initEmptyBody.requestId);
      console.log('  ✓ /api/upload/init 0 bytes -> 400 EMPTY_FILE');

      // /api/upload/init oversize (9 MB > 8 MB limit) -> 413 naming 8 MB
      const initOverRes = await fetch(`${strictServer.baseUrl}/api/upload/init`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ fileName: 'big.jpg', sizeBytes: 9 * 1024 * 1024, mimeType: 'image/jpeg' }),
      });
      const initOverBody = (await initOverRes.json()) as Record<string, any>;
      assert.equal(initOverRes.status, 413);
      assert.equal(initOverBody.code, 'FILE_TOO_LARGE');
      assert.match(String(initOverBody.error), /8 MB/, `Expected 8 MB in upload/init error, got: ${initOverBody.error}`);
      assert.ok(initOverBody.requestId);
      console.log('  ✓ /api/upload/init 9 MB -> 413 FILE_TOO_LARGE naming 8 MB');

      // Redacted PDF -> ZERO sentinel values
      const camRes = await uploadAndInspect(strictServer.baseUrl, path.join(corpusDir, 'camera_exif.jpg'), 'camera_exif.jpg', 'image/jpeg');
      assert.equal(camRes.status, 200);
      const pdfRes = await fetch(`${strictServer.baseUrl}/api/report/pdf`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          report: camRes.body,
          hideSensitive: true,
          includeThumbnail: false,
          includeMap: false,
        }),
      });
      assert.equal(pdfRes.status, 200);
      const pdfText = extractPdfText(Buffer.from(await pdfRes.arrayBuffer()));
      for (const sentinel of [
        'SENTINEL_MAKE_CANONX',
        'SENTINEL_MODEL_R99',
        'SENTINEL_BODY_SN_9001',
        'SENTINEL_LENS_MAKE_PRIME',
        'SENTINEL_LENS_MODEL_50MM_F12',
        'SENTINEL_LENS_SN_4002',
        'SENTINEL_ARTIST_TEST',
        '37.7749',
        '-122.4194',
      ]) {
        assert.equal(pdfText.includes(sentinel), false, `Sentinel "${sentinel}" leaked in redacted PDF!`);
      }
      console.log('  ✓ redacted PDF contains zero sentinel values');

      // 36 parallel uploads with zero cross-contamination
      const poolFiles = ['stripped_1200.jpg', 'a1111.png', 'comfyui.png', 'sample.pdf', 'sample.wav', 'sample.docx'];
      const expectedHashes = new Map<string, string>();
      for (const f of poolFiles) {
        expectedHashes.set(f, sha256Of(await fs.readFile(path.join(corpusDir, f))));
      }
      const parallelJobs = Array.from({ length: 36 }, (_, idx) => {
        const f = poolFiles[idx % poolFiles.length];
        return uploadAndInspect(strictServer.baseUrl, path.join(corpusDir, f), f).then((res) => ({ f, res }));
      });
      const parallelResults = await Promise.all(parallelJobs);
      for (const { f, res } of parallelResults) {
        assert.equal(res.status, 200, `parallel upload ${f} failed`);
        assert.equal(res.body.file.name, f, 'cross-contaminated filename');
        assert.equal(res.body.file.sha256, expectedHashes.get(f), `cross-contaminated hash for ${f}`);
      }
      console.log('  ✓ 36 parallel uploads completed with zero cross-contamination');

      // No leftover files in upload dir
      const leftover = await fs.readdir(strictServer.uploadDir);
      assert.equal(leftover.length, 0, `Expected empty upload dir, found: ${leftover.join(', ')}`);
      console.log('  ✓ zero leftover temp files in upload dir');
    } finally {
      await strictServer.stop();
    }

    // === NON-STRICT / INSPECT-ONLY MODE ===
    console.log('4) Testing NON-STRICT / INSPECT-ONLY mode...');
    const laxServer = await startServer({
      NODE_ENV: 'development',
      STRICT_VALIDATION: 'false',
      UPLOAD_POLICY: 'inspect-only',
    });

    try {
      for (const name of ['corrupt.jpg', 'magic_only.jpg', 'truncated.mp4', 'corrupt.pdf', 'corrupt.docx']) {
        const res = await uploadAndInspect(laxServer.baseUrl, path.join(corpusDir, name), name);
        assert.equal(res.status, 200, `${name} expected 200 in non-strict mode, got ${res.status}`);
        assert.ok(
          res.body.validity?.status === 'damaged' || res.body.validity?.status === 'unreadable',
          `${name} expected damaged/unreadable validity, got ${JSON.stringify(res.body.validity)}`
        );
        assert.ok(
          (res.body.integrityReport?.score ?? 100) <= 40,
          `${name} expected integrity score <= 40, got ${res.body.integrityReport?.score}`
        );
      }
      console.log('  ✓ corrupt fixtures return damaged/unreadable with score <= 40 in non-strict mode');

      for (const name of ['fake_elf.jpg', 'fake_mz.pdf', 'script.png']) {
        const res = await uploadAndInspect(laxServer.baseUrl, path.join(corpusDir, name), name);
        assert.equal(res.status, 200, `${name} expected 200 in inspect-only mode`);
        assert.equal(res.body.file.extensionMismatch, true, `${name} must flag extension mismatch`);
        assert.ok(
          (res.body.integrityReport?.score ?? 100) < 100,
          `${name} must never score integrity 100`
        );
        assert.ok(
          (res.body.integrityReport?.score ?? 100) <= 40,
          `${name} mismatch must cap integrity score <= 40`
        );
      }
      console.log('  ✓ fake_elf.jpg, fake_mz.pdf, script.png flagged mismatch & capped <= 40 in inspect-only mode');

      // Generic ZIP succeeds in inspect-only mode with exact hashes
      const zipLaxPath = path.join(corpusDir, 'sample.zip');
      const zipLaxRes = await uploadAndInspect(laxServer.baseUrl, zipLaxPath, 'sample.zip');
      assert.equal(zipLaxRes.status, 200, 'sample.zip should succeed in inspect-only mode');
      const zipLaxBytes = await fs.readFile(zipLaxPath);
      assert.equal(zipLaxRes.body.file.sha256, sha256Of(zipLaxBytes));
      assert.equal(zipLaxRes.body.file.md5, md5Of(zipLaxBytes));
      console.log('  ✓ sample.zip inspected with matching SHA-256/MD5 in inspect-only mode');

      const leftoverLax = await fs.readdir(laxServer.uploadDir);
      assert.equal(leftoverLax.length, 0, `Expected empty lax upload dir, found: ${leftoverLax.join(', ')}`);
      console.log('  ✓ zero leftover temp files in non-strict upload dir');
    } finally {
      await laxServer.stop();
    }

    // === STRICT MODE WITH OPT-IN ALLOWED_CATEGORIES ===
    console.log('5) Testing STRICT mode with ALLOWED_CATEGORIES=image,video,audio,document,archive,code...');
    const optInServer = await startServer({
      NODE_ENV: 'production',
      STRICT_VALIDATION: 'true',
      UPLOAD_POLICY: 'strict',
      ALLOWED_CATEGORIES: 'image,video,audio,document,archive,code',
    });

    try {
      const zipOptIn = await uploadAndInspect(optInServer.baseUrl, path.join(corpusDir, 'sample.zip'), 'sample.zip');
      assert.equal(zipOptIn.status, 200, 'sample.zip should succeed when archive is in ALLOWED_CATEGORIES');

      const jsonPath = path.join(corpusDir, 'config.json');
      await fs.writeFile(jsonPath, JSON.stringify({ hello: 'world' }, null, 2), 'utf8');
      const jsonOptIn = await uploadAndInspect(optInServer.baseUrl, jsonPath, 'config.json', 'application/json');
      assert.equal(jsonOptIn.status, 200, 'config.json should succeed when code is in ALLOWED_CATEGORIES');
      assert.equal(jsonOptIn.body.category, 'code');

      // Disguised shell script .png must STILL fail EXTENSION_MISMATCH
      const scriptPng = await uploadAndInspect(optInServer.baseUrl, path.join(corpusDir, 'script.png'), 'script.png');
      assert.equal(scriptPng.status, 422);
      assert.equal(scriptPng.body.code, 'EXTENSION_MISMATCH');

      // Executable ELF must STILL fail UNSUPPORTED_TYPE (binary not opted in)
      const elfRes = await uploadAndInspect(optInServer.baseUrl, path.join(corpusDir, 'fake_elf.jpg'), 'fake_elf.jpg');
      assert.equal(elfRes.status, 415);
      assert.equal(elfRes.body.code, 'UNSUPPORTED_TYPE');

      // Unrecognized generic .xyz must STILL fail UNSUPPORTED_TYPE
      const xyzRes = await uploadAndInspect(optInServer.baseUrl, path.join(corpusDir, 'notes.xyz'), 'notes.xyz');
      assert.equal(xyzRes.status, 415);
      assert.equal(xyzRes.body.code, 'UNSUPPORTED_TYPE');

      console.log('  ✓ opt-in archive & code allowed while script.png, fake_elf.jpg, notes.xyz remain blocked');
    } finally {
      await optInServer.stop();
    }

    console.log('ALL E2E CHECKS PASSED!');
  } finally {
    await fs.rm(corpusDir, { recursive: true, force: true });
    await exiftool.end();
  }
}

run().catch((err) => {
  console.error('E2E FAILED:', err);
  process.exitCode = 1;
});
