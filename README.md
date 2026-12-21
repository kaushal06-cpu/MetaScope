# MetaScope

Forensic-grade **metadata and provenance inspector** for images, RAW photos, videos, audio, documents, source code, archives, and binary files. Inspects exact stored tags via **ExifTool**, cross-checks against specialized parsers (`exifr`, `ffprobe`, `music-metadata`, `pdf-lib`, OOXML/OpenDocument parsers), flags conflicts and structural anomalies, provides honest provenance screening (metadata-only, plus optional pixel editing/recompression indicators, not AI detection), lets you strip metadata, and exports redacted PDF, JSON, CSV, and HTML reports.

## Architecture

```
Browser (React 19 + Vite + Tailwind v4 + IndexedDB history)
  │
  ├── POST /api/inspect ──────┐
  ├── POST /api/upload/* ─────┤   Express + Multer (magic-byte check, rate limits, helmet)
  ├── POST /api/strip ────────┤   Compiled dist/server.js in production (Node 22 + tini)
  ├── POST /api/report/pdf ───┤   Immediate temp file deletion in finally{}
  └── GET  /api/health ───────┘
                              │
                              ▼
     ┌────────────────────────┼────────────────────────┐
     │                        │                        │
 ExifTool (dual-pass)   Cross-check parsers     Forensic & provenance analyzers
 - raw (-G1 -a -u -s -n) - exifr                - Streaming hashes (MD5..BLAKE3)
 - interpreted pass      - ffprobe (sandboxed)  - PNG/JPEG/MP4/PDF structure
 - MakerNote / XMP XML   - music-metadata       - Metadata provenance screening
 - GPS / ICC / IPTC      - pdf-lib / OOXML ZIP  - Optional pixel indicators (local)
```

## Honest Limits & 7-State Evidence Fusion

MetaScope evaluates every file across **7 independent forensic domains** without blindly averaging them, and **never** claims certainty or treats missing markers as proof of human origin:

- **7 Independent Domains:** Metadata Provenance, Cryptographic Provenance (C2PA), Invisible Watermark (Adobe Trustmark `Q / BCH_5`), Neural Content Classifier, Signal & Structural Forensics, Container & File Integrity, and Temporal & A/V Consistency.
- **Layer A — Provenance (metadata):** Authoritative fields (`EXIF:Software`/`CreatorTool`, `XMP:CreatorTool`/`DigitalSourceType`/`SoftwareAgent`, `IPTC:DigitalSourceType`, PNG `parameters`/`prompt`/`workflow` chunks, container encoder tags, and explicit code attribution comments). Ambiguous names require corroboration.
- **Layer B — Cryptographic provenance (C2PA):** Offline verification by default via `@contentauth/c2pa-node` against bundled official C2PA trust lists (`server/assets/c2pa/`, trust list date `2026-11-26T01:19:43Z`, `ocspFetch: false`, `remoteManifestFetch: false`). Operators (`C2PA_ONLINE_VERIFY=true`) or users (per-upload checkbox in Server Mode) can opt in to live OCSP revocation lookups and remote manifest fetching. States: `verified`, `present_invalid_or_untrusted`, `absent`.
- **Layer C — Multimodal Forensics & Neural Classification:**
  - **Images** (JPEG/PNG/WEBP/AVIF/HEIC/HEIF/TIFF/BMP/GIF): Local MIT-licensed `CommunityForensics-DeepfakeDet-ViT` int8 ONNX model (`PIXEL_DETECTOR=onnx`, SHA-256 verified, `ORT_PROVIDER=auto|cpu|cuda|dml` with CPU fallback) + Adobe Trustmark (`Q / BCH_5`) decoder + extended pixel forensics (ELA, double-JPEG, 2D FFT radial spectral slope & HF/LF energy ratio, resampling periodicity, chroma noise consistency, texture entropy variance).
  - **Video** (MP4/MOV/AVI/MKV/WEBM/3GP): Sandboxed `ffmpeg`/`ffprobe` (`-protocol_whitelist file`) adaptive scene-change + uniform multi-frame sampling (up to 8 frames), per-frame metrics & optional ONNX scores, temporal consistency, suspicious interval clustering, and A/V sync drift check.
  - **Audio** (WAV/MP3/FLAC/M4A/OGG): Multi-segment PCM + radix-2 FFT spectral analysis (centroid, 85% rolloff, flatness, HF cutoff, 4–8 kHz / >8 kHz ratios, RMS/dynamic range, clipping, noise floor, splice jump, compression cue). Neural synthetic speech, voice cloning, and AI music detection are explicitly reported as **`unsupported`** (no validated local model bundled).
  - **Documents** (PDF/DOCX/XLSX/PPTX/ODT/ODS/ODP): Safe zip-bomb-bounded embedded image extraction + C2PA/ONNX/pixel scan per image, external link/comment author/XML anomaly inspection, real `tesseract` availability probe, and text AI detection kept disabled (`unsupported`).
  - **Source Code**: Explicit provenance scanning only (`@generated`, explicit AI tool attribution, git `Co-authored-by`/`Generated-by` trailers, AI config filenames, lockfiles). Coding style, numbered comments, and placeholders are strictly neutral (`weight: 0`).
