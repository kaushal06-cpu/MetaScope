# MetaScope Architecture

MetaScope is a local-first, evidence-driven digital forensics and multi-modal AI provenance inspection platform built on React 19, Vite 8, Tailwind CSS v4, Express, ExifTool, FFmpeg/FFprobe, `@contentauth/c2pa-node`, and `onnxruntime-node`.

## High-Level Pipeline

1. **Upload & Validation (`server/routes/inspect.ts`)**
   - Supports single-shot multipart uploads (`POST /api/inspect`) and resumable chunked uploads (`POST /api/upload/init`, `PUT /api/upload/:id/chunk/:n`, `POST /api/upload/:id/complete`).
   - Enforces magic-byte content identification, extension-mismatch detection, size limits, per-IP quotas, rate limits, and immediate temp-file cleanup inside `finally {}`.
2. **Core Extraction (`server/lib/inspectPipeline.ts`)**
   - Streaming hashes (MD5, SHA-1, SHA-256, SHA-512, BLAKE3/perceptual hash where applicable).
   - Dual-pass ExifTool extraction (raw + interpreted) cross-checked against `exifr`, `ffprobe`, `music-metadata`, `pdf-lib`, and ZIP/OOXML/ODF parsers.
   - Structural container forensics, entropy analysis, conflict detection, and integrity scoring.
3. **Multi-Modal AI Forensics Engines**
   - **Image (`pixelDetector.ts`, `onnxClassifier.ts`)**: Local `CommunityForensics-DeepfakeDet-ViT` int8 ONNX classifier (SHA-256 verified, `ORT_PROVIDER` probing with CPU fallback), Adobe Trustmark (`Q / BCH_5`) decoder (61-bit payload validation), ELA, double-JPEG, 2D FFT radial spectral slope & HF/LF ratio, resampling periodicity, chroma noise consistency, and local texture entropy variance.
   - **Video (`videoForensics.ts`)**: Sandboxed `ffmpeg`/`ffprobe` (`-protocol_whitelist file`, `assertInsideUploadDir`) scene-change detection + adaptive uniform sampling (up to 8 frames), per-frame metrics & optional ONNX scores, temporal consistency variance, suspicious interval clustering, and A/V sync drift check.
   - **Audio (`audioForensics.ts`)**: Multi-segment PCM extraction (`f32le`, 16 kHz mono) + pure-TS radix-2 Cooley-Tukey FFT (Hann 1024-pt) computing spectral centroid, 85% rolloff, flatness, effective HF cutoff, 4–8 kHz / >8 kHz ratios, RMS/peak dB, dynamic range, clipping, noise floor, and splice discontinuity. Neural speech, voice cloning, and AI music detection remain explicitly `unsupported`.
   - **Documents (`documentForensics.ts`)**: Zip-bomb-safe embedded image extraction from OOXML (`word/media`, `ppt/media`, `xl/media`), ODF (`Pictures/`), and PDF JPEG streams (max 6 images, ≤6 MB each); scans each image via C2PA, baseline pixel indicators, and ONNX (when enabled). Probes real `tesseract` binary availability; keeps text AI detection disabled (`unsupported`).
   - **Source Code (`codeProvenance.ts`, `src/utils/aiSignatures.ts`)**: Scans strictly for explicit generated markers, explicit AI assistant attributions, git commit trailers, AI editor config filenames, and lockfiles. Coding style, comments, and placeholders are strictly neutral (`weight: 0`).
4. **Universal 7-State Evidence Fusion Engine (`server/lib/verdictEngine.ts`)**
   - Retains all 7 domains independently without blind averaging:
     1. `metadata` — Authoritative metadata tags
     2. `crypto_provenance` — C2PA signatures & trust list verification
     3. `watermark` — Adobe Trustmark `Q / BCH_5` status
     4. `neural_classifier` — Local ONNX model probability (when supported & calibrated)
     5. `structural_forensics` — Pixel/FFT/spectral/noise anomaly indicators
     6. `file_integrity` — Container integrity & trailing byte checks
     7. `temporal_consistency` — Multi-frame video consistency & A/V sync
   - Outputs one of 7 states: `ai_verified_provenance`, `ai_manipulated`, `likely_ai_classifier`, `human_origin_evidence`, `no_ai_evidence`, `inconclusive`, `unsupported`.
   - Separates `modelProbability`, `calibratedConfidence`, `evidenceStrength`, `provenanceStatus`, `verdict`, and `disagreements`.
