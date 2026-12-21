/**
 * Reproducible, SHA-256-verified downloader for MetaScope's local ONNX models:
 *  - CommunityForensics-DeepfakeDet-ViT (int8 ONNX, MIT license)
 *  - Adobe Trustmark Q / BCH_5 decoder & encoder ONNX models
 *
 * Refuses to keep any file whose SHA-256 checksum does not exactly match the
 * pinned manifest in server/assets/models/.
 *
 * Usage:
 *   npx tsx scripts/fetch-models.ts
 *   npx tsx scripts/fetch-models.ts --verify-only
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';

interface ModelMeta {
  repoId: string;
  revision: string;
  file: string;
  localFile: string;
  sha256: string;
  sizeBytes?: number;
}

interface TrustmarkMeta {
  files: Record<string, { url: string; sha256: string }>;
}

const VERIFY_ONLY = process.argv.includes('--verify-only');
const MODELS_DIR = path.resolve(process.cwd(), 'server', 'assets', 'models');
const TRUSTMARK_DIR = path.join(MODELS_DIR, 'trustmark');

async function sha256File(filePath: string): Promise<string> {
  const hash = crypto.createHash('sha256');
  const stream = fs.createReadStream(filePath);
  for await (const chunk of stream) {
    hash.update(chunk as Buffer);
  }
  return hash.digest('hex');
}

async function downloadAndVerify(params: {
  label: string;
  url: string;
  destPath: string;
  expectedSha256: string;
}): Promise<boolean> {
  const { label, url, destPath, expectedSha256 } = params;
  const expected = expectedSha256.trim().toLowerCase();

  if (fs.existsSync(destPath)) {
    const actual = await sha256File(destPath);
    if (actual === expected) {
      console.log(`[ok] ${label} already present & SHA-256 verified (${actual.slice(0, 12)}…)`);
      return true;
    }
    if (VERIFY_ONLY) {
      console.error(`[fail] ${label} checksum mismatch: expected ${expected}, got ${actual}`);
      return false;
    }
    console.warn(`[warn] ${label} checksum mismatch; re-downloading`);
  } else if (VERIFY_ONLY) {
    console.error(`[missing] ${label} not found at ${destPath}`);
    return false;
  }

  console.log(`[download] ${label} <- ${url}`);
  const res = await fetch(url, { redirect: 'follow' });
  if (!res.ok || !res.body) {
    throw new Error(`HTTP ${res.status} downloading ${label} from ${url}`);
  }

  await fsp.mkdir(path.dirname(destPath), { recursive: true });
  const tmpPath = `${destPath}.tmp-${process.pid}`;
  try {
    const out = fs.createWriteStream(tmpPath);
    const { Readable } = await import('node:stream');
    await pipeline(Readable.fromWeb(res.body as import('node:stream/web').ReadableStream<Uint8Array>), out);

    const actual = await sha256File(tmpPath);
    if (actual !== expected) {
      await fsp.unlink(tmpPath).catch(() => {});
      throw new Error(`SHA-256 mismatch for ${label}: expected ${expected}, got ${actual}`);
    }
    await fsp.rename(tmpPath, destPath);
    const stat = await fsp.stat(destPath);
    console.log(`[verified] ${label} (${(stat.size / (1024 * 1024)).toFixed(2)} MiB, sha256=${actual.slice(0, 12)}…)`);
    return true;
  } catch (err) {
    await fsp.unlink(tmpPath).catch(() => {});
    throw err;
  }
}

async function main(): Promise<void> {
  let ok = true;

  const modelMetaPath = path.join(MODELS_DIR, 'model-meta.json');
  const modelMeta = JSON.parse(await fsp.readFile(modelMetaPath, 'utf8')) as ModelMeta;
  const hfUrl = `https://huggingface.co/${modelMeta.repoId}/resolve/${modelMeta.revision}/${modelMeta.file}`;
  const cfOk = await downloadAndVerify({
    label: `CommunityForensics (${modelMeta.localFile})`,
    url: hfUrl,
    destPath: path.join(MODELS_DIR, modelMeta.localFile),
    expectedSha256: modelMeta.sha256,
  });
  ok = ok && cfOk;

  const tmMetaPath = path.join(TRUSTMARK_DIR, 'trustmark-meta.json');
  const tmMeta = JSON.parse(await fsp.readFile(tmMetaPath, 'utf8')) as TrustmarkMeta;
  if (!tmMeta.files['decoder_Q.onnx']) {
    console.error('[error] Adobe Trustmark manifest is missing required decoder_Q.onnx entry.');
    process.exit(1);
  }
  for (const [fileName, info] of Object.entries(tmMeta.files)) {
    const tmOk = await downloadAndVerify({
      label: `Adobe Trustmark (${fileName})`,
      url: info.url,
      destPath: path.join(TRUSTMARK_DIR, fileName),
      expectedSha256: info.sha256,
    });
    ok = ok && tmOk;
  }

  const includeComparative = process.argv.includes('--include-comparative');
  const capMetaPath = path.join(MODELS_DIR, 'capcheck-meta.json');
  if (fs.existsSync(capMetaPath)) {
    const capMeta = JSON.parse(await fsp.readFile(capMetaPath, 'utf8')) as ModelMeta;
    const capDest = path.join(MODELS_DIR, capMeta.localFile);
    if (includeComparative || fs.existsSync(capDest)) {
      const capUrl = `https://huggingface.co/${capMeta.repoId}/resolve/${capMeta.revision}/${capMeta.file}`;
      const capOk = await downloadAndVerify({
        label: `Comparative capcheck (${capMeta.localFile})`,
        url: capUrl,
        destPath: capDest,
        expectedSha256: capMeta.sha256,
      });
      ok = ok && capOk;
    } else if (VERIFY_ONLY) {
      console.log(`[optional] Comparative capcheck (${capMeta.localFile}) not installed (use --include-comparative to fetch).`);
    }
  }

  if (!ok) process.exit(1);
}

main().catch((err) => {
  console.error('[error]', err instanceof Error ? err.message : err);
  process.exit(1);
});