- **Final Verdict (7 honest states):**
  - `AI-generated (verified provenance)` — cryptographically verified C2PA manifest declaring AI generation.
  - `AI-manipulated / AI-assisted edit (verified provenance)` — verified C2PA manifest declaring composite/AI-assisted editing.
  - `Likely AI-generated (classifier, probabilistic)` — strong calibrated non-advisory classifier or verified Trustmark watermark signal.
  - `Verified camera / human-origin provenance (no AI evidence)` — verified camera C2PA manifest with no conflicting AI signal.
  - `No AI evidence found (this is NOT proof of authenticity)` — neutral slate styling (never green/"safe").
  - `Inconclusive` — weak/unverified metadata, invalid/untrusted C2PA, uncertain band (`0.35–0.65`), advisory-only mode, or conflicting signals (both sides shown).
  - `Unsupported for neural AI classification` — audio/code/binary/archive or documents with zero embedded images scanned and no provenance markers.
- **Separate confidence dimensions:** Every report separates `modelProbability`, `calibratedConfidence`, `evidenceStrength`, `provenanceStatus`, `verdict`, and explicit `disagreements`.
- **Reproducible local model setup:** Download and SHA-256-verify the pinned ONNX weights (`community-forensics-vit-s-int8.onnx`, `decoder_Q.onnx`, `encoder_Q.onnx`) with:
  ```bash
  npx tsx scripts/fetch-models.ts
  npx tsx scripts/fetch-models.ts --verify-only
  ```

### Measured Local Evaluation (`2026-12-20`)

Full reproducible harness: `npx tsx scripts/eval-ai-detector.ts` · Report: [docs/EVALUATION.md](./docs/EVALUATION.md) · Raw JSON: [docs/evaluation-results.json](./docs/evaluation-results.json).
Base set: **23 images** (10 pre-2019 real Wikimedia Commons photos [2006–2012], 13 AI images across 3 generators; 230 variants with source-level split before degradations + leave-one-generator-out CV). Temperature scaling fit on calibration split (`T = 4`). **Advisory guard active** (`10 real base photos < 30 required`).

| Slice | N (real/ai) | Acc (≥0.50) | Prec (>0.65) | Recall (>0.65) | Spec (<0.35) | FPR (>0.65) | FNR (<0.35) | F1 (>0.65) | AUROC | AUPRC | Brier | ECE |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Originals only (cal + test) | 23 (10/13) | 82.6% | 100.0% | 38.5% | 100.0% | 0.0% | 23.1% | 0.5556 | 0.9846 | 0.9886 | 0.1452 | 0.2355 |
| Held-out test (originals) | 11 (5/6) | 72.7% | 100.0% | 33.3% | 100.0% | 0.0% | 33.3% | 0.5000 | 0.9667 | 0.9762 | 0.1744 | 0.2686 |
| Held-out test (all variants) | 110 (50/60) | 60.0% | 100.0% | 20.0% | 96.0% | 0.0% | 66.7% | 0.3333 | 0.7375 | 0.7934 | 0.2778 | 0.2855 |
| `whatsapp_style` degradation | 23 (10/13) | — | — | 7.7% | 100.0% | 0.0% | — | — | 0.7538 | 0.8208 | 0.3031 | 0.3278 |

*Held-out test (110 variants) 95% Wilson CIs: FPR `[0.0%, 7.1%]`, Recall `[11.8%, 31.8%]`, Specificity `[86.5%, 98.9%]`. Small regression set — lossy recompression and unseen generators sharply reduce recall above 0.65.*

## Supported Formats

| Category | Formats |
| --- | --- |
| Images & RAW | JPG, PNG, HEIC/HEIF, AVIF, WEBP, TIFF, GIF, BMP, CR2, NEF, ARW, DNG |
| Video | MP4, MOV, AVI, MKV, WEBM, 3GP |
| Audio | MP3, WAV, FLAC, M4A, OGG (ID3/Vorbis/MP4 + cover art) |
| Documents | PDF, DOCX, XLSX, PPTX, ODT, ODS, ODP |
| Code / Archives / Binary | Source code (static scan & masked secrets), ZIP/TAR/JAR/APK, ELF/PE/Mach-O, fallback magic-byte inspector |