5. **Privacy Redaction & Exports (`server/lib/privacy.ts`, `src/utils/format.ts`, `server/lib/pdfReport.ts`)**
   - Shared `redactReportFully` scrubs GPS, device/serial/author/software tags, raw EXIF/XMP/IPTC maps, sensitive `evidenceFusion` domains, video encoder tags, document comment authors / external links / embedded image names, and code provenance evidence across JSON, CSV, HTML, and PDF exports.
   - CSV export neutralizes spreadsheet formula injection; HTML export escapes all untrusted text.

## Security Model

- **Zero shell interpolation:** Every `ffmpeg`, `ffprobe`, and `exiftool` invocation uses `execFile` with explicit argument arrays and timeouts.
- **File protocol & path sandboxing:** All `ffmpeg`/`ffprobe` reads enforce `-protocol_whitelist file` and `assertInsideUploadDir`.
- **SSRF protection:** Optional `HttpPixelDetector` rejects non-`http(s)` schemes, embedded userinfo credentials, loopback (`127.0.0.1`, `localhost`, `::1`), RFC 1918 private ranges, and cloud metadata endpoints (`169.254.169.254`, `metadata.google.internal`) unless `ALLOW_PRIVATE_PIXEL_DETECTOR_URL=true`.
- **Offline by default:** `C2PA_ONLINE_VERIFY=false` and `PIXEL_DETECTOR=onnx` keep uploaded files strictly on the server with zero outbound transfers.
- **ZIP bomb protection:** Bounded entry count, per-entry uncompressed size cap, and max image count during document embedded-media extraction and archive scanning.
- **Model integrity:** SHA-256 verification before creating ONNX Runtime sessions; refuses to load on mismatch.

## Supported Format Matrix

| Category | Formats | Metadata | Provenance / C2PA | Neural Classifier | Signal Forensics |
| --- | --- | --- | --- | --- | --- |
| Images & RAW | JPG, PNG, WEBP, AVIF, HEIC/HEIF, TIFF, BMP, GIF, DNG/CR2/NEF/ARW | Yes | Yes | Yes (non-RAW raster via ffmpeg) | ELA, JPEG, FFT, resampling, chroma, entropy |
| Video | MP4, MOV, AVI, MKV, WEBM, 3GP | Yes | Yes | Per-frame (adaptive ≤8 frames) | Scene change, temporal variance, A/V drift |
| Audio | WAV, MP3, FLAC, M4A, OGG | Yes | Yes | `unsupported` | Multi-segment FFT, bandwidth, splice, noise |
| Documents | PDF, DOCX, XLSX, PPTX, ODT, ODS, ODP | Yes | Embedded images | Embedded images only (`textAiDetection: unsupported`) | Links, authors, XML anomalies, OCR probe |
| Source Code | JS/TS/PY/Java/C/C++/Go/Rust/PHP/HTML/CSS/JSON/etc. | Yes | Explicit markers | `unsupported` (style-neutral policy) | Static secrets & complexity scan |
| Archives / Binaries | ZIP, TAR, JAR, APK, ELF, PE, Mach-O | Yes | Absent unless embedded | `unsupported` | Entropy, structure, zip-bomb safe tree |

## Benchmarking & Calibration

Run `npx tsx scripts/eval-ai-detector.ts` to regenerate `docs/evaluation-results.json` and `docs/EVALUATION.md`. Splits are strictly source-disjoint before degradations, include leave-one-generator-out CV, compute Wilson 95% CIs (`server/lib/evalMetrics.ts`), and enforce `realBaseCount >= 30 && fpr <= 0.05 && fprCi.high <= 0.10` before disabling advisory-only mode.
