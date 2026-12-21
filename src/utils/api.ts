import type {
  ChunkUploadCompleteResponse,
  ChunkUploadInitResponse,
  ChunkUploadStatusResponse,
  InspectionJobStage,
  InspectionJobStatus,
  InspectionResult,
  PdfReportRequest,
  StripMetadataResult,
} from '../types/metadata';

const API_BASE = ((import.meta as { env?: Record<string, string | undefined> }).env?.VITE_API_BASE_URL ?? '').replace(/\/+$/, '');
const DEFAULT_SINGLE_SHOT_MAX_BYTES = 4 * 1024 * 1024; // 4 MB (safe under Vercel 4.5 MB limit)
const DEFAULT_CHUNK_SIZE_BYTES = 5 * 1024 * 1024; // 5 MB
const CHUNK_MAX_RETRIES = 3;
const RESUME_STORAGE_PREFIX = 'metascope-upload-session:';

export interface UploadProgressInfo {
  phase: 'uploading' | 'verifying' | 'extracting' | 'analyzing' | 'building';
  percent: number;
  detail?: string;
  etaSeconds?: number | null;
  bytesDone?: number;
  totalBytes?: number;
}

export interface ToolProbeStatus {
  available: boolean;
  version: string | null;
}

export interface ApiHealthResult {
  ok: boolean;
  chunkSizeMb: number;
  maxUploadMb: number;
  maxUploadGb?: number;
  asyncJobs: boolean;
  jobStore?: 'memory' | 'redis';
  pixelDetector?: string;
  allowedCategories?: string[];
  toolStatus?: {
    exiftool: ToolProbeStatus;
    ffmpeg: ToolProbeStatus;
    ffprobe: ToolProbeStatus;
  };
  error?: string;
}

interface StoredResumeSession {
  uploadId: string;
  fileKey: string;
  chunkSizeBytes: number;
  totalChunks: number;
  expiresAt: string;
  ownerToken?: string;
}

const OWNER_TOKEN_HEADER = 'X-Owner-Token';
const uploadOwnerTokens = new Map<string, string>();
const jobOwnerTokens = new Map<string, string>();

function getCredentialsMode(): RequestCredentials {
  return API_BASE ? 'include' : 'same-origin';
}

function buildOwnerHeader(token?: string | null): Record<string, string> {
  return token ? { [OWNER_TOKEN_HEADER]: token } : {};
}

function readOwnerTokenFromResponse(headers: Headers): string | null {
  const token = headers.get('x-owner-token');
  return token && token.trim() ? token.trim() : null;
}

export class ApiResponseError extends Error {
  readonly status: number;
  readonly isNonJson: boolean;

  constructor(message: string, status: number, isNonJson = false) {
    super(message);
    this.name = 'ApiResponseError';
    this.status = status;
    this.isNonJson = isNonJson;
  }
}

/**
 * Checks BOTH HTTP status and Content-Type before parsing JSON.
 * If the server/proxy returns HTML or plain text (even on HTTP 200),
 * logs the first 200 characters and throws a clear, actionable message.
 */