Types are always detected from **file content (magic bytes)**, never from extensions.

## Privacy: What Is Stored, Deleted, and Sent

- **Server temp storage:** Uploaded files are written to `UPLOAD_DIR` (defaults to `os.tmpdir()/metascope-uploads`) only during processing and deleted in `finally {}` blocks on success, cancellation, and error paths. A periodic sweeper removes abandoned temp files. In production, configure `UPLOAD_DIR` on a persistent or sufficiently large disk volume and keep `MIN_FREE_DISK_MB` enabled so low-disk errors fail safely before accepting uploads.
- **Browser history:** Inspection history is stored locally in the user's browser (**IndexedDB**), with a one-click clear control.
- **Job status cache:** By default, completed job metadata, rate limits, and per-client upload quotas are held in server memory (per-instance, reset on restart; MetaScope logs one startup warning in production). When `REDIS_URL` is configured, job status, SSE pub/sub events, rate limits, and upload quotas are backed by Redis across replicas.
- **Outbound network calls (third parties):**
  - Core inspection, hashing, ExifTool, `ffprobe`, and baseline pixel analysis run **100% locally** on your server — **no user files are sent to any third party**.
  - **Exception — operator-configured `PIXEL_DETECTOR=http` or opted-in `C2PA_ONLINE_VERIFY`:** If the server operator explicitly sets `PIXEL_DETECTOR=http` and `PIXEL_DETECTOR_URL`, image bytes (up to `PIXEL_DETECTOR_MAX_MB`, default `25 MB`) are POSTed to that configured URL. If `C2PA_ONLINE_VERIFY=true` or the user enables the per-upload online C2PA checkbox, `@contentauth/c2pa-node` contacts external OCSP responders and remote manifest URLs referenced by the file. The default `PIXEL_DETECTOR=onnx` + `C2PA_ONLINE_VERIFY=false` keeps all file inspection and watermarking 100% local and offline.
  - Optional PDF map snapshots fetch static map tiles only when `includeMap=true` and `hideSensitive=false` for unredacted GPS reports.
- **Redaction:** Exporting redacted PDF, JSON, CSV, or HTML scrubs GPS, device identifiers, serial numbers, author/software fields, `rawExifTool`, `exif.raw`, IPTC, XMP packets, embedded thumbnails, header previews, and sensitive AI signal details via one shared function (`redactReportFully`).
- **Additional safeguards:** `ffprobe`/`ffmpeg` run with timeouts and `execFile` (no shell interpolation); archives guard against zip-bombs and zip-slip; CSV exports neutralize formula injection; HTML exports escape untrusted strings; production CORS defaults to same-origin only when `CORS_ORIGIN` is empty.

## Quick Start

```bash
# Prerequisites: Node.js 22, ffmpeg/ffprobe, exiftool
npm ci
npm run lint
npm test
npm run build
npm run test:e2e
npm start
```

The UI defaults to **light mode** (users can manually toggle dark mode in the header).
Optional Playwright UI smoke tests live in `tests/smoke.spec.ts` (requires `@playwright/test` and Chromium).

For local development with Vite middleware:

```bash
npm run dev
```

Open `http://localhost:3000`.

## Environment Variables

See `.env.example` for every variable, comment, and default. All env vars are validated on startup with `zod` and fail fast on invalid values.

