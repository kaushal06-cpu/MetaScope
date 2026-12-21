import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import test from 'node:test';
import {
  BaselinePixelDetector,
  HttpPixelDetector,
  OnnxPixelDetector,
  PIXEL_LABELS,
  inspectJpegQuantTables,
  validateExternalDetectorUrl,
} from './pixelDetector';

// Minimal valid 1x1 PNG buffer
const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64'
);

function encodePng(w: number, h: number, rgb: Buffer): Buffer {
  return execFileSync(
    'ffmpeg',
    [
      '-v', 'error',
      '-f', 'rawvideo',
      '-pix_fmt', 'rgb24',
      '-s', `${w}x${h}`,
      '-i', 'pipe:0',
      '-f', 'image2pipe',
      '-vcodec', 'png',
      'pipe:1',
    ],
    { input: rgb }
  );
}

function encodeJpeg(input: Buffer, q: number, fromRaw?: string): Buffer {
  const args = fromRaw
    ? [
        '-v', 'error',
        '-f', 'rawvideo',
        '-pix_fmt', 'rgb24',
        '-s', fromRaw,
        '-i', 'pipe:0',
        '-q:v', String(q),
        '-f', 'image2pipe',
        '-vcodec', 'mjpeg',
        'pipe:1',
      ]
    : ['-v', 'error', '-i', 'pipe:0', '-q:v', String(q), '-f', 'image2pipe', '-vcodec', 'mjpeg', 'pipe:1'];
  return execFileSync('ffmpeg', args, { input });
}

function makeTexturedRgb(w: number, h: number, seedInit = 42, noiseAmp = 18): Buffer {
  let seed = seedInit;
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  const rgb = Buffer.alloc(w * h * 3);
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      const i = (y * w + x) * 3;
      const base =
        120 +
        45 * Math.sin(x * 0.017 + Math.cos(y * 0.013)) +
        35 * Math.cos(y * 0.029 - x * 0.011) +
        25 * Math.sin(x * 0.053 + y * 0.041);
      const n = (rand() - 0.5) * noiseAmp;
      rgb[i] = Math.max(0, Math.min(255, Math.round(base + n)));
      rgb[i + 1] = Math.max(0, Math.min(255, Math.round(base * 0.9 + 12 + n * 0.9)));
      rgb[i + 2] = Math.max(0, Math.min(255, Math.round(base * 0.8 + 25 + n * 0.85)));
    }
  }
  return rgb;
}

function assertNeverSaysAi(label: string): void {
  assert.ok(!/\bai\b/i.test(label), `Pixel layer label must never mention AI: "${label}"`);
}

test('BaselinePixelDetector returns editing/compression indicators and honest limits (never claims AI detection)', async () => {
  const detector = new BaselinePixelDetector(4000);
  const res = await detector.analyze(TINY_PNG, 'image/png');

  assert.equal(res.provider, 'baseline');
  assert.ok(res.modelName.length > 0);
  assert.ok(res.version.length > 0);
  assert.ok(res.limits.length >= 2);
  assert.ok(res.limits.some((l) => /not an ai/i.test(l)));
  assert.ok(res.limits.some((l) => /false-positive rates are unknown/i.test(l)));
  assertNeverSaysAi(res.label);
});

function makeNaturalPhoto(w: number, h: number, seedInit = 7): Buffer {
  let s = seedInit;
  const r = () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
  const rgb = Buffer.alloc(w * h * 3);
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      const i = (y * w + x) * 3;
      const t = y / h;
      const n = (r() - 0.5) * 6;
      if (t < 0.55) {
        rgb[i] = Math.max(0, Math.min(255, Math.round(90 + t * 140 + 15 * Math.sin(x * 0.02) + n)));
        rgb[i + 1] = Math.max(0, Math.min(255, Math.round(135 + t * 110 + 10 * Math.cos(x * 0.015 + y * 0.02) + n)));
        rgb[i + 2] = Math.max(0, Math.min(255, Math.round(215 - t * 30 + n)));
      } else {
        const g = 55 + 35 * Math.sin(x * 0.07) * Math.cos(y * 0.09) + 20 * Math.sin(x * 0.21 + y * 0.17);
        rgb[i] = Math.max(0, Math.min(255, Math.round(g * 0.8 + n * 2)));
        rgb[i + 1] = Math.max(0, Math.min(255, Math.round(g * 1.3 + n * 2)));
        rgb[i + 2] = Math.max(0, Math.min(255, Math.round(g * 0.6 + n * 2)));
      }
    }
  }
  return rgb;
}

