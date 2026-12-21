# MetaScope AI Classifier Evaluation Report

- **Evaluated Date:** 2026-12-20
- **Model:** `CommunityForensics-DeepfakeDet-ViT (int8 ONNX)` (`community-forensics-vit-s-int8`) v1.1-int8 (MIT)
- **SHA-256:** `968f113f1107d58bfc73444b6e87020e2d541780ad43b7a1ac3e3b18b86c2bbd`
- **Manifest:** `eval/manifest-splits.json` (shared splits: `{"test":12,"calibration":8,"validation":3}`)
- **Base Dataset:** 23 images (10 pre-2019 real Wikimedia Commons photos [2006-01-04 to 2012-03-14], 13 AI-generated images across 3 generators; target 1,000 NOT met)
- **Total Evaluated Variants:** 276 (12 degradations; source-level split performed BEFORE degradations to prevent leakage)
- **Uncertain Band:** `[0.35, 0.65]` → mapped to `Inconclusive`
- **Calibration:** Temperature scaling `T = 4` (NLL `2.0775` → `0.7916` on 16 calibration samples)
- **Default Mode:** `ADVISORY ONLY` — Display-only advisory mode: only 10 real base photo(s) in eval set (minimum 30 required before disabling advisory guard).

> **Honesty & sample-size warning:** Every number below was measured directly by running `npx tsx scripts/eval-ai-detector.ts` on `eval/manifest-splits.json`. With only 23 base images (10 real), confidence intervals are wide and the classifier **remains in advisory-only mode** until a larger independently curated dataset (≥30 real base photos, FPR upper 95% CI ≤ 10%) passes.

## Overall Summary (Band Thresholds: <0.35 / >0.65 & Binary ≥0.50)

| Slice | N (real/ai) | Acc (≥0.50) | Prec (>0.65) | Recall (>0.65) | Spec (<0.35) | FPR (>0.65) | FNR (<0.35) | F1 (>0.65) | AUROC | AUPRC | Brier | ECE | Uncertain |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| All variants (cal + val + test) | 276 (120/156) | 60.5% | 100.0% | 17.9% | 98.3% | 0.0% | 59.6% | 0.3043 | 0.8506 | 0.8944 | 0.2572 | 0.2852 | 13.4% |
| Originals only (cal + val + test) | 23 (10/13) | 82.6% | 100.0% | 38.5% | 100.0% | 0.0% | 23.1% | 0.5556 | 0.9846 | 0.9886 | 0.1452 | 0.2355 | 21.7% |
| Validation split (all variants) | 36 (24/12) | 91.7% | 100.0% | 58.3% | 100.0% | 0.0% | 8.3% | 0.7368 | 1.0000 | 1.0000 | 0.0626 | 0.1763 | 11.1% |
| Held-out test (all variants) | 144 (60/84) | 58.3% | 100.0% | 20.2% | 96.7% | 0.0% | 60.7% | 0.3366 | 0.8713 | 0.9040 | 0.2667 | 0.3018 | 12.5% |
| Held-out test (originals only) | 12 (5/7) | 83.3% | 100.0% | 42.9% | 100.0% | 0.0% | 14.3% | 0.6000 | 1.0000 | 1.0000 | 0.1337 | 0.2216 | 25.0% |

## Confusion Matrix & 95% Wilson CIs (Held-out Test, all variants)

- **TP (>0.65):** 17 · **FP (>0.65):** 0 · **TN (<0.35):** 58 · **FN (<0.35):** 51
- **Inconclusive [0.35, 0.65]:** 2 real, 16 AI
- **FPR 95% CI:** [0.0%, 6.0%] · **Recall 95% CI:** [13.0%, 30.0%] · **Specificity 95% CI:** [88.6%, 99.1%] · **Acc@0.50 95% CI:** [50.2%, 66.1%]

## Leave-One-Generator-Out (Unseen Generator Cross-Validation)