export async function parseApiJsonResponse<T>(
  status: number,
  contentType: string | null,
  rawText: string,
  context: string,
  options?: { silent?: boolean }
): Promise<T> {
  const ct = (contentType ?? '').toLowerCase();
  const looksLikeJson = ct.includes('application/json') || ct.includes('+json');

  if (!looksLikeJson) {
    const snippet = rawText.slice(0, 200).replace(/\s+/g, ' ').trim();
    if (!options?.silent) {
      console.error(`[MetaScope API] Non-JSON response on ${context} (HTTP ${status}, Content-Type: ${ct || 'missing'}):`, snippet);
    }

    const causeHint =
      status === 413
        ? 'The host or proxy rejected the request body as too large.'
        : status === 502 || status === 503 || status === 504
          ? 'The backend timed out or restarted behind a proxy.'
          : status >= 200 && status < 300
            ? 'An HTML page (such as the SPA fallback or a proxy interstitial) was returned instead of an API JSON response.'
            : 'The host or reverse proxy intercepted the request.';

    throw new ApiResponseError(
      `The server or host returned a non-JSON response (HTTP ${status}). Likely cause: ${causeHint} Fix: use chunked upload for larger files and verify VITE_API_BASE_URL / CORS_ORIGIN point to the MetaScope API server.`,
      status,
      true
    );
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    const snippet = rawText.slice(0, 200).replace(/\s+/g, ' ').trim();
    if (!options?.silent) {
      console.error(`[MetaScope API] Malformed JSON on ${context} (HTTP ${status}):`, snippet);
    }
    throw new ApiResponseError(
      `The server or host returned a non-JSON response (HTTP ${status}). Likely cause: truncated or malformed body (timeout or proxy limit). Fix: retry the upload and check VITE_API_BASE_URL.`,
      status,
      true
    );
  }

  if (status < 200 || status >= 300) {
    const serverMsg =
      parsed &&
      typeof parsed === 'object' &&
      'error' in parsed &&
      typeof (parsed as { error?: unknown }).error === 'string'
        ? (parsed as { error: string }).error
        : null;

    if (status === 413 && !serverMsg) {
      throw new ApiResponseError(
        'Upload rejected by host body-size limit (HTTP 413). Enable chunked upload or check proxy request size limits.',
        status
      );
    }

    throw new ApiResponseError(
      serverMsg ?? `${context} failed (HTTP ${status}). Please try again.`,
      status
    );
  }

  return parsed as T;
}

export async function checkApiHealth(baseOverride?: string): Promise<ApiHealthResult> {
  const base = (baseOverride ?? API_BASE).replace(/\/+$/, '');
  const controller = new AbortController();
  const timeout = window.setTimeout(() => controller.abort(), 8000);

  try {
    const res = await fetch(`${base}/api/health`, {
      method: 'GET',
      headers: { Accept: 'application/json', 'X-Requested-With': 'MetaScope' },
      credentials: base ? 'include' : 'same-origin',
      cache: 'no-store',
      signal: controller.signal,
    });
    const raw = await res.text();
    const data = await parseApiJsonResponse<{
      status?: string;
      chunkSizeMb?: number;
      maxUploadMb?: number;
      maxUploadGb?: number;
      asyncJobs?: boolean;
      jobStore?: 'memory' | 'redis';
      pixelDetector?: string;
      allowedCategories?: string[];
      toolStatus?: ApiHealthResult['toolStatus'];
    }>(res.status, res.headers.get('content-type'), raw, 'Health check');

    if (data.status !== 'ok') {
      return {
        ok: false,
        chunkSizeMb: 5,
        maxUploadMb: 2048,
        asyncJobs: false,
        error: 'API not reachable: check VITE_API_BASE_URL / CORS_ORIGIN',
      };
    }

    return {
      ok: true,
      chunkSizeMb: typeof data.chunkSizeMb === 'number' && data.chunkSizeMb > 0 ? data.chunkSizeMb : 5,
      maxUploadMb: typeof data.maxUploadMb === 'number' && data.maxUploadMb > 0 ? data.maxUploadMb : 2048,
      maxUploadGb: typeof data.maxUploadGb === 'number' && data.maxUploadGb > 0 ? data.maxUploadGb : undefined,
      asyncJobs: Boolean(data.asyncJobs),
      jobStore: data.jobStore,
      pixelDetector: data.pixelDetector,
      allowedCategories: Array.isArray(data.allowedCategories) ? data.allowedCategories : undefined,
      toolStatus: data.toolStatus,
    };
  } catch (err: unknown) {
    return {
      ok: false,
      chunkSizeMb: 5,
      maxUploadMb: 2048,
      asyncJobs: false,
      error:
        err instanceof ApiResponseError
          ? `API not reachable: check VITE_API_BASE_URL / CORS_ORIGIN (${err.message})`
          : 'API not reachable: check VITE_API_BASE_URL / CORS_ORIGIN',
    };
  } finally {
    window.clearTimeout(timeout);
  }
}