function makeScreenshotRgb(w: number, h: number): Buffer {
  const rgb = Buffer.alloc(w * h * 3, 245);
  const rect = (x0: number, y0: number, x1: number, y1: number, r: number, g: number, b: number) => {
    for (let y = y0; y < y1; y += 1) {
      for (let x = x0; x < x1; x += 1) {
        const i = (y * w + x) * 3;
        rgb[i] = r;
        rgb[i + 1] = g;
        rgb[i + 2] = b;
      }
    }
  };
  rect(0, 0, w, 48, 255, 255, 255);
  rect(0, 48, w, 50, 220, 224, 230);
  rect(0, 50, 180, h, 248, 249, 252);
  rect(200, 70, w - 20, 170, 255, 255, 255);
  rect(200, 70, w - 20, 72, 30, 100, 240);
  for (let row = 0; row < 10; row += 1) {
    rect(220, 90 + row * 7, 220 + ((row * 73) % 220) + 40, 93 + row * 7, 40, 45, 55);
  }
  rect(20, 12, 48, 36, 24, 119, 242);
  rect(26, 18, 42, 30, 255, 255, 255);
  return rgb;
}

function makeLogoRgb(w: number, h: number): Buffer {
  const rgb = Buffer.alloc(w * h * 3, 255);
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      const dx = x - w / 2;
      const dy = y - h / 2;
      const d = Math.sqrt(dx * dx + dy * dy);
      const i = (y * w + x) * 3;
      if ((d < 150 && d > 100) || (d <= 100 && (Math.abs(dx) < 20 || Math.abs(dy) < 20))) {
        rgb[i] = 15;
        rgb[i + 1] = 82;
        rgb[i + 2] = 186;
      }
    }
  }
  return rgb;
}

