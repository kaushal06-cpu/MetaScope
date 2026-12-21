import crypto from 'node:crypto';
import cors from 'cors';
import express, { type NextFunction, type Request, type Response } from 'express';
import { rateLimit } from 'express-rate-limit';
import helmet from 'helmet';
import { config } from './config';
import { getSharedRedisClient } from './lib/jobStore';
import { OWNER_TOKEN_HEADER } from './lib/ownership';
import { HybridRateLimitStore } from './lib/redisRateLimitStore';
import { inspectRouter } from './routes/inspect';

const SAFE_REQUEST_ID = /^[A-Za-z0-9._-]{4,64}$/;
const LEAFLET_TILE_HOSTS = ['https://tile.openstreetmap.org'];

function extractOrigin(raw: string | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    return new URL(trimmed).origin;
  } catch {
    return null;
  }
}

export function buildProductionConnectSrc(): string[] {
  const sources = new Set<string>(["'self'"]);
  for (const raw of config.corsOrigins) {
    const origin = extractOrigin(raw);
    if (origin) sources.add(origin);
  }
  const viteApiOrigin = extractOrigin(process.env.VITE_API_BASE_URL);
  if (viteApiOrigin) sources.add(viteApiOrigin);
  return Array.from(sources);
}

export function isSameOriginRequest(origin: string, req: Request): boolean {
  try {
    const parsedOrigin = new URL(origin);
    const forwardedHost = req.header('x-forwarded-host')?.split(',')[0]?.trim();
    const hostHeader = forwardedHost || req.header('host') || '';
    if (!hostHeader) return false;
    return parsedOrigin.host.toLowerCase() === hostHeader.toLowerCase();
  } catch {
    return false;
  }
}

export function createApiApp(): express.Express {
  const app = express();

  app.set('trust proxy', config.trustProxy);
  app.disable('x-powered-by');

  const isProd = config.isProduction || process.env.NODE_ENV === 'production';

  app.use(
    helmet({
      contentSecurityPolicy: isProd
        ? {
            useDefaults: false,
            directives: {
              defaultSrc: ["'self'"],
              scriptSrc: ["'self'"],
              styleSrc: ["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com'],
              fontSrc: ['https://fonts.gstatic.com'],
              imgSrc: ["'self'", 'data:', 'blob:', ...LEAFLET_TILE_HOSTS],
              connectSrc: buildProductionConnectSrc(),
              frameAncestors: ["'self'"],
            },
          }
        : false,
      frameguard: isProd ? { action: 'sameorigin' } : false,
      crossOriginEmbedderPolicy: false,
      crossOriginResourcePolicy: { policy: 'cross-origin' },
    })
  );

  app.use((req: Request, res: Response, next: NextFunction) => {
    cors({
      origin: (origin, callback) => {
        if (!origin) return callback(null, true);
        if (config.corsOrigins.includes(origin)) return callback(null, true);
        if (config.corsOrigins.length === 0) {
          if (!isProd) return callback(null, true);
          // In production with no CORS_ORIGIN configured, allow same-origin only
          if (isSameOriginRequest(origin, req)) return callback(null, true);
        }
        return callback(new Error('Origin not allowed by CORS'));
      },
      credentials: true,
      methods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
      allowedHeaders: [
        'Content-Type',
        'Accept',
        'X-Request-Id',
        'X-Requested-With',
        'X-File-SHA256',
        'X-Chunk-SHA256',
        'X-Chunk-Index',
        OWNER_TOKEN_HEADER,
      ],
      exposedHeaders: ['X-Request-Id', OWNER_TOKEN_HEADER],
      maxAge: 600,
    })(req, res, next);
  });

  // API hygiene: request ID, no-store cache headers, structured request log, JSON default
  app.use('/api', (req: Request, res: Response, next: NextFunction) => {
    const incomingId = req.header('x-request-id');
    const requestId =
      incomingId && SAFE_REQUEST_ID.test(incomingId) ? incomingId : crypto.randomUUID();
    res.locals.requestId = requestId;
    res.setHeader('X-Request-Id', requestId);
    res.setHeader('Cache-Control', 'no-store');

    const started = Date.now();
    res.on('finish', () => {
      if (process.env.NODE_ENV !== 'test') {
        console.log(
          `[${requestId}] ${req.method} ${req.originalUrl} ${res.statusCode} ${Date.now() - started}ms`
        );
      }
    });
    next();
  });

  // Baseline rate limit covering every /api route (health, jobs, upload status/delete, etc.)
  const apiLimiter = rateLimit({
    windowMs: config.rateLimitWindowMs,
    max: config.rateLimitMaxApi,
    standardHeaders: true,
    legacyHeaders: false,
    store: new HybridRateLimitStore('api', getSharedRedisClient),
    skip: (req) => /^\/upload\/[^/]+\/chunk\/\d+$/.test(req.path),
    handler: (_req, res) => {
      res.status(429).type('application/json').json({
        error: 'Too many API requests from this address. Please try again shortly.',
        code: 'RATE_LIMITED',
        requestId: res.locals.requestId,
      });
    },
  });
  app.use('/api', apiLimiter);

  // Raw binary parser scoped to octet-stream chunk uploads (JSON fallback parses below)
  app.use(
    '/api/upload/:id/chunk/:n',
    express.raw({
      type: 'application/octet-stream',
      limit: config.chunkSizeBytes + 256 * 1024,
    })
  );

  // JSON parser sized to accommodate metadata + forensics payloads for PDF generation & base64 chunk fallback
  app.use(express.json({ limit: '15mb' }));

  app.use('/api', inspectRouter);

  // Unknown /api/* routes ALWAYS return JSON 404 (never SPA index.html)
  app.use('/api', (req: Request, res: Response) => {
    res.status(404).type('application/json').json({
      error: `API endpoint not found: ${req.method} ${req.originalUrl}`,
      code: 'NOT_FOUND',
      requestId: res.locals.requestId,
    });
  });

  // Clean API error handler
  app.use((err: unknown, req: Request, res: Response, next: NextFunction) => {
    if (!req.path.startsWith('/api')) {
      next(err);
      return;
    }
    const errObj = err as { type?: string; status?: number; statusCode?: number; message?: string };
    const message = err instanceof Error ? err.message : 'Unexpected server error';
    const requestId = res.locals.requestId;
    if (message.includes('CORS')) {
      res.status(403).type('application/json').json({
        error: 'Cross-origin request denied.',
        code: 'CORS_DENIED',
        requestId,
      });
      return;
    }
    if (errObj?.type === 'entity.too.large' || errObj?.status === 413) {
      res.status(413).type('application/json').json({
        error: 'Request body exceeds the server payload limit (15 MB for JSON). Use chunked uploads for large files.',
        code: 'PAYLOAD_TOO_LARGE',
        requestId,
      });
      return;
    }
    if (
      errObj?.type === 'entity.parse.failed' ||
      (err instanceof SyntaxError && (errObj.status === 400 || errObj.statusCode === 400))
    ) {
      res.status(400).type('application/json').json({
        error: 'Malformed JSON request body. Please check your payload syntax.',
        code: 'INVALID_JSON',
        requestId,
      });
      return;
    }
    console.error(`[${requestId}] API error:`, message);
    res.status(500).type('application/json').json({
      error: 'Internal server error.',
      code: 'INTERNAL_ERROR',
      requestId,
    });
  });

  return app;
}