function fileResumeKey(file: File): string {
  return `${RESUME_STORAGE_PREFIX}${file.name}:${file.size}:${file.lastModified}`;
}

function loadResumeSession(file: File): StoredResumeSession | null {
  try {
    const raw = window.localStorage.getItem(fileResumeKey(file));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as StoredResumeSession;
    if (!parsed.uploadId || new Date(parsed.expiresAt).getTime() <= Date.now()) {
      window.localStorage.removeItem(fileResumeKey(file));
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

function saveResumeSession(file: File, session: StoredResumeSession): void {
  try {
    window.localStorage.setItem(fileResumeKey(file), JSON.stringify(session));
  } catch {
    // Ignore storage quota errors
  }
}

function clearResumeSession(file: File): void {
  try {
    window.localStorage.removeItem(fileResumeKey(file));
  } catch {
    // Ignore
  }
}

async function computeFileSha256(file: File): Promise<string | undefined> {
  if (typeof crypto === 'undefined' || !crypto.subtle) return undefined;
  if (file.size > 150 * 1024 * 1024) return undefined;
  try {
    const buffer = await file.arrayBuffer();
    const digest = await crypto.subtle.digest('SHA-256', buffer);
    return Array.from(new Uint8Array(digest))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
  } catch {
    return undefined;
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

function mapJobStageToPhase(stage: InspectionJobStage): UploadProgressInfo['phase'] {
  switch (stage) {
    case 'queued':
    case 'verifying':
      return 'verifying';
    case 'extracting':
      return 'extracting';
    case 'analyzing':
      return 'analyzing';
    case 'building':
    case 'done':
    default:
      return 'building';
  }
}

async function pollInspectionJob(
  jobId: string,
  onProgress: (info: UploadProgressInfo) => void,
  signal?: AbortSignal,
  onJobId?: (jobId: string) => void
): Promise<InspectionResult> {
  onJobId?.(jobId);
  const maxPollDurationMs = 10 * 60 * 1000;
  const startedAt = Date.now();
  let delayMs = 300;

  while (Date.now() - startedAt < maxPollDurationMs) {
    if (signal?.aborted) {
      void cancelInspectionJob(jobId);
      throw new DOMException('Inspection cancelled by user.', 'AbortError');
    }
    const res = await fetch(`${API_BASE}/api/jobs/${encodeURIComponent(jobId)}`, {
      method: 'GET',
      headers: {
        Accept: 'application/json',
        'X-Requested-With': 'MetaScope',
        ...buildOwnerHeader(jobOwnerTokens.get(jobId)),
      },
      credentials: getCredentialsMode(),
      cache: 'no-store',
      signal,
    });
    const raw = await res.text();
    const job = await parseApiJsonResponse<InspectionJobStatus>(
      res.status,
      res.headers.get('content-type'),
      raw,
      'Job status'
    );

    if (job.status === 'done' && job.result) {
      jobOwnerTokens.delete(jobId);
      onProgress({ phase: 'building', percent: 100, detail: 'Report ready' });
      return job.result;
    }

    if (job.status === 'cancelled') {
      jobOwnerTokens.delete(jobId);
      throw new DOMException('Inspection cancelled.', 'AbortError');
    }

    if (job.status === 'error') {
      jobOwnerTokens.delete(jobId);
      throw new ApiResponseError(job.error ?? 'Inspection job failed.', job.httpStatus ?? 500);
    }

    onProgress({
      phase: mapJobStageToPhase(job.stage),
      percent: Math.max(5, Math.min(99, job.percent || 50)),
      detail: `Stage: ${job.stage}`,
    });

    await sleep(delayMs);
    delayMs = Math.min(1200, Math.round(delayMs * 1.18));
  }

  throw new Error('The inspection job timed out while waiting for results. Please retry.');
}

export async function cancelInspectionJob(jobId: string): Promise<void> {
  try {
    await fetch(`${API_BASE}/api/jobs/${encodeURIComponent(jobId)}/cancel`, {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'X-Requested-With': 'MetaScope',
        ...buildOwnerHeader(jobOwnerTokens.get(jobId)),
      },
      credentials: getCredentialsMode(),
    });
  } catch {
    // Best-effort cancellation
  } finally {
    jobOwnerTokens.delete(jobId);
  }
}

export async function inspectPastedCode(payload: {
  code: string;
  fileName: string;
  languageHint?: string;
}): Promise<InspectionResult> {
  const res = await fetch(`${API_BASE}/api/inspect/paste`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      'X-Requested-With': 'MetaScope',
    },
    credentials: getCredentialsMode(),
    body: JSON.stringify(payload),
  });
  const raw = await res.text();
  return parseApiJsonResponse<InspectionResult>(
    res.status,
    res.headers.get('content-type'),
    raw,
    'Paste code inspection'
  );
}

async function blobToBase64(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let binary = '';
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) {
    binary += String.fromCharCode(...bytes.subarray(i, i + step));
  }
  return btoa(binary);
}

async function computeBlobSha256(blob: Blob): Promise<string | undefined> {
  if (typeof crypto === 'undefined' || !crypto.subtle) return undefined;
  if (blob.size > 64 * 1024 * 1024) return undefined;
  try {
    const buf = await blob.arrayBuffer();
    const digest = await crypto.subtle.digest('SHA-256', buf);
    return Array.from(new Uint8Array(digest))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
  } catch {
    return undefined;
  }
}

async function uploadChunkWithRetry(
  uploadId: string,
  chunkIndex: number,
  chunkBlob: Blob,
  signal?: AbortSignal
): Promise<void> {
  let lastError: unknown = null;
  let useJsonPostFallback = false;
  const chunkSha = await computeBlobSha256(chunkBlob);

  for (let attempt = 0; attempt <= CHUNK_MAX_RETRIES; attempt += 1) {
    if (signal?.aborted) {
      throw new DOMException('Upload cancelled by user.', 'AbortError');
    }
    try {
      const url = `${API_BASE}/api/upload/${encodeURIComponent(uploadId)}/chunk/${chunkIndex}`;
      const shaHeader: Record<string, string> = chunkSha ? { 'X-Chunk-SHA256': chunkSha } : {};
      const ownerHeader = buildOwnerHeader(uploadOwnerTokens.get(uploadId));
      const res = useJsonPostFallback
        ? await fetch(url, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Accept: 'application/json',
              'X-Requested-With': 'MetaScope',
              ...shaHeader,
              ...ownerHeader,
            },
            credentials: getCredentialsMode(),
            body: JSON.stringify({ dataBase64: await blobToBase64(chunkBlob) }),
            signal,
          })
        : await fetch(url, {
            method: 'PUT',
            headers: {
              'Content-Type': 'application/octet-stream',
              Accept: 'application/json',
              'X-Requested-With': 'MetaScope',
              ...shaHeader,
              ...ownerHeader,
            },
            credentials: getCredentialsMode(),
            body: chunkBlob,
            signal,
          });
      const raw = await res.text();
      await parseApiJsonResponse<{ chunkIndex: number; receivedBytes: number }>(
        res.status,
        res.headers.get('content-type'),
        raw,
        `Chunk ${chunkIndex + 1} upload`,
        { silent: attempt < CHUNK_MAX_RETRIES }
      );
      return;
    } catch (err: unknown) {
      if (signal?.aborted) {
        throw new DOMException('Upload cancelled by user.', 'AbortError');
      }
      lastError = err;
      // Some proxies intercept PUT or application/octet-stream; switch to POST JSON on retry
      if (
        !useJsonPostFallback &&
        err instanceof ApiResponseError &&
        (err.isNonJson || err.status === 405 || err.status === 403)
      ) {
        useJsonPostFallback = true;
      }
      if (attempt < CHUNK_MAX_RETRIES) {
        const backoffMs = 400 * Math.pow(2, attempt);
        await sleep(backoffMs);
      }
    }
  }
  throw lastError instanceof Error
    ? lastError
    : new Error(`Chunk ${chunkIndex + 1} failed after ${CHUNK_MAX_RETRIES + 1} attempts.`);
}

