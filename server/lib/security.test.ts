import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import { after, before, describe, it } from 'node:test';
import zlib from 'node:zlib';
import { createApiApp } from '../app';
import { crc32 } from './forensics/stats';

function makeTinyPng(): Buffer {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const makeChunk = (type: string, data: Buffer): Buffer => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length, 0);
    const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const crcBuf = Buffer.alloc(4);
    crcBuf.writeUInt32BE(crc32(body), 0);
    return Buffer.concat([len, body, crcBuf]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(8, 0);
  ihdr.writeUInt32BE(8, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  const raw = Buffer.alloc(8 * (1 + 8 * 3), 64);
  for (let y = 0; y < 8; y += 1) raw[y * (1 + 8 * 3)] = 0;
  return Buffer.concat([
    sig,
    makeChunk('IHDR', ihdr),
    makeChunk('IDAT', zlib.deflateSync(raw)),
    makeChunk('IEND', Buffer.alloc(0)),
  ]);
}

async function startTempServer(app: ReturnType<typeof createApiApp>): Promise<{ server: http.Server; url: string }> {
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address() as { port: number };
  return { server, url: `http://127.0.0.1:${addr.port}` };
}

async function closeServer(server: http.Server | undefined): Promise<void> {
  if (!server) return;
  await new Promise<void>((resolve) => server.close(() => resolve()));
}

describe('Security, Ownership, SSE, and Health Checks', () => {
  let prodServer: http.Server;
  let prodUrl: string;
  let prevNodeEnv: string | undefined;

  before(async () => {
    prevNodeEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';
    const app = createApiApp();
    const started = await startTempServer(app);
    prodServer = started.server;
    prodUrl = started.url;
  });

  after(async () => {
    await closeServer(prodServer);
    if (prevNodeEnv === undefined) {
      delete process.env.NODE_ENV;
    } else {
      process.env.NODE_ENV = prevNodeEnv;
    }
  });

  it('sends strict production Helmet CSP and X-Frame-Options: SAMEORIGIN', async () => {
    const res = await fetch(`${prodUrl}/api/health`);
    assert.equal(res.status, 200);

    const csp = res.headers.get('content-security-policy');
    assert.ok(csp, 'Expected Content-Security-Policy header in production');
    assert.match(csp, /default-src 'self'/);
    assert.match(csp, /script-src 'self'/);
    assert.match(csp, /style-src 'self' 'unsafe-inline' https:\/\/fonts\.googleapis\.com/);
    assert.match(csp, /font-src https:\/\/fonts\.gstatic\.com/);
    assert.match(csp, /img-src 'self' data: blob: https:\/\/tile\.openstreetmap\.org/);
    assert.match(csp, /connect-src 'self'/);
    assert.match(csp, /frame-ancestors 'self'/);

    assert.equal(res.headers.get('x-frame-options'), 'SAMEORIGIN');
  });

  it('reports toolStatus, jobStore, and pixelDetector modes in /api/health', async () => {
    const res = await fetch(`${prodUrl}/api/health`);
    assert.equal(res.status, 200);
    const body = (await res.json()) as {
      status: string;
      toolStatus?: {
        exiftool?: { available: boolean; version: string | null };
        ffmpeg?: { available: boolean; version: string | null };
        ffprobe?: { available: boolean; version: string | null };
      };
      jobStore?: string;
      pixelDetector?: string;
    };
    assert.equal(body.status, 'ok');
    assert.ok(body.toolStatus, 'Expected toolStatus on /api/health');
    assert.equal(typeof body.toolStatus?.exiftool?.available, 'boolean');
    assert.equal(typeof body.toolStatus?.ffmpeg?.available, 'boolean');
    assert.equal(typeof body.toolStatus?.ffprobe?.available, 'boolean');
    assert.ok(typeof body.jobStore === 'string' && body.jobStore.length > 0);
    assert.ok(typeof body.pixelDetector === 'string' && body.pixelDetector.length > 0);
  });

  it('enforces owner tokens (404 on missing/wrong token) across upload session routes and accepts header or cookie', async () => {
    const pngBuf = makeTinyPng();
    const sha256 = crypto.createHash('sha256').update(pngBuf).digest('hex');

    const initRes = await fetch(`${prodUrl}/api/upload/init`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        fileName: 'owned.png',
        sizeBytes: pngBuf.length,
        mimeType: 'image/png',
        expectedSha256: sha256,
      }),
    });
    assert.equal(initRes.status, 201);
    const ownerToken = initRes.headers.get('x-owner-token');
    const setCookie = initRes.headers.get('set-cookie') ?? '';
    assert.ok(ownerToken && ownerToken.length >= 16, 'Expected X-Owner-Token header on /upload/init');
    assert.match(setCookie, /metascope_owner=/);
    assert.match(setCookie, /HttpOnly/i);
    assert.match(setCookie, /SameSite=Lax/i);
    const cookiePair = setCookie.split(';')[0];

    const { uploadId } = (await initRes.json()) as { uploadId: string };
    const wrongToken = 'wrong-token-value-that-is-long-enough-12345';

    // Missing token -> 404 (not 403)
    assert.equal((await fetch(`${prodUrl}/api/upload/${uploadId}`)).status, 404);
    assert.equal(
      (
        await fetch(`${prodUrl}/api/upload/${uploadId}/chunk/0`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/octet-stream' },
          body: new Uint8Array(pngBuf),
        })
      ).status,
      404
    );
    assert.equal((await fetch(`${prodUrl}/api/upload/${uploadId}/complete`, { method: 'POST' })).status, 404);
    assert.equal((await fetch(`${prodUrl}/api/upload/${uploadId}`, { method: 'DELETE' })).status, 404);

    // Wrong token -> 404 (not 403)
    assert.equal(
      (await fetch(`${prodUrl}/api/upload/${uploadId}`, { headers: { 'X-Owner-Token': wrongToken } })).status,
      404
    );
    assert.equal(
      (
        await fetch(`${prodUrl}/api/upload/${uploadId}/chunk/0`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/octet-stream', 'X-Owner-Token': wrongToken },
          body: new Uint8Array(pngBuf),
        })
      ).status,
      404
    );
    assert.equal(
      (
        await fetch(`${prodUrl}/api/upload/${uploadId}/complete`, {
          method: 'POST',
          headers: { 'X-Owner-Token': wrongToken },
        })
      ).status,
      404
    );
    assert.equal(
      (
        await fetch(`${prodUrl}/api/upload/${uploadId}`, {
          method: 'DELETE',
          headers: { 'X-Owner-Token': wrongToken },
        })
      ).status,
      404
    );

    // Valid Cookie works for GET status and chunk upload
    assert.equal((await fetch(`${prodUrl}/api/upload/${uploadId}`, { headers: { Cookie: cookiePair } })).status, 200);
    const putRes = await fetch(`${prodUrl}/api/upload/${uploadId}/chunk/0`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/octet-stream', Cookie: cookiePair },
      body: new Uint8Array(pngBuf),
    });
    assert.equal(putRes.status, 200);

    // Valid X-Owner-Token works for DELETE
    const delRes = await fetch(`${prodUrl}/api/upload/${uploadId}`, {
      method: 'DELETE',
      headers: { 'X-Owner-Token': ownerToken },
    });
    assert.equal(delRes.status, 200);
  });

  it('enforces owner tokens on job routes, never leaks ownerTokenHash, and streams Redis-less SSE cleanly', async () => {
    const pngBuf = makeTinyPng();
    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(pngBuf)], { type: 'image/png' }), 'sse-owned.png');

    const startRes = await fetch(`${prodUrl}/api/inspect`, { method: 'POST', body: form });
    assert.equal(startRes.status, 202);
    const ownerToken = startRes.headers.get('x-owner-token');
    assert.ok(ownerToken && ownerToken.length >= 16);
    const { jobId } = (await startRes.json()) as { jobId: string };
    const wrongToken = 'wrong-job-token-value-long-enough-99999';

    // Missing/wrong tokens -> 404 (not 403)
    assert.equal((await fetch(`${prodUrl}/api/jobs/${jobId}`)).status, 404);
    assert.equal((await fetch(`${prodUrl}/api/jobs/${jobId}`, { headers: { 'X-Owner-Token': wrongToken } })).status, 404);
    assert.equal((await fetch(`${prodUrl}/api/jobs/${jobId}/cancel`, { method: 'POST' })).status, 404);
    assert.equal(
      (await fetch(`${prodUrl}/api/jobs/${jobId}/cancel`, { method: 'POST', headers: { 'X-Owner-Token': wrongToken } }))
        .status,
      404
    );
    assert.equal((await fetch(`${prodUrl}/api/jobs/${jobId}/events`)).status, 404);
    assert.equal(
      (await fetch(`${prodUrl}/api/jobs/${jobId}/events`, { headers: { 'X-Owner-Token': wrongToken } })).status,
      404
    );

    // Redis-less SSE stream emits valid JSON events without ownerTokenHash and closes on terminal state
    const sseRes = await fetch(`${prodUrl}/api/jobs/${jobId}/events`, {
      headers: { 'X-Owner-Token': ownerToken, Accept: 'text/event-stream' },
    });
    assert.equal(sseRes.status, 200);
    assert.match(sseRes.headers.get('content-type') ?? '', /text\/event-stream/);
    const sseText = await sseRes.text();
    assert.equal(sseText.includes('ownerTokenHash'), false, 'SSE stream must never leak ownerTokenHash');

    const dataLines = sseText
      .split('\n')
      .filter((line) => line.startsWith('data: '))
      .map((line) => JSON.parse(line.slice(6)) as { status?: string; ownerTokenHash?: string });
    assert.ok(dataLines.length >= 1, 'Expected at least one SSE event');
    const lastEvent = dataLines[dataLines.length - 1];
    assert.ok(
      lastEvent.status === 'done' || lastEvent.status === 'error' || lastEvent.status === 'cancelled',
      `Expected terminal SSE status, got: ${lastEvent.status}`
    );

    // GET /api/jobs/:id with valid token returns 200 and omits ownerTokenHash
    const jobRes = await fetch(`${prodUrl}/api/jobs/${jobId}`, {
      headers: { 'X-Owner-Token': ownerToken },
    });
    assert.equal(jobRes.status, 200);
    const jobText = await jobRes.text();
    assert.equal(jobText.includes('ownerTokenHash'), false, 'Job response must never leak ownerTokenHash');

    // POST /api/jobs/:id/cancel with valid token returns 200
    const cancelRes = await fetch(`${prodUrl}/api/jobs/${jobId}/cancel`, {
      method: 'POST',
      headers: { 'X-Owner-Token': ownerToken },
    });
    assert.equal(cancelRes.status, 200);
  });
});