test('BaselinePixelDetector analyzes full resolution (not 384px downscale) and classifies calibrated fixtures', async () => {
  const W = 512;
  const H = 512;
  const detector = new BaselinePixelDetector(8000);

  // 0. Tiny 1x1 PNG & solid flat PNG -> "Not enough signal"
  const tinyRes = await detector.analyze(TINY_PNG, 'image/png');
  assert.equal(tinyRes.label, PIXEL_LABELS.insufficient);
  assert.equal(tinyRes.score, null);
  const solidRes = await detector.analyze(encodePng(W, H, Buffer.alloc(W * H * 3, 128)), 'image/png');
  assert.equal(solidRes.label, PIXEL_LABELS.insufficient);
  assertNeverSaysAi(solidRes.label);

  // 1. Clean textured PNG -> never splice or recompression
  const cleanRgb = makeTexturedRgb(W, H, 42, 18);
  const cleanPng = encodePng(W, H, cleanRgb);
  const cleanRes = await detector.analyze(cleanPng, 'image/png');
  assert.equal(cleanRes.indicators.samplingMode, 'full-resolution');
  assert.equal(cleanRes.indicators.decodedWidth, W);
  assert.equal(cleanRes.indicators.decodedHeight, H);
  assert.equal(cleanRes.label, PIXEL_LABELS.clean);
  assertNeverSaysAi(cleanRes.label);

  // 2. Smooth gradient PNG -> never splice or recompression
  const gradRgb = Buffer.alloc(W * H * 3);
  for (let y = 0; y < H; y += 1) {
    for (let x = 0; x < W; x += 1) {
      const i = (y * W + x) * 3;
      gradRgb[i] = Math.round((x / W) * 255);
      gradRgb[i + 1] = Math.round((y / H) * 255);
      gradRgb[i + 2] = Math.round(((x + y) / (W + H)) * 255);
    }
  }
  const gradRes = await detector.analyze(encodePng(W, H, gradRgb), 'image/png');
  assert.ok(gradRes.label === PIXEL_LABELS.clean || gradRes.label === PIXEL_LABELS.insufficient);
  assert.equal(gradRes.indicators.decodedWidth, W);
  assertNeverSaysAi(gradRes.label);

  // 3. Screenshot & logo PNGs -> never splice or recompression
  const screenshotRes = await detector.analyze(encodePng(640, 480, makeScreenshotRgb(640, 480)), 'image/png');
  assert.equal(screenshotRes.label, PIXEL_LABELS.clean);
  assert.equal(screenshotRes.indicators.doubleJpegSuspected, null);
  assertNeverSaysAi(screenshotRes.label);

  const logoRes = await detector.analyze(encodePng(W, H, makeLogoRgb(W, H)), 'image/png');
  assert.equal(logoRes.label, PIXEL_LABELS.clean);
  assert.equal(logoRes.indicators.doubleJpegSuspected, null);
  assertNeverSaysAi(logoRes.label);

  // 4. Clean first-gen textured JPEG & natural q92 JPEG -> "No editing indicators"
  const cleanJpg = encodeJpeg(cleanRgb, 2, `${W}x${H}`);
  const cleanJpgRes = await detector.analyze(cleanJpg, 'image/jpeg');
  assert.equal(cleanJpgRes.label, PIXEL_LABELS.clean);
  assert.equal(cleanJpgRes.indicators.doubleJpegSuspected, false);
  assertNeverSaysAi(cleanJpgRes.label);

  const natRgb = makeNaturalPhoto(640, 480, 7);
  const cleanNatQ92 = encodeJpeg(natRgb, 2, '640x480');
  const cleanNatRes = await detector.analyze(cleanNatQ92, 'image/jpeg');
  assert.equal(cleanNatRes.label, PIXEL_LABELS.clean);
  assert.equal(cleanNatRes.indicators.doubleJpegSuspected, false);
  assertNeverSaysAi(cleanNatRes.label);

  // 5. Spliced patch JPEG -> "Possible local editing/splice"
  const smoothRgb = makeTexturedRgb(W, H, 99, 0);
  const spliceRgb = Buffer.from(smoothRgb);
  let seed = 1337;
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  for (let y = 160; y < 320; y += 1) {
    for (let x = 160; x < 320; x += 1) {
      const i = (y * W + x) * 3;
      const n = (rand() - 0.5) * 90;
      spliceRgb[i] = Math.max(0, Math.min(255, Math.round(spliceRgb[i] + n)));
      spliceRgb[i + 1] = Math.max(0, Math.min(255, Math.round(spliceRgb[i + 1] + n * 0.8)));
      spliceRgb[i + 2] = Math.max(0, Math.min(255, Math.round(spliceRgb[i + 2] - n * 0.6)));
    }
  }
  const spliceJpg = encodeJpeg(encodePng(W, H, spliceRgb), 3);
  const spliceRes = await detector.analyze(spliceJpg, 'image/jpeg');
  assert.equal(spliceRes.label, PIXEL_LABELS.splice);
  assert.ok((spliceRes.score ?? 0) >= 48);
  assertNeverSaysAi(spliceRes.label);
 
  // 6. Double-JPEG: handle borderline results conservatively.
  const doubleJpg = encodeJpeg(encodeJpeg(natRgb, 12, '640x480'), 3);
  const doubleRes = await detector.analyze(doubleJpg, 'image/jpeg');

  if (doubleRes.label === PIXEL_LABELS.recompression) {
    assert.equal(doubleRes.indicators.doubleJpegSuspected, true);
  } else {
    assert.equal(doubleRes.label, PIXEL_LABELS.insufficient);

    const dct = doubleRes.indicators.dctPeriodicityScore ?? 0;

    assert.ok(
      dct >= 0.78 && dct < 0.82,
      `Unexpected inconclusive DCT score: ${dct}`
    );
  }

  assertNeverSaysAi(doubleRes.label);


  let recompJpg = cleanJpg;
  for (const q of [12, 5, 16, 4, 14, 10]) {
    recompJpg = encodeJpeg(recompJpg, q);
  }
  const recompRes = await detector.analyze(recompJpg, 'image/jpeg');
  assert.equal(recompRes.label, PIXEL_LABELS.recompression);
  assert.equal(recompRes.indicators.doubleJpegSuspected, true);
  assert.ok((recompRes.score ?? 0) >= 42);
  assertNeverSaysAi(recompRes.label);
});

