# MetaScope AI Classifier Evaluation Report

- **Evaluated Date:** 2026-12-20
- **Model:** `capcheck/ai-image-detection (onnx-community int8)` (`capcheck-vit-cifake-int8`) v1.0-int8 (Apache-2.0)
- **SHA-256:** `08b349f1b535f2f0cc2a8610bbf57c27593a0364e78b6c91205c0ff2bf29d714`
- **Manifest:** `eval/manifest-splits.json` (shared splits: `{"test":12,"calibration":8,"validation":3}`)
- **Base Dataset:** 23 images (10 pre-2019 real Wikimedia Commons photos [2006-01-04 to 2012-03-14], 13 AI-generated images across 3 generators; target 1,000 NOT met)
- **Total Evaluated Variants:** 276 (12 degradations; source-level split performed BEFORE degradations to prevent leakage)
- **Uncertain Band:** `[0.35, 0.65]` → mapped to `Inconclusive`
- **Calibration:** Temperature scaling `T = 4` (NLL `1.2089` → `0.7127` on 16 calibration samples)
- **Default Mode:** `ADVISORY ONLY` — Display-only advisory mode: only 10 real base photo(s) in eval set (minimum 30 required before disabling advisory guard).

> **Honesty & sample-size warning:** Every number below was measured directly by running `npx tsx scripts/eval-ai-detector.ts` on `eval/manifest-splits.json`. With only 23 base images (10 real), confidence intervals are wide and the classifier **remains in advisory-only mode** until a larger independently curated dataset (≥30 real base photos, FPR upper 95% CI ≤ 10%) passes.

## Overall Summary (Band Thresholds: <0.35 / >0.65 & Binary ≥0.50)

| Slice | N (real/ai) | Acc (≥0.50) | Prec (>0.65) | Recall (>0.65) | Spec (<0.35) | FPR (>0.65) | FNR (<0.35) | F1 (>0.65) | AUROC | AUPRC | Brier | ECE | Uncertain |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| All variants (cal + val + test) | 276 (120/156) | 61.2% | 54.6% | 53.2% | 0.0% | 57.5% | 0.0% | 0.5390 | 0.4851 | 0.5639 | 0.2626 | 0.1548 | 44.9% |
| Originals only (cal + val + test) | 23 (10/13) | 56.5% | 53.8% | 53.8% | 0.0% | 60.0% | 0.0% | 0.5385 | 0.4923 | 0.5940 | 0.2633 | 0.1150 | 43.5% |
| Validation split (all variants) | 36 (24/12) | 33.3% | 7.7% | 8.3% | 0.0% | 50.0% | 0.0% | 0.0800 | 0.5000 | 0.3273 | 0.3573 | 0.5596 | 63.9% |
| Held-out test (all variants) | 144 (60/84) | 66.7% | 62.4% | 69.0% | 0.0% | 58.3% | 0.0% | 0.6554 | 0.5722 | 0.6700 | 0.2442 | 0.2276 | 35.4% |
| Held-out test (originals only) | 12 (5/7) | 66.7% | 62.5% | 71.4% | 0.0% | 60.0% | 0.0% | 0.6667 | 0.5714 | 0.6977 | 0.2432 | 0.2311 | 33.3% |

## Confusion Matrix & 95% Wilson CIs (Held-out Test, all variants)

- **TP (>0.65):** 58 · **FP (>0.65):** 35 · **TN (<0.35):** 0 · **FN (<0.35):** 0
- **Inconclusive [0.35, 0.65]:** 25 real, 26 AI
- **FPR 95% CI:** [45.7%, 69.9%] · **Recall 95% CI:** [58.5%, 77.9%] · **Specificity 95% CI:** [0.0%, 6.0%] · **Acc@0.50 95% CI:** [58.6%, 73.8%]

## Leave-One-Generator-Out (Unseen Generator Cross-Validation)