| Held-out Generator | Fitted T | N (real/ai) | Recall (>0.65) | FPR (>0.65) | FNR (<0.35) | AUROC | AUPRC | Brier | Uncertain |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `image-gen-tool` | 4 | 132 (60/72) | 0.0% | 0.0% | 80.6% | 0.8573 | 0.8530 | 0.3007 | 12.1% |
| `stable-diffusion-commons` | 4 | 108 (60/48) | 29.2% | 0.0% | 45.8% | 0.7915 | 0.8207 | 0.2032 | 13.0% |
| `midjourney-commons` | 4 | 96 (60/36) | 38.9% | 0.0% | 36.1% | 0.9685 | 0.9443 | 0.1137 | 11.5% |

## Per-Generator Breakdown (paired vs. all pre-2019 real photos)

| Generator | N (real/ai) | Precision (>0.65) | Recall (>0.65) | FPR (>0.65) | AUROC | AUPRC | Mean p(AI) | Uncertain |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `image-gen-tool` | 192 (120/72) | — | 0.0% | 0.0% | 0.8402 | 0.7483 | 28.4% | 8.3% |
| `camera_pre2019` | 120 (120/0) | — | — | 0.0% | — | — | 14.0% | 1.7% |
| `stable-diffusion-commons` | 168 (120/48) | 100.0% | 29.2% | 0.0% | 0.7739 | 0.7369 | 42.1% | 8.3% |
| `midjourney-commons` | 156 (120/36) | 100.0% | 38.9% | 0.0% | 0.9736 | 0.9217 | 55.1% | 7.0% |

## Robustness by Degradation

| Degradation | N (real/ai) | Recall (>0.65) | Spec (<0.35) | FPR (>0.65) | AUROC | AUPRC | Brier | ECE | Uncertain |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `original` | 23 (10/13) | 38.5% | 100.0% | 0.0% | 0.9846 | 0.9886 | 0.1452 | 0.2355 | 21.7% |
| `jpeg_q90` | 23 (10/13) | 15.4% | 100.0% | 0.0% | 0.8154 | 0.8792 | 0.2718 | 0.2983 | 4.3% |
| `jpeg_q75` | 23 (10/13) | 7.7% | 100.0% | 0.0% | 0.7692 | 0.8274 | 0.2961 | 0.3225 | 8.7% |
| `jpeg_q50` | 23 (10/13) | 15.4% | 90.0% | 0.0% | 0.7692 | 0.8216 | 0.3014 | 0.3530 | 13.0% |
| `jpeg_q30` | 23 (10/13) | 15.4% | 90.0% | 0.0% | 0.6846 | 0.7523 | 0.3166 | 0.3031 | 17.4% |
| `resize_50pct` | 23 (10/13) | 7.7% | 100.0% | 0.0% | 0.7769 | 0.8520 | 0.2901 | 0.3117 | 13.0% |
| `center_crop_70pct` | 23 (10/13) | 15.4% | 100.0% | 0.0% | 0.9077 | 0.9392 | 0.2427 | 0.2824 | 13.0% |
| `screenshot_png` | 23 (10/13) | 38.5% | 100.0% | 0.0% | 0.9846 | 0.9886 | 0.1447 | 0.2334 | 21.7% |
| `whatsapp_style` | 23 (10/13) | 7.7% | 100.0% | 0.0% | 0.7538 | 0.8208 | 0.3031 | 0.3278 | 8.7% |
| `instagram_style` | 23 (10/13) | 7.7% | 100.0% | 0.0% | 0.7615 | 0.8323 | 0.3269 | 0.3509 | 8.7% |
| `color_adjust` | 23 (10/13) | 7.7% | 100.0% | 0.0% | 0.8923 | 0.9386 | 0.3020 | 0.3489 | 8.7% |
| `metadata_stripped` | 23 (10/13) | 38.5% | 100.0% | 0.0% | 0.9846 | 0.9886 | 0.1452 | 0.2355 | 21.7% |

## Dataset Provenance & Methodology

- Source URLs, licenses, upload dates, shared splits, and SHA-256 checksums are recorded in `eval/manifest-splits.json`.
- Calibration, validation, and test splits are partitioned strictly by `originalSourceId` **before** generating JPEG/resize/crop/screenshot/WhatsApp/Instagram/color-adjust variants.
- Leave-one-generator-out CV fits temperature scaling without seeing any sample from the held-out AI generator.