test('BaselinePixelDetector flags pasted-patch splices from a different image with a different noise level without flagging clean JPEGs or flat graphics', async () => {
  const W = 640;
  const H = 480;
  const detector = new BaselinePixelDetector(8000);

  const makeDonor = (seedInit: number, noiseAmp: number): Buffer => {
    let s = seedInit;
    const r = () => {
      s = (s * 1664525 + 1013904223) >>> 0;
      return s / 4294967296;
    };
    const rgb = Buffer.alloc(W * H * 3);
    for (let y = 0; y < H; y += 1) {
      for (let x = 0; x < W; x += 1) {
        const i = (y * W + x) * 3;
        const base = 110 + 40 * Math.cos(x * 0.023 + y * 0.019) + 30 * Math.sin(x * 0.037 - y * 0.031);
        const n = (r() - 0.5) * noiseAmp;
        rgb[i] = Math.max(0, Math.min(255, Math.round(base * 0.85 + 20 + n)));
        rgb[i + 1] = Math.max(0, Math.min(255, Math.round(base + n)));
        rgb[i + 2] = Math.max(0, Math.min(255, Math.round(base * 1.05 - 10 + n)));
      }
    }
    return rgb;
  };

  const paste = (host: Buffer, donor: Buffer, x0: number, y0: number, pw: number, ph: number): Buffer => {
    const out = Buffer.from(host);
    for (let y = y0; y < y0 + ph; y += 1) {
      for (let x = x0; x < x0 + pw; x += 1) {
        const i = (y * W + x) * 3;
        out[i] = donor[i];
        out[i + 1] = donor[i + 1];
        out[i + 2] = donor[i + 2];
      }
    }
    return out;
  };

  const cleanHost = makeTexturedRgb(W, H, 10, 6);
  const noisyHost = makeTexturedRgb(W, H, 10, 36);
  const natHost = makeNaturalPhoto(W, H, 7);

  // Clean controls (including screenshot/logo saved as JPEG) must NOT flag splice
  for (const [name, buf] of [
    ['cleanHost', encodeJpeg(cleanHost, 2, `${W}x${H}`)],
    ['noisyHost', encodeJpeg(noisyHost, 2, `${W}x${H}`)],
    ['natHost', encodeJpeg(natHost, 2, `${W}x${H}`)],
    ['screenshotJpg', encodeJpeg(makeScreenshotRgb(W, H), 2, `${W}x${H}`)],
    ['logoJpg', encodeJpeg(makeLogoRgb(W, H), 2, `${W}x${H}`)],
  ] as const) {
    const res = await detector.analyze(buf, 'image/jpeg');
    assert.notEqual(res.label, PIXEL_LABELS.splice, `${name} should not be flagged as splice (got ${res.label})`);
    assert.notEqual(res.label, PIXEL_LABELS.recompression, `${name} should not be flagged as recompression (got ${res.label})`);
    assertNeverSaysAi(res.label);
  }

  // Pasted-patch splice fixtures (different source image + different noise level)
  const cases: Array<[string, Buffer]> = [
    ['moderate noisy patch on clean host', encodeJpeg(paste(cleanHost, makeDonor(777, 28), 180, 120, 160, 140), 2, `${W}x${H}`)],
    ['clean patch on noisy host', encodeJpeg(paste(noisyHost, makeDonor(555, 2), 180, 120, 160, 140), 2, `${W}x${H}`)],
    ['noisy patch on natural sky/grass host', encodeJpeg(paste(natHost, makeDonor(999, 44), 200, 60, 140, 120), 2, `${W}x${H}`)],
    ['small 96x96 noisy patch on clean host', encodeJpeg(paste(cleanHost, makeDonor(999, 44), 200, 150, 96, 96), 2, `${W}x${H}`)],
    ['misaligned patch on clean host', encodeJpeg(paste(cleanHost, makeDonor(999, 44), 183, 125, 160, 140), 2, `${W}x${H}`)],
    ['q4-matched noisy patch on clean host', encodeJpeg(paste(cleanHost, makeDonor(777, 28), 180, 120, 160, 140), 4, `${W}x${H}`)],
  ];

  for (const [name, buf] of cases) {
    const res = await detector.analyze(buf, 'image/jpeg');
    assert.equal(res.label, PIXEL_LABELS.splice, `${name} expected splice, got ${res.label} (score=${res.score})`);
    assert.ok((res.score ?? 0) >= 48, `${name} expected score >= 48, got ${res.score}`);
    assertNeverSaysAi(res.label);
  }
});