async function inspectViaChunkedUpload(
  file: File,
  onProgress: (info: UploadProgressInfo) => void,
  preferredChunkBytes = DEFAULT_CHUNK_SIZE_BYTES,
  signal?: AbortSignal,
  onJobId?: (jobId: string) => void,
  c2paOnlineVerify?: boolean
): Promise<InspectionResult> {
  let uploadId = '';
  let chunkSizeBytes = preferredChunkBytes;
  let totalChunks = Math.ceil(file.size / chunkSizeBytes);
  let uploadedSet = new Set<number>();

  // Attempt to resume an interrupted upload session after refresh
  const existing = loadResumeSession(file);
  if (existing) {
    try {
      const res = await fetch(`${API_BASE}/api/upload/${encodeURIComponent(existing.uploadId)}`, {
        method: 'GET',
        headers: {
          Accept: 'application/json',
          'X-Requested-With': 'MetaScope',
          ...buildOwnerHeader(existing.ownerToken),
        },
        credentials: getCredentialsMode(),
        cache: 'no-store',
        signal,
      });
      if (res.ok) {
        const raw = await res.text();
        const status = await parseApiJsonResponse<ChunkUploadStatusResponse>(
          res.status,
          res.headers.get('content-type'),
          raw,
          'Resume upload'
        );
        uploadId = status.uploadId;
        chunkSizeBytes = status.chunkSizeBytes;
        totalChunks = status.totalChunks;
        uploadedSet = new Set(status.uploadedChunks);
        if (existing.ownerToken) {
          uploadOwnerTokens.set(uploadId, existing.ownerToken);
        }
      } else {
        clearResumeSession(file);
      }
    } catch {
      clearResumeSession(file);
    }
  }

  onProgress({ phase: 'uploading', percent: 2, detail: 'Preparing chunked upload…' });
  const expectedSha256 = await computeFileSha256(file);

  if (!uploadId) {
    const initRes = await fetch(`${API_BASE}/api/upload/init`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        'X-Requested-With': 'MetaScope',
      },
      credentials: getCredentialsMode(),
      signal,
      body: JSON.stringify({
        fileName: file.name,
        sizeBytes: file.size,
        mimeType: file.type || 'application/octet-stream',
        expectedSha256,
        preferredChunkSizeBytes: preferredChunkBytes,
        lastModified: file.lastModified || undefined,
      }),
    });
    const initOwnerToken = readOwnerTokenFromResponse(initRes.headers);
    const initRaw = await initRes.text();
    const initData = await parseApiJsonResponse<ChunkUploadInitResponse>(
      initRes.status,
      initRes.headers.get('content-type'),
      initRaw,
      'Chunk upload init'
    );
    uploadId = initData.uploadId;
    if (initOwnerToken) {
      uploadOwnerTokens.set(uploadId, initOwnerToken);
    }
    chunkSizeBytes = initData.chunkSizeBytes;
    totalChunks = initData.totalChunks;
    uploadedSet = new Set(initData.uploadedChunks);
    saveResumeSession(file, {
      uploadId,
      fileKey: fileResumeKey(file),
      chunkSizeBytes,
      totalChunks,
      expiresAt: initData.expiresAt,
      ownerToken: initOwnerToken ?? undefined,
    });
  }

  let bytesDone = 0;
  const pendingIndices: number[] = [];
  for (let i = 0; i < totalChunks; i += 1) {
    const start = i * chunkSizeBytes;
    const end = Math.min(file.size, start + chunkSizeBytes);
    if (uploadedSet.has(i)) {
      bytesDone += end - start;
    } else {
      pendingIndices.push(i);
    }
  }

  const startedAt = Date.now();
  let bytesThisRun = 0;
  const concurrency = Math.min(3, Math.max(1, pendingIndices.length));
  let cursor = 0;

  const emitChunkProgress = (detail: string) => {
    const elapsedSec = Math.max(0.25, (Date.now() - startedAt) / 1000);
    const rate = bytesThisRun / elapsedSec;
    const remaining = Math.max(0, file.size - bytesDone);
    const etaSeconds = rate > 1024 ? Math.round(remaining / rate) : null;
    onProgress({
      phase: 'uploading',
      percent: Math.min(99, Math.round((bytesDone / file.size) * 100)),
      detail,
      etaSeconds,
      bytesDone,
      totalBytes: file.size,
    });
  };

  if (uploadedSet.size > 0) {
    emitChunkProgress(`Resumed ${uploadedSet.size} of ${totalChunks} chunks`);
  }

  const worker = async () => {
    while (cursor < pendingIndices.length) {
      if (signal?.aborted) {
        throw new DOMException('Upload cancelled by user.', 'AbortError');
      }
      const chunkIndex = pendingIndices[cursor];
      cursor += 1;
      const start = chunkIndex * chunkSizeBytes;
      const end = Math.min(file.size, start + chunkSizeBytes);
      const size = end - start;
      const blob = file.slice(start, end);
      await uploadChunkWithRetry(uploadId, chunkIndex, blob, signal);
      bytesDone += size;
      bytesThisRun += size;
      uploadedSet.add(chunkIndex);
      emitChunkProgress(`Uploaded ${uploadedSet.size} of ${totalChunks} chunks`);
    }
  };

  await Promise.all(Array.from({ length: concurrency }, () => worker()));

  onProgress({ phase: 'verifying', percent: 100, detail: 'Assembling & verifying SHA-256…' });
  const uploadOwnerToken = uploadOwnerTokens.get(uploadId);
  const completeRes = await fetch(`${API_BASE}/api/upload/${encodeURIComponent(uploadId)}/complete`, {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      'X-Requested-With': 'MetaScope',
      ...(c2paOnlineVerify ? { 'Content-Type': 'application/json' } : {}),
      ...buildOwnerHeader(uploadOwnerToken),
    },
    credentials: getCredentialsMode(),
    body: c2paOnlineVerify ? JSON.stringify({ c2paOnlineVerify: true }) : undefined,
    signal,
  });
  const completeRaw = await completeRes.text();
  const completeData = await parseApiJsonResponse<ChunkUploadCompleteResponse>(
    completeRes.status,
    completeRes.headers.get('content-type'),
    completeRaw,
    'Chunk upload complete'
  );

  if (uploadOwnerToken) {
    jobOwnerTokens.set(completeData.jobId, uploadOwnerToken);
  }
  uploadOwnerTokens.delete(uploadId);
  clearResumeSession(file);
  return pollInspectionJob(completeData.jobId, onProgress, signal, onJobId);
}

