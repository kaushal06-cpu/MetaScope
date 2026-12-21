# Comparative Evaluation: CommunityForensics vs capcheck (CIFAKE)

- **Manifest:** `eval/manifest-splits.json` (shared source-disjoint splits: `{"test":12,"calibration":8,"validation":3}`)
- **Total Evaluated Variants per Model:** 276 (12 degradations across 23 base images)
- **Historical Snapshot Preserved:** `docs/evaluation-history/2026-12-20-v2-community-forensics-vit-s-int8.json`
- **Decision:** **Keep `community-forensics-vit-s-int8` as primary.** `capcheck-vit-cifake-int8` exhibited **58.3%** FPR on real pre-2019 photographs (AUROC 0.5722) vs **0.0%** FPR (AUROC 0.8713) for CommunityForensics.

## Held-Out Test Split (144 Variants: 60 Real / 84 AI)

| Model | Precision (>0.65) | Recall (>0.65) [95% CI] | FPR (>0.65) [95% CI] | FNR (<0.35) | TP / FP / TN / FN | AUROC | AUPRC | Brier | ECE |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `community-forensics-vit-s-int8` | 100.0% | 20.2% [13.0%, 30.0%] | 0.0% [0.0%, 6.0%] | 60.7% | 17/0/58/51 | 0.8713 | 0.9040 | 0.2667 | 0.3018 |
| `capcheck-vit-cifake-int8` | 62.4% | 69.0% [58.5%, 77.9%] | 58.3% [45.7%, 69.9%] | 0.0% | 58/35/0/0 | 0.5722 | 0.6700 | 0.2442 | 0.2276 |

## Social-Media & Degradation Robustness (All 276 Variants)

| Degradation | CF Recall | CF FPR | CF AUROC | capcheck Recall | capcheck FPR | capcheck AUROC |
| --- | --- | --- | --- | --- | --- | --- |
| `original` | 38.5% | 0.0% | 0.9846 | 53.8% | 60.0% | 0.4923 |
| `jpeg_q90` | 15.4% | 0.0% | 0.8154 | 53.8% | 60.0% | 0.4923 |
| `jpeg_q75` | 7.7% | 0.0% | 0.7692 | 53.8% | 60.0% | 0.4846 |
| `jpeg_q50` | 15.4% | 0.0% | 0.7692 | 53.8% | 60.0% | 0.4846 |
| `jpeg_q30` | 15.4% | 0.0% | 0.6846 | 53.8% | 60.0% | 0.4846 |
| `resize_50pct` | 7.7% | 0.0% | 0.7769 | 53.8% | 60.0% | 0.5077 |
| `center_crop_70pct` | 15.4% | 0.0% | 0.9077 | 46.2% | 40.0% | 0.4846 |
| `screenshot_png` | 38.5% | 0.0% | 0.9846 | 53.8% | 60.0% | 0.4615 |
| `whatsapp_style` | 7.7% | 0.0% | 0.7538 | 53.8% | 60.0% | 0.5000 |
| `instagram_style` | 7.7% | 0.0% | 0.7615 | 53.8% | 60.0% | 0.4923 |
| `color_adjust` | 7.7% | 0.0% | 0.8923 | 53.8% | 50.0% | 0.4846 |
| `metadata_stripped` | 38.5% | 0.0% | 0.9846 | 53.8% | 60.0% | 0.4923 |

## Leave-One-Generator-Out (Unseen Generator CV)

| Held-out Generator | CF Recall | CF FPR | CF AUROC | capcheck Recall | capcheck FPR | capcheck AUROC |
| --- | --- | --- | --- | --- | --- | --- |
| `image-gen-tool` | 0.0% | 0.0% | 0.8573 | 31.9% | 63.3% | 0.3623 |
| `stable-diffusion-commons` | 29.2% | 0.0% | 0.7915 | 54.2% | 61.7% | 0.4778 |
| `midjourney-commons` | 38.9% | 0.0% | 0.9685 | 94.4% | 68.3% | 0.7926 |