| Held-out Generator | Fitted T | N (real/ai) | Recall (>0.65) | FPR (>0.65) | FNR (<0.35) | AUROC | AUPRC | Brier | Uncertain |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `image-gen-tool` | 3.3 | 132 (60/72) | 31.9% | 63.3% | 0.0% | 0.3623 | 0.4478 | 0.2985 | 53.8% |
| `stable-diffusion-commons` | 3.4 | 108 (60/48) | 54.2% | 61.7% | 0.0% | 0.4778 | 0.3987 | 0.2993 | 41.7% |
| `midjourney-commons` | 3.15 | 96 (60/36) | 94.4% | 68.3% | 0.0% | 0.7926 | 0.7161 | 0.3143 | 21.9% |

## Per-Generator Breakdown (paired vs. all pre-2019 real photos)

| Generator | N (real/ai) | Precision (>0.65) | Recall (>0.65) | FPR (>0.65) | AUROC | AUPRC | Mean p(AI) | Uncertain |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `image-gen-tool` | 192 (120/72) | 25.0% | 31.9% | 57.5% | 0.3466 | 0.2874 | 59.6% | 52.1% |
| `camera_pre2019` | 120 (120/0) | 0.0% | — | 57.5% | — | — | 65.0% | 42.5% |
| `stable-diffusion-commons` | 168 (120/48) | 27.4% | 54.2% | 57.5% | 0.4917 | 0.2600 | 66.3% | 43.5% |
| `midjourney-commons` | 156 (120/36) | 33.0% | 94.4% | 57.5% | 0.7532 | 0.5432 | 74.5% | 34.0% |

## Robustness by Degradation

| Degradation | N (real/ai) | Recall (>0.65) | Spec (<0.35) | FPR (>0.65) | AUROC | AUPRC | Brier | ECE | Uncertain |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `original` | 23 (10/13) | 53.8% | 0.0% | 60.0% | 0.4923 | 0.5940 | 0.2633 | 0.1150 | 43.5% |
| `jpeg_q90` | 23 (10/13) | 53.8% | 0.0% | 60.0% | 0.4923 | 0.5988 | 0.2632 | 0.1552 | 43.5% |
| `jpeg_q75` | 23 (10/13) | 53.8% | 0.0% | 60.0% | 0.4846 | 0.5877 | 0.2613 | 0.1971 | 43.5% |
| `jpeg_q50` | 23 (10/13) | 53.8% | 0.0% | 60.0% | 0.4846 | 0.5921 | 0.2628 | 0.1984 | 43.5% |
| `jpeg_q30` | 23 (10/13) | 53.8% | 0.0% | 60.0% | 0.4846 | 0.5933 | 0.2627 | 0.1553 | 43.5% |
| `resize_50pct` | 23 (10/13) | 53.8% | 0.0% | 60.0% | 0.5077 | 0.6016 | 0.2620 | 0.2001 | 43.5% |
| `center_crop_70pct` | 23 (10/13) | 46.2% | 0.0% | 40.0% | 0.4846 | 0.5501 | 0.2618 | 0.1972 | 56.5% |
| `screenshot_png` | 23 (10/13) | 53.8% | 0.0% | 60.0% | 0.4615 | 0.5782 | 0.2653 | 0.2002 | 43.5% |
| `whatsapp_style` | 23 (10/13) | 53.8% | 0.0% | 60.0% | 0.5000 | 0.5961 | 0.2628 | 0.1558 | 43.5% |
| `instagram_style` | 23 (10/13) | 53.8% | 0.0% | 60.0% | 0.4923 | 0.5940 | 0.2624 | 0.1550 | 43.5% |
| `color_adjust` | 23 (10/13) | 53.8% | 0.0% | 50.0% | 0.4846 | 0.5925 | 0.2608 | 0.1153 | 47.8% |
| `metadata_stripped` | 23 (10/13) | 53.8% | 0.0% | 60.0% | 0.4923 | 0.5940 | 0.2633 | 0.1150 | 43.5% |

## Dataset Provenance & Methodology

- Source URLs, licenses, upload dates, shared splits, and SHA-256 checksums are recorded in `eval/manifest-splits.json`.
- Calibration, validation, and test splits are partitioned strictly by `originalSourceId` **before** generating JPEG/resize/crop/screenshot/WhatsApp/Instagram/color-adjust variants.
- Leave-one-generator-out CV fits temperature scaling without seeing any sample from the held-out AI generator.