async function inspectViaSingleShot(
  file: File,
  onProgress: (info: UploadProgressInfo) => void,
  c2paOnlineVerify?: boolean
): Promise<InspectionResult> {
  const jobStart = await new Promise<{ jobId?: string; result?: InspectionResult }>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    const formData = new FormData();
    formData.append('file', file);
    if (file.lastModified) {
      formData.append('lastModified', String(file.lastModified));
    }
    if (c2paOnlineVerify) {
      formData.append('c2paOnlineVerify', 'true');
    }

    xhr.open('POST', `${API_BASE}/api/inspect`, true);
    xhr.setRequestHeader('Accept', 'application/json');
    xhr.setRequestHeader('X-Requested-With', 'MetaScope');
    xhr.withCredentials = true;
    xhr.timeout = 120_000;

    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable && event.total > 0) {
        const pct = Math.min(99, Math.round((event.loaded / event.total) * 100));
        onProgress({ phase: pct >= 99 ? 'verifying' : 'uploading', percent: pct });
      }
    };

    xhr.upload.onload = () => {
      onProgress({ phase: 'verifying', percent: 100, detail: 'Starting inspection job…' });
    };

    xhr.onload = () => {
      const contentType = xhr.getResponseHeader('content-type');
      const ownerToken = xhr.getResponseHeader('x-owner-token');
      parseApiJsonResponse<{ jobId?: string } & Partial<InspectionResult>>(
        xhr.status,
        contentType,
        xhr.responseText,
        'Inspection upload',
        { silent: true }
      )
        .then((body) => {
          if (typeof body.jobId === 'string' && body.jobId.length > 0) {
            if (ownerToken && ownerToken.trim()) {
              jobOwnerTokens.set(body.jobId, ownerToken.trim());
            }
            resolve({ jobId: body.jobId });
          } else if (body && typeof body.id === 'string' && Array.isArray(body.sections)) {
            resolve({ result: body as InspectionResult });
          } else {
            reject(new Error('Server returned an unexpected inspection response payload.'));
          }
        })
        .catch(reject);
    };

    xhr.onerror = () => {
      reject(new Error('Network error while uploading the file. Check your connection and VITE_API_BASE_URL.'));
    };

    xhr.ontimeout = () => {
      reject(new Error('The upload timed out. Try again or use a smaller file.'));
    };

    xhr.send(formData);
  });

  if (jobStart.result) {
    return jobStart.result;
  }

  return pollInspectionJob(jobStart.jobId!, onProgress);
}