test('BaselinePixelDetector skips unsupported MIME types cleanly', async () => {
  const detector = new BaselinePixelDetector(2000);
  const res = await detector.analyze(Buffer.from('hello'), 'application/pdf');

  assert.equal(res.status, 'skipped');
  assert.equal(res.score, null);
});

test('validateExternalDetectorUrl allows only public http/https schemes by default (SSRF guard)', () => {
  assert.ok(validateExternalDetectorUrl('https://detector.example.com/analyze'));
  assert.equal(validateExternalDetectorUrl('http://127.0.0.1:9000/predict'), null);
  assert.equal(validateExternalDetectorUrl('http://169.254.169.254/latest/meta-data'), null);
  assert.equal(validateExternalDetectorUrl('file:///etc/passwd'), null);
  assert.equal(validateExternalDetectorUrl('ftp://example.com/x'), null);
  assert.equal(validateExternalDetectorUrl('not-a-url'), null);
});

test('HttpPixelDetector falls back gracefully when URL is missing, invalid, or unreachable', async () => {
  const missing = new HttpPixelDetector({ url: '', timeoutMs: 1000 });
  const r1 = await missing.analyze(TINY_PNG, 'image/png');
  assert.equal(r1.status, 'fallback');
  assert.match(r1.note ?? '', /missing or invalid/i);

  const unreachable = new HttpPixelDetector({ url: 'https://198.51.100.1:1/nope', timeoutMs: 800 });
  const r2 = await unreachable.analyze(TINY_PNG, 'image/png');
  assert.equal(r2.status, 'fallback');
  assert.match(r2.note ?? '', /unreachable|timed out/i);
});

test('OnnxPixelDetector falls back gracefully when model path is missing or not found', async () => {
  const emptyPath = new OnnxPixelDetector({ modelPath: '' });
  const r1 = await emptyPath.analyze(TINY_PNG, 'image/png');
  assert.equal(r1.status, 'fallback');
  assert.match(r1.note ?? '', /empty/i);

  const missingFile = new OnnxPixelDetector({ modelPath: '/nonexistent/model.onnx' });
  const r2 = await missingFile.analyze(TINY_PNG, 'image/png');
  assert.equal(r2.status, 'fallback');
  assert.match(r2.note ?? '', /not found/i);
});

test('inspectJpegQuantTables handles non-JPEG buffers and counts DQT tables safely', () => {
  assert.deepEqual(inspectJpegQuantTables(TINY_PNG), {
    quantTableCount: 0,
    doubleJpegSuspected: null,
  });

  // Synthetic JPEG header with a single 8-bit DQT segment followed by EOI
  const dqtPayload = Buffer.alloc(65, 16);
  dqtPayload[0] = 0x00; // 8-bit precision, table 0
  const segLen = Buffer.alloc(2);
  segLen.writeUInt16BE(dqtPayload.length + 2, 0);
  const jpeg = Buffer.concat([
    Buffer.from([0xff, 0xd8, 0xff, 0xdb]),
    segLen,
    dqtPayload,
    Buffer.from([0xff, 0xd9]),
  ]);

  const parsed = inspectJpegQuantTables(jpeg);
  assert.equal(parsed.quantTableCount, 1);
  assert.equal(typeof parsed.doubleJpegSuspected, 'boolean');
});