| Variable | Default | Purpose |
| --- | --- | --- |
| `NODE_ENV` | `development` | Set to `production` when deploying |
| `PORT` | `3000` | HTTP listen port |
| `TRUST_PROXY` | `1` | Reverse-proxy trust setting (`true`, `false`, hop count, or CIDR) |
| `CORS_ORIGIN` | `""` | Comma-separated allowed origins. Empty = same-origin only in production |
| `VITE_API_BASE_URL` | `""` | Optional backend URL baked into the frontend for split deploys |
| `REDIS_URL` | `""` | Optional `redis://` or `rediss://` URL for shared job store, SSE pub/sub, rate limits, and upload quotas |
| `UPLOAD_DIR` | `os.tmpdir()/metascope-uploads` | Directory for temporary uploads and chunk sessions (mount on persistent/large disk in production) |
| `MAX_UPLOAD_MB` | `""` | Optional upload size limit override in MB (takes precedence over `MAX_UPLOAD_GB`; reflected in 413 messages) |
| `MAX_UPLOAD_GB` | `2` | Max upload size in GB (must match client validation default) |
| `PER_USER_QUOTA_GB` | `5` | Active upload quota per client IP (raise alongside `MAX_UPLOAD_GB`) |
| `UPLOAD_CHUNK_MB` | `5` | Chunk size for resumable uploads (files ≥ 4 MB) |
| `STRICT_VALIDATION` | `true` (prod) / `false` (dev) | Reject unreadable/corrupt containers with HTTP `422 CORRUPT_FILE`; when `false`, return report with `validity` status, capped score (`damaged <= 40`, `unreadable = 0`), and a prominent damaged-file banner |
| `UPLOAD_POLICY` | `strict` (prod) / `inspect-only` (dev) | `strict` enforces magic-byte allowlist and rejects executables/scripts/mismatches (`415 UNSUPPORTED_TYPE` / `422 EXTENSION_MISMATCH`); `inspect-only` flags mismatches as critical and caps integrity score at `40` |
| `ALLOWED_CATEGORIES` | `image,video,audio,document` | Comma-separated categories enabled in `strict` mode. Opt in to `archive`, `code` (incl. JSON), and/or `binary` (e.g. `image,video,audio,document,archive,code`) without disabling magic-byte or extension-mismatch checks |
| `PIXEL_DETECTOR` | `onnx` | `onnx` (local bundled MIT ONNX classifier), `none` (local baseline only), or `http` (operator URL) |
| `PIXEL_DETECTOR_URL` | `""` | Required when `PIXEL_DETECTOR=http` (public `http://`/`https://` only; SSRF guard blocks loopback/private/metadata IPs) |
| `ALLOW_PRIVATE_PIXEL_DETECTOR_URL` | `false` | Set `true` only if explicitly pointing `PIXEL_DETECTOR_URL` at a trusted internal host |
| `ORT_PROVIDER` | `auto` | ONNX Runtime execution provider: `auto`, `cpu`, `cuda`, or `dml` (gracefully falls back to CPU) |
| `PIXEL_DETECTOR_MODEL_PATH` | `""` | Optional local ONNX model path override when `PIXEL_DETECTOR=onnx` |
| `PIXEL_DETECTOR_TIMEOUT_MS` | `10000` | Timeout for pixel analysis & classifier adapters |
| `PIXEL_DETECTOR_MAX_MB` | `25` | Max image size sent to pixel analysis / classifier |
| `C2PA_TRUST_ANCHORS_PATH` | `""` | Optional PEM trust anchor override (defaults to bundled C2PA trust list) |
| `C2PA_TSA_TRUST_ANCHORS_PATH` | `""` | Optional TSA PEM trust anchor override |
| `C2PA_ONLINE_VERIFY` | `false` | Enable live C2PA OCSP revocation lookups & remote manifest fetches server-wide (also opt-in per upload in UI) |
| `TRUSTMARK_MODEL_PATH` | `server/assets/models/trustmark` | Optional override for bundled local Adobe Trustmark (`Q / BCH_5`) decoder directory |
| `RATE_LIMIT_MAX_API` | `600` | Baseline requests per window across every `/api` route |

## Deployment Checklist

1. **Single-service Docker deploy (Render / Railway / Fly.io):**
   - Use the included multi-stage `Dockerfile` (Node 22, `tini`, `ffmpeg`, `libimage-exiftool-perl`, non-root `metascope` user, compiled `dist/server.js`, `HEALTHCHECK` on `/api/health`).
   - Run `npm run build` before `NODE_ENV=production npm start` — in production, the server exits immediately if `dist/index.html` is missing.
