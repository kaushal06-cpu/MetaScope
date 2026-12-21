# Model Card — MetaScope Local Visual Classifier

## Model Identity

| Property | Value |
| --- | --- |
| Model Name | `CommunityForensics-DeepfakeDet-ViT` (int8 quantized ONNX) |
| Upstream Repository | `buildborderless/CommunityForensics-DeepfakeDet-ViT` |
| Pinned Revision | `ac6ee457bea904a373065754107451793b56db00` |
| Local File | `server/assets/models/community-forensics-vit-s-int8.onnx` |
| File Size | `23,028,026` bytes (22.0 MiB) |
| Pinned SHA-256 | `968f113f1107d58bfc73444b6e87020e2d541780ad43b7a1ac3e3b18b86c2bbd` |
| Architecture | ViT-Small (`num_attention_heads=6`, `intermediate_size=1536`, `num_labels=1`, patch 16, input `384×384`) |
| Output | Single logit `logits[0]` → `sigmoid(logits[0] / T) = p(AI)` |
| License | MIT |
| Paper Reference | *Community Forensics: Using Thousands of Generators to Train Fake Image Detectors* (CVPR 2025) |
| Inference Runtime | Local `onnxruntime-node` (CPU, zero network transfer) |

## Verification & Integrity Fix

- **Broken community mirror avoided:** An older third-party export (`onnx-community/CommunityForensics-DeepfakeDet-ViT-ONNX`) carried mismatched architecture config (`intermediate_size=3072`, `num_attention_heads=12`, incorrect output head). MetaScope uses the **corrected official** `buildborderless/CommunityForensics-DeepfakeDet-ViT` ONNX export (`onnx/model_int8.onnx`) verified at load time against the pinned SHA-256 checksum above.
- **Refusal on mismatch:** `server/lib/onnxClassifier.ts` computes the SHA-256 digest before creating an ONNX Runtime session and refuses to load if the digest does not match `server/assets/models/model-meta.json`.

## Preprocessing & Calibration

- **Small / medium images (`< 768×768`):** Resize shortest edge to `440 px` (bicubic via `ffmpeg`), center crop `384×384`, convert RGB `[0, 1]`, normalize using CLIP channel mean/std.
- **Large images (`≥ 768×768`):** Extract up to 5 native-resolution `384×384` tiles (center + four quadrants) without destructive downscaling.
- **Uncertain band:** Calibrated probabilities in `[0.35, 0.65]` always map to `Inconclusive`.
- **Temperature scaling:** Fits scalar `T` by minimizing negative log-likelihood (NLL) on a held-out calibration split in `scripts/eval-ai-detector.ts`. When no passing evaluation exists, or when measured non-AI false-positive rate exceeds `5%`, the classifier defaults automatically to **display-only advisory mode** (`advisoryOnly: true`).

## Training Data Summary & Known Limits

According to the upstream CVPR 2025 release documentation, the backbone was trained on the **Community Forensics** dataset covering thousands of generators (over 2.7M image samples across open-weight and commercial image synthesis pipelines) paired with real photographic corpora. MetaScope does **not** quote upstream paper benchmarks as its own accuracy claims; only measurements produced by `scripts/eval-ai-detector.ts` on MetaScope's documented evaluation set (see `docs/EVALUATION.md`) are surfaced in the UI and README.

### Key Limitations

1. **No certainty / never proves origin:** A low classifier probability never proves a photo was captured by a camera or is free of AI manipulation.
2. **Degradations hurt accuracy:** Heavy JPEG recompression, messaging-app resizing (e.g., WhatsApp/Instagram), cropping, screenshots, and color grading degrade high-frequency cues and shift calibration.
3. **Unseen generators & domain shift:** Outputs from newer generators released after training, heavily stylized digital art, CGI renders, scanned film, or HDR computational photography can produce errors in both directions.
4. **Int8 quantization drift:** Post-training int8 quantization trades a small numerical shift for reduced disk/RAM footprint and faster CPU execution.
5. **Not a video/audio/text model:** Video support applies this image model independently to sampled frames (reported as per-frame stats, never a single video score). Audio and text/code classification are **not** supported.

## How to Verify the Checksum

```bash
sha256sum server/assets/models/community-forensics-vit-s-int8.onnx
# Expected:
# 968f113f1107d58bfc73444b6e87020e2d541780ad43b7a1ac3e3b18b86c2bbd
```

## Bundled Invisible Watermark Decoder (Adobe Trustmark)

MetaScope bundles the public **Adobe Trustmark** (`Q / BCH_5`) ONNX models locally in `server/assets/models/trustmark/` so invisible watermark checking runs completely offline on images with zero outbound calls:

| File | Source | Pinned SHA-256 |
| --- | --- | --- |
| `decoder_Q.onnx` | `https://cai-watermark.adobe.net/watermarking/trustmark-models/decoder_Q.onnx` | `ee3268f057c9dabef680e169302f5973d0589feea86189ed229a896cc3aa88df` |
| `encoder_Q.onnx` | `https://cai-watermark.adobe.net/watermarking/trustmark-models/encoder_Q.onnx` | `19b3d1b25836130ffd78775a8f61539f993375d1823ef0e59ba5b8dffb4f892d` |

- **Checksum verification:** `server/lib/onnxClassifier.ts` verifies the SHA-256 digest of `decoder_Q.onnx` before loading and refuses to initialize on mismatch.
- **Override:** Set `TRUSTMARK_MODEL_PATH` to point to a custom local Trustmark model directory.
- **Honest interpretation:** A detected Trustmark payload is strong evidence of a watermarked pipeline (though not a cryptographic signature). `"not_detected"` carries **no meaning** because watermarks are easily removed by cropping, resizing, screenshots, or recompression, and many generators do not embed Trustmark.
- **Google SynthID:** Google DeepMind has **not** released a public local decoder for SynthID **image, video, or audio** watermarks (weights and detection keys remain proprietary). MetaScope checks authoritative SynthID provenance metadata (Layer A) and Google LLC C2PA manifests (Layer B), while always listing proprietary SynthID pixel/audio decoding under *"What was NOT checked"* (and directing users to Google's official SynthID Detector web tool for manual verification).

## Default Modes, Acceleration & Online C2PA Opt-In

- `PIXEL_DETECTOR` defaults to **`onnx`** (runs the local bundled `CommunityForensics-DeepfakeDet-ViT` int8 model offline). Set `PIXEL_DETECTOR=none` to disable neural classification or `PIXEL_DETECTOR=http` for a custom remote endpoint (SSRF-guarded to public `http`/`https` hosts unless `ALLOW_PRIVATE_PIXEL_DETECTOR_URL=true`).
- `ORT_PROVIDER` supports `auto`, `cpu`, `cuda`, and `dml`, automatically probing available backends in `onnxruntime-node` and falling back to CPU when GPU providers are not bundled.
- `C2PA_ONLINE_VERIFY` defaults to **`false`** (keeps files and manifest URLs strictly offline). Operators may set `C2PA_ONLINE_VERIFY=true` or users may check the per-upload *"Check C2PA online revocation & remote manifests"* toggle in Server Mode to enable live `ocspFetch` and `remoteManifestFetch` verification via `@contentauth/c2pa-node`.
- **Advisory Guard:** `onnxClassifier.ts` keeps `advisoryOnly: true` whenever `eval/evaluation-results.json` has fewer than `30` real base photographs, measured FPR exceeds `5%`, or the upper 95% Wilson CI of FPR exceeds `10%`.
- **Trustmark Payload Validation:** For `Q / BCH_5`, decoded binary payloads are verified to be exactly 61 bits to reject spurious BCH collisions on synthetic high-frequency test patterns (0 false positives across the 10 pre-2019 Wikimedia Commons photos).
- **Reproducible Model Fetch:** Run `npx tsx scripts/fetch-models.ts` to download and SHA-256-verify all 3 pinned ONNX files (`community-forensics-vit-s-int8.onnx`, `decoder_Q.onnx`, `encoder_Q.onnx`), or `npx tsx scripts/fetch-models.ts --verify-only` in CI.

## Researched Alternative Models (Not Shipped as Defaults)

| Modality | Repository | License | Revision | Approx. Size | Training Scope | Decision |
| --- | --- | --- | --- | --- | --- | --- |
| Image | `onnx-community/ai-image-detection-ONNX` (`capcheck/ai-image-detection`) | Apache-2.0 | `e3cfe99f…65603` | `87.3 MB` (`int8`) | CIFAKE (32×32 upscaled SD 1.4 / CIFAR-10) | Cataloged in `server/lib/classifiers/registry.ts` as optional comparative baseline only; NOT a replacement for CommunityForensics. |
| Audio | `ai8shiro/deepfake-audio-wav2vec2-ONNX` (`Vansh180/deepfake-audio-wav2vec2`) | MIT | `78a7991b…cc78a` | `89.9 MB` (`q4`) | Balanced ASVspoof 2021 PA (physical access replay) | **Not integrated** — replay-attack training does not generalize reliably to modern TTS, voice cloning, or AI music. Audio neural detection remains `unsupported`. |

## Verified Shipped Model Inventory (Local Disk)

All three required ONNX weights are verified on disk with exact SHA-256 matches:
1. `server/assets/models/community-forensics-vit-s-int8.onnx` — `968f113f1107d58bfc73444b6e87020e2d541780ad43b7a1ac3e3b18b86c2bbd`
2. `server/assets/models/trustmark/decoder_Q.onnx` — `ee3268f057c9dabef680e169302f5973d0589feea86189ed229a896cc3aa88df`
3. `server/assets/models/trustmark/encoder_Q.onnx` — `19b3d1b25836130ffd78775a8f61539f993375d1823ef0e59ba5b8dffb4f892d`