export async function inspectMediaFile(
  file: File,
  onProgress: (info: UploadProgressInfo) => void,
  options?: {
    chunkSizeBytes?: number;
    signal?: AbortSignal;
    onJobId?: (jobId: string) => void;
    c2paOnlineVerify?: boolean;
  }
): Promise<InspectionResult> {
  if (file.size >= DEFAULT_SINGLE_SHOT_MAX_BYTES) {
    return inspectViaChunkedUpload(
      file,
      onProgress,
      options?.chunkSizeBytes ?? DEFAULT_CHUNK_SIZE_BYTES,
      options?.signal,
      options?.onJobId,
      options?.c2paOnlineVerify
    );
  }
  try {
    return await inspectViaSingleShot(file, onProgress, options?.c2paOnlineVerify);
  } catch (err: unknown) {
    // If a reverse proxy intercepts multipart/form-data (HTTP 413 or HTML 200),
    // automatically retry via chunked upload (which also supports POST JSON-base64 fallback).
    if (err instanceof ApiResponseError && (err.isNonJson || err.status === 413)) {
      onProgress({
        phase: 'uploading',
        percent: 2,
        detail: 'Proxy rejected multipart upload — retrying via chunked upload…',
      });
      return inspectViaChunkedUpload(
        file,
        onProgress,
        1024 * 1024,
        options?.signal,
        options?.onJobId,
        options?.c2paOnlineVerify
      );
    }
    throw err;
  }
}

