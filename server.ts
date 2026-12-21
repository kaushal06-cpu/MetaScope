import 'dotenv/config';
import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApiApp } from './server/app';
import { config, validateTrustProxy } from './server/config';
import { ensureUploadDir, sweepStaleTempFiles } from './server/lib/cleanup';
import { shutdownExifTool } from './server/lib/exiftoolService';
import { jobWorkerPool } from './server/lib/jobQueue';
import { closeJobStore, getJobStoreMode, initJobStore, sweepExpiredJobs } from './server/lib/jobStore';
import { getOnnxModelHealthInfo, resolveModelPath } from './server/lib/onnxClassifier';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

async function startServer(): Promise<void> {
  const trustProxyStatus = validateTrustProxy(config.trustProxy, config.isProduction);
  if (config.isProduction) {
    if (!trustProxyStatus.valid) {
      throw new Error(`Invalid TRUST_PROXY configuration: ${trustProxyStatus.source}`);
    }
    if (trustProxyStatus.warning) {
      console.warn(`[MetaScope] WARNING: ${trustProxyStatus.warning}`);
    }
    console.log(`[MetaScope] Client IP resolution source: ${trustProxyStatus.source}`);
  }

  await ensureUploadDir();
  await sweepStaleTempFiles();
  await initJobStore();

  if (config.pixelDetector === 'onnx') {
    const modelHealth = getOnnxModelHealthInfo();
    if (!modelHealth.modelFileExists) {
      const missingPath = resolveModelPath();
      console.warn(
        `[MetaScope] WARNING: Local ONNX model not found at ${missingPath}. Continuing with built-in baseline forensic indicators fallback (run "npx tsx scripts/fetch-models.ts" or set MODELS_DIR / PIXEL_DETECTOR=none to configure).`
      );
    } else if (!modelHealth.trustmarkAvailable) {
      console.warn(
        `[MetaScope] WARNING: Adobe Trustmark decoder_Q.onnx not found in ${config.modelsDir}/trustmark; invisible watermark decoding will report not_checked.`
      );
    }
  }

  const sweepTimer = setInterval(() => {
    void sweepStaleTempFiles();
    sweepExpiredJobs();
  }, 5 * 60 * 1000);
  sweepTimer.unref?.();

  const app = createApiApp();
  // Support both `tsx server.ts` (repo root) and compiled `node dist/server.js`
  const distDir = path.basename(__dirname) === 'dist' ? __dirname : path.resolve(__dirname, 'dist');
  const distIndexPath = path.join(distDir, 'index.html');
  const hasDistBuild = fs.existsSync(distIndexPath);

  if (config.isProduction && !hasDistBuild) {
    console.error(
      `[MetaScope] Production startup aborted: missing frontend build at ${distIndexPath}. Run "npm run build" before starting in production.`
    );
    process.exit(1);
  }

  const shouldServeVite = !config.isProduction;

  if (shouldServeVite) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true, allowedHosts: true },
      appType: 'spa',
    });
    app.use((req, res, next) => {
      if (req.path.startsWith('/api')) {
        res.status(404).type('application/json').json({
          error: 'API endpoint not found.',
          code: 'NOT_FOUND',
          requestId: res.locals.requestId,
        });
        return;
      }
      vite.middlewares(req, res, next);
    });
  } else {
    app.use(express.static(distDir));
    app.get('*', (req, res) => {
      if (req.path.startsWith('/api')) {
        res.status(404).type('application/json').json({
          error: 'API endpoint not found.',
          code: 'NOT_FOUND',
          requestId: res.locals.requestId,
        });
        return;
      }
      res.sendFile(distIndexPath);
    });
  }

  const server = app.listen(config.port, '0.0.0.0', () => {
    console.log(
      `MetaScope running on http://localhost:${config.port} (${config.nodeEnv}, store=${getJobStoreMode()}, chunk=${config.chunkSizeMb}MB, max=${config.maxUploadMb}MB, pixel=${config.pixelDetector}, uploadDir=${config.uploadDir})`
    );
  });

  // Raise HTTP timeouts for large forensic jobs and slow proxy links
  server.requestTimeout = 300_000;
  server.headersTimeout = 310_000;
  server.keepAliveTimeout = 65_000;

  let shuttingDown = false;
  const gracefulShutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`Received ${signal}; shutting down gracefully...`);
    clearInterval(sweepTimer);
    server.close();
    await jobWorkerPool.drainAndWait(10_000);
    await closeJobStore();
    await shutdownExifTool();
    process.exit(0);
  };
  process.on('SIGINT', () => void gracefulShutdown('SIGINT'));
  process.on('SIGTERM', () => void gracefulShutdown('SIGTERM'));
}

startServer().catch((err) => {
  console.error('Failed to start MetaScope server:', err);
  process.exit(1);
});