2. **Split deployment (frontend on Vercel, API elsewhere):**
   - **Frontend (Vercel):** Set `VITE_API_BASE_URL=https://your-api.example.com` **at build time** (Vite bakes `VITE_*` variables into the static bundle during `npm run build`; changing it later requires a rebuild/redeploy).
   - **API server:** Set `CORS_ORIGIN=https://your-frontend.example.com` (comma-separated for multiple origins). CORS is configured with `credentials: true` and exposes/allows `X-Owner-Token` so both `HttpOnly; SameSite=Lax` cookies (same-origin) and `X-Owner-Token` headers (cross-origin) work for upload and job ownership checks. Leaving `CORS_ORIGIN` empty in production blocks cross-origin requests.
   - **`TRUST_PROXY` per host:** Set `TRUST_PROXY` accurately so rate limits and upload quotas resolve real client IPs instead of proxy IPs or spoofed headers (startup validates and logs the resolved source):
     - Single reverse proxy (Render, Railway, Fly.io, Heroku, single Nginx): `TRUST_PROXY=1`
     - Two proxies in front (e.g. Cloudflare → Render/Nginx): `TRUST_PROXY=2`
     - Direct internet exposure (no proxy): `TRUST_PROXY=false`
     - Explicit internal proxy subnet: CIDR/keyword such as `loopback` or `10.0.0.0/8`
     - Avoid `TRUST_PROXY=true` in production (it trusts the entire `X-Forwarded-For` chain).
   - **System tools on non-Docker hosts:** Hosts that do **not** build from the included `Dockerfile` must install both **`ffmpeg`/`ffprobe`** and **`exiftool`** (`libimage-exiftool-perl`) on `PATH`. If either is missing, `/api/health` reports it, the UI displays a notice for affected file types, `/api/strip` returns `503 TOOL_UNAVAILABLE`, and video inspection skips stream parsing/thumbnails instead of falsely marking videos corrupt.
   - **Disk & `UPLOAD_DIR`:** Point `UPLOAD_DIR` to a persistent or large temporary volume (default `os.tmpdir()/metascope-uploads`). Keep `MIN_FREE_DISK_MB` set so uploads fail cleanly before exhausting disk.
3. **Restart safety & multi-instance limits:**
   - Set `REDIS_URL` to share async job state, SSE pub/sub events (`/api/jobs/:id/events`), all `express-rate-limit` counters, and per-client upload quotas across replicas. Without it, MetaScope logs one startup warning in production that limits are per-instance in memory.
   - `SIGTERM` triggers graceful shutdown: stops accepting new connections, drains active jobs (up to 10 s), closes Redis, and stops ExifTool cleanly.
4. **Verify after deploy:**
   - Check `GET /api/health` returns `200` with `status: "ok"`, `jobStore`, `pixelDetector`, `detectorMode`, `modelFileExists`, `trustmarkAvailable`, and `toolStatus` (availability and versions for `exiftool`, `ffmpeg`, and `ffprobe`).
   - `PIXEL_DETECTOR=onnx` is the default and runs locally using the bundled ONNX model and SHA-256-verified Adobe Trustmark `decoder_Q.onnx` downloaded during the Docker build (the build fails if `scripts/fetch-models.ts --verify-only` fails or `decoder_Q.onnx` is missing). Use `PIXEL_DETECTOR=none` only to disable AI detection (baseline indicators only), and `PIXEL_DETECTOR=http` only if you intend to forward images externally to your own HTTP detector endpoint.
   - **Memory sizing:** `PIXEL_DETECTOR=onnx` loads ONNX Runtime and ViT weights in memory; recommend **at least 1 GB RAM** (Render's `starter` plan may be too small).

## API Endpoints

| Method | Path | Purpose |
| --- | --- | --- |
| `GET` | `/api/health` | Service status, `jobStore`, `pixelDetector`, `chunkSizeMb`, and tool versions |
| `POST` | `/api/upload/init` | Initialize a resumable chunked upload session |
| `GET` | `/api/upload/:id` | Check uploaded chunk indexes for resuming |
| `PUT` | `/api/upload/:id/chunk/:n` | Upload a raw binary chunk |
| `POST` | `/api/upload/:id/complete` | Assemble, verify size/SHA-256, and enqueue async inspection (`202`) |
| `DELETE` | `/api/upload/:id` | Abort and remove a chunk session |
| `POST` | `/api/inspect` | Single-shot multipart upload returning async `{ jobId }` (`202`) |
| `POST` | `/api/inspect/paste` | In-memory static scan of pasted source code |
| `GET` | `/api/jobs/:id` | Poll async inspection job progress and result |
| `POST` | `/api/jobs/:id/cancel` | Cancel a queued or running inspection job |
| `GET` | `/api/jobs/:id/events` | Stream async job stage transitions via SSE |
| `POST` | `/api/strip` | Multipart upload (`file`, `mode=gps\|all`) returning cleaned base64 copy + tag diff |
| `POST` | `/api/report/pdf` | Generates branded forensic PDF report (includes provenance & pixel sections, respects `hideSensitive` across EXIF, lens, serial, MakerNote, GPS, raw maps, and insights) |

Every error response returns JSON with `{ error, code, requestId }`, including `EMPTY_FILE` (`400`), `INVALID_JSON` (`400`), `PAYLOAD_TOO_LARGE` / `FILE_TOO_LARGE` (`413`, showing the configured MB/GB limit), `UNSUPPORTED_TYPE` (`415`), `EXTENSION_MISMATCH` (`422`), `CORRUPT_FILE` (`422`), `RATE_LIMITED` (`429`), and `NOT_FOUND` (`404`).

## License

[MIT](./LICENSE)