export async function stripMediaMetadata(
  file: File,
  mode: 'all' | 'gps'
): Promise<StripMetadataResult> {
  const formData = new FormData();
  formData.append('file', file);
  formData.append('mode', mode);

  const response = await fetch(`${API_BASE}/api/strip`, {
    method: 'POST',
    headers: { Accept: 'application/json', 'X-Requested-With': 'MetaScope' },
    credentials: getCredentialsMode(),
    body: formData,
  });

  const raw = await response.text();
  return parseApiJsonResponse<StripMetadataResult>(
    response.status,
    response.headers.get('content-type'),
    raw,
    'Metadata stripping'
  );
}

export async function downloadPdfReport(payload: PdfReportRequest): Promise<Blob> {
  const response = await fetch(`${API_BASE}/api/report/pdf`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/pdf',
    },
    body: JSON.stringify(payload),
  });

  const ct = (response.headers.get('content-type') ?? '').toLowerCase();
  if (!response.ok || !ct.includes('application/pdf')) {
    const raw = await response.text();
    await parseApiJsonResponse<never>(response.status, ct, raw, 'PDF report generation');
  }

  return response.blob();
}

export function triggerBlobDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function base64ToBlob(base64: string, mimeType: string): Blob {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new Blob([bytes], { type: mimeType });
}
