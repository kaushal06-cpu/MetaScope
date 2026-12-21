/**
 * Reproducible, license-verified evaluation dataset builder & validator for MetaScope.
 *
 * Design guarantees:
 *   - Requires explicit ground-truth labels (`real` | `ai` | `ai_edited`). Unknown labels rejected.
 *   - Requires documented licenses (rejects `UNVERIFIED_LOCAL`, `unknown`, empty, etc. in benchmark mode).
 *   - Requires verifiable `https://` / `http://` source URLs (local generated fixtures explicitly flagged).
 *   - Computes SHA-256 on disk and enforces zero duplicate `sha256` or `originalSourceId` across splits.
 *   - Uses deterministic `sha256(originalSourceId)` source-level splits (`calibration`, `validation`, `test`)
 *     shared directly with `scripts/eval-ai-detector.ts`.
 *   - NEVER reports `targetCount` (default 1000) as achieved when `actualCount < targetCount`.
 *
 * Usage:
 *   npx tsx scripts/build-eval-dataset.ts --verify eval/manifest.json
 *   npx tsx scripts/build-eval-dataset.ts --assign-splits eval/manifest.json --out eval/manifest-splits.json
 *   npx tsx scripts/build-eval-dataset.ts --dir eval/dataset --target 1000 --allow-unverified-draft
 */
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export type DatasetLabel = 'real' | 'ai' | 'ai_edited';
export type DatasetSplit = 'calibration' | 'validation' | 'test';

export interface DatasetEntryV2 {
  id: string;
  originalSourceId: string;
  path: string;
  label: DatasetLabel;
  generator: string;
  generatorFamily?: string;
  domain?: string;
  source: string;
  sourceVerified: boolean;
  license: string;
  uploadDate: string;
  split: DatasetSplit;
  sha256: string;
  dhash64?: string;
  bytes: number;
}

export interface NearDuplicateLeak {
  aId: string;
  aSplit: DatasetSplit;
  bId: string;
  bSplit: DatasetSplit;
  hammingDistance: number;
}

export interface ManifestVerificationResult {
  ok: boolean;
  benchmarkEligible: boolean;
  targetCount: number;
  actualCount: number;
  targetMet: boolean;
  realTargetMet: boolean;
  aiTargetMet: boolean;
  generatorFamiliesCount: number;
  generatorFamiliesMet: boolean;
  missing: number;
  checksumMismatch: number;
  unknownLabelCount: number;
  unverifiedLicenseCount: number;
  unverifiedSourceCount: number;
  localFixtureCount: number;
  crossSplitSourceLeaks: string[];
  crossSplitHashLeaks: string[];
  crossSplitNearDuplicateLeaks: NearDuplicateLeak[];
  nearDuplicateCheckExecuted: boolean;
  nearDuplicateCheckedCount: number;
  nearDuplicateMaxDistance: number | null;
  dhashFailures: Array<{ id: string; path: string; reason: string }>;
  duplicateHashes: string[];
  splitCounts: Record<string, number>;
  labelCounts: Record<string, number>;
  generatorCounts: Record<string, number>;
  errors: string[];
  warnings: string[];
}

const VALID_LABELS = new Set<DatasetLabel>(['real', 'ai', 'ai_edited']);
const VALID_SPLITS = new Set<DatasetSplit>(['calibration', 'validation', 'test']);
const REJECTED_LICENSES = new Set([
  '',
  'unknown',
  'unverified',
  'unverified_local',
  'none',
  'todo',
  'tbd',
  'n/a',
]);
const IMAGE_EXTS = new Set(['.jpg', '.jpeg', '.png', '.webp', '.avif', '.bmp', '.tiff', '.tif']);

export function sha256File(filePath: string): string {
  const hash = crypto.createHash('sha256');
  hash.update(fs.readFileSync(filePath));
  return hash.digest('hex');
}

export function normalizeOriginalSourceId(item: Record<string, unknown>): string {
  const explicit = typeof item.originalSourceId === 'string' ? item.originalSourceId.trim() : '';
  if (explicit) return explicit;
  const id = typeof item.id === 'string' ? item.id.trim() : '';
  if (id) return id.replace(/__(jpeg|resize|crop|screenshot|whatsapp|instagram|color|stripped).*$/i, '');
  const src = typeof item.source === 'string' ? item.source.trim() : '';
  if (src) return src;
  return String(item.path ?? '');
}

export function assignSourceSplit(originalSourceId: string): DatasetSplit {
  const digest = crypto.createHash('sha256').update(originalSourceId).digest();
  const bucket = digest[0] % 10;
  if (bucket < 3) return 'calibration'; // 30%
  if (bucket < 5) return 'validation'; // 20%
  return 'test'; // 50%
}

function isHttpUrl(value: string): boolean {
  try {
    const u = new URL(value);
    return u.protocol === 'https:' || u.protocol === 'http:';
  } catch {
    return false;
  }
}

export function isDocumentedLicense(license: string): boolean {
  const norm = license.trim().toLowerCase();
  if (!norm || REJECTED_LICENSES.has(norm)) return false;
  if (norm.includes('unverified')) return false;
  return true;
}

/**
 * Computes a 64-bit perceptual difference hash (dHash) via ffmpeg 9x8 grayscale scaling.
 * Returns a 16-char lowercase hex string, or null if decoding fails.
 */
export function computeDhash64(filePath: string): string | null {
  try {
    const raw = execFileSync(
      'ffmpeg',
      ['-v', 'error', '-i', filePath, '-frames:v', '1', '-vf', 'scale=9:8:flags=area', '-f', 'rawvideo', '-pix_fmt', 'gray', 'pipe:1'],
      { maxBuffer: 4096, timeout: 5000 }
    );
    if (raw.length < 72) return null;
    let bits = 0n;
    for (let y = 0; y < 8; y += 1) {
      for (let x = 0; x < 8; x += 1) {
        const left = raw[y * 9 + x];
        const right = raw[y * 9 + x + 1];
        bits = (bits << 1n) | (left > right ? 1n : 0n);
      }
    }
    return bits.toString(16).padStart(16, '0');
  } catch {
    return null;
  }
}

export function hammingDistanceHex(hexA: string, hexB: string): number {
  const a = BigInt(`0x${hexA}`);
  const b = BigInt(`0x${hexB}`);
  let x = a ^ b;
  let dist = 0;
  while (x > 0n) {
    dist += Number(x & 1n);
    x >>= 1n;
  }
  return dist;
}

export function findCrossSplitNearDuplicates(
  entries: Array<{ id: string; split: DatasetSplit; dhash64: string }>,
  maxDistance = 6
): NearDuplicateLeak[] {
  const leaks: NearDuplicateLeak[] = [];
  for (let i = 0; i < entries.length; i += 1) {
    for (let j = i + 1; j < entries.length; j += 1) {
      if (entries[i].split === entries[j].split) continue;
      const dist = hammingDistanceHex(entries[i].dhash64, entries[j].dhash64);
      if (dist <= maxDistance) {
        leaks.push({
          aId: entries[i].id,
          aSplit: entries[i].split,
          bId: entries[j].id,
          bSplit: entries[j].split,
          hammingDistance: dist,
        });
      }
    }
  }
  return leaks;
}

export function verifyManifest(
  manifestPath: string,
  options?: {
    targetCount?: number;
    minRealCount?: number;
    minAiCount?: number;
    minGeneratorFamilies?: number;
    requireHttpSources?: boolean;
    checkNearDuplicates?: boolean;
    nearDuplicateMaxDistance?: number;
  }
): ManifestVerificationResult {
  const targetCount = options?.targetCount ?? 1000;
  const minRealCount = options?.minRealCount ?? 500;
  const minAiCount = options?.minAiCount ?? 500;
  const minGeneratorFamilies = options?.minGeneratorFamilies ?? 10;
  const raw = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  const items: Array<Record<string, unknown>> = Array.isArray(raw)
    ? raw
    : ((raw.entries ?? raw.images ?? []) as Array<Record<string, unknown>>);

  let missing = 0;
  let checksumMismatch = 0;
  let unknownLabelCount = 0;
  let unverifiedLicenseCount = 0;
  let unverifiedSourceCount = 0;
  let localFixtureCount = 0;
  const splitCounts: Record<string, number> = {};
  const labelCounts: Record<string, number> = {};
  const generatorCounts: Record<string, number> = {};
  const errors: string[] = [];
  const warnings: string[] = [];

  const sourceToSplits = new Map<string, Set<string>>();
  const hashToSplits = new Map<string, Set<string>>();
  const hashCounts = new Map<string, number>();

  const dhashEntries: Array<{ id: string; split: DatasetSplit; dhash64: string }> = [];
  const dhashFailures: Array<{ id: string; path: string; reason: string }> = [];
  const aiGeneratorFamilies = new Set<string>();
  const nearDuplicateCheckExecuted = Boolean(options?.checkNearDuplicates);
  const nearDuplicateMaxDistance = nearDuplicateCheckExecuted ? (options?.nearDuplicateMaxDistance ?? 6) : null;

  for (const item of items) {
    const id = String(item.id ?? item.path ?? '<unnamed>');
    const relPath = String(item.path ?? '');
    const filePath = path.resolve(process.cwd(), relPath);
    const labelStr = String(item.label ?? '').trim().toLowerCase();
    const licenseStr = String(item.license ?? '').trim();
    const sourceStr = String(item.source ?? '').trim();
    const generatorStr = String(item.generator ?? 'unknown').trim() || 'unknown';
    const generatorFamilyStr = String(item.generatorFamily ?? generatorStr).trim() || generatorStr;
    const originalSourceId = normalizeOriginalSourceId(item);
    const splitRaw = typeof item.split === 'string' ? item.split.trim().toLowerCase() : '';
    const split: DatasetSplit = VALID_SPLITS.has(splitRaw as DatasetSplit)
      ? (splitRaw as DatasetSplit)
      : assignSourceSplit(originalSourceId);

    if (!VALID_LABELS.has(labelStr as DatasetLabel)) {
      unknownLabelCount += 1;
      errors.push(`[label] ${id}: invalid or missing ground-truth label "${labelStr}" (must be real | ai | ai_edited).`);
    }
    if (labelStr === 'ai' || labelStr === 'ai_edited') {
      aiGeneratorFamilies.add(generatorFamilyStr.toLowerCase());
    }

    if (!isDocumentedLicense(licenseStr)) {
      unverifiedLicenseCount += 1;
      errors.push(`[license] ${id}: unverified or missing license "${licenseStr}".`);
    }

    const isFixture = licenseStr.toLowerCase() === 'generated-test-fixture';
    if (isFixture) {
      localFixtureCount += 1;
      if (options?.requireHttpSources) {
        unverifiedSourceCount += 1;
        errors.push(`[source] ${id}: local generated fixture disallowed in strict external-source benchmark mode.`);
      }
    } else if (!isHttpUrl(sourceStr)) {
      unverifiedSourceCount += 1;
      errors.push(`[source] ${id}: source must be a verifiable http(s) URL, got "${sourceStr}".`);
    }

    let actualHash = typeof item.sha256 === 'string' ? item.sha256.trim().toLowerCase() : '';
    if (!relPath || !fs.existsSync(filePath)) {
      missing += 1;
      errors.push(`[missing] ${id}: file not found at ${relPath}`);
    } else {
      const diskHash = sha256File(filePath);
      if (!actualHash) {
        checksumMismatch += 1;
        errors.push(`[checksum] ${id}: missing pinned sha256 in manifest.`);
      } else if (actualHash !== diskHash) {
        checksumMismatch += 1;
        errors.push(`[checksum] ${id}: sha256 mismatch (expected ${actualHash.slice(0, 12)}, got ${diskHash.slice(0, 12)}).`);
      }
      actualHash = diskHash;
      if (options?.checkNearDuplicates) {
        const provided = typeof item.dhash64 === 'string' && item.dhash64.trim().length > 0
          ? item.dhash64.trim().toLowerCase()
          : null;
        // Never silently trust supplied dhash64 values — always recompute from image bytes on disk
        const recomputed = computeDhash64(filePath);
        if (!recomputed) {
          const reason = 'Failed to decode image or compute 64-bit perceptual dHash via ffmpeg';
          dhashFailures.push({ id, path: relPath, reason });
          errors.push(`[dhash] ${id}: ${reason}; refusing to treat skipped near-duplicate check as clean.`);
        } else {
          if (provided && (!/^[a-f0-9]{16}$/.test(provided) || provided !== recomputed)) {
            const reason = `Supplied dhash64 (${provided}) does not match recomputed disk hash (${recomputed})`;
            dhashFailures.push({ id, path: relPath, reason });
            errors.push(`[dhash-mismatch] ${id}: ${reason}.`);
          }
          dhashEntries.push({ id, split, dhash64: recomputed });
        }
      }
    }

    if (actualHash) {
      hashCounts.set(actualHash, (hashCounts.get(actualHash) ?? 0) + 1);
      const hs = hashToSplits.get(actualHash) ?? new Set<string>();
      hs.add(split);
      hashToSplits.set(actualHash, hs);
    }

    const ss = sourceToSplits.get(originalSourceId) ?? new Set<string>();
    ss.add(split);
    sourceToSplits.set(originalSourceId, ss);

    splitCounts[split] = (splitCounts[split] ?? 0) + 1;
    labelCounts[labelStr || 'unknown'] = (labelCounts[labelStr || 'unknown'] ?? 0) + 1;
    generatorCounts[generatorStr] = (generatorCounts[generatorStr] ?? 0) + 1;
  }

  const crossSplitSourceLeaks = [...sourceToSplits.entries()]
    .filter(([, splits]) => splits.size > 1)
    .map(([src]) => src);
  const crossSplitHashLeaks = [...hashToSplits.entries()]
    .filter(([, splits]) => splits.size > 1)
    .map(([h]) => h);
  const duplicateHashes = [...hashCounts.entries()]
    .filter(([, count]) => count > 1)
    .map(([h]) => h);
  const crossSplitNearDuplicateLeaks = options?.checkNearDuplicates
    ? findCrossSplitNearDuplicates(dhashEntries, options.nearDuplicateMaxDistance ?? 6)
    : [];

  if (crossSplitSourceLeaks.length > 0) {
    errors.push(`[leakage] ${crossSplitSourceLeaks.length} originalSourceId(s) appear in multiple splits.`);
  }
  if (crossSplitHashLeaks.length > 0) {
    errors.push(`[leakage] ${crossSplitHashLeaks.length} identical SHA-256 hash(es) appear in multiple splits.`);
  }
  if (crossSplitNearDuplicateLeaks.length > 0) {
    errors.push(`[leakage] ${crossSplitNearDuplicateLeaks.length} cross-split perceptual near-duplicate pair(s) detected via dHash64.`);
  }
  if (duplicateHashes.length > 0) {
    warnings.push(`${duplicateHashes.length} duplicate SHA-256 hash(es) found in manifest.`);
  }

  const targetMet = items.length >= targetCount;
  const realCount = labelCounts.real ?? 0;
  const aiCount = (labelCounts.ai ?? 0) + (labelCounts.ai_edited ?? 0);
  const realTargetMet = realCount >= minRealCount;
  const aiTargetMet = aiCount >= minAiCount;
  const generatorFamiliesCount = aiGeneratorFamilies.size;
  const generatorFamiliesMet = generatorFamiliesCount >= minGeneratorFamilies;

  if (!targetMet) {
    warnings.push(
      `Dataset size ${items.length} is below target ${targetCount} (${Math.round((items.length / Math.max(1, targetCount)) * 100)}% of target). Do NOT claim target achieved.`
    );
  }
  if (!realTargetMet) {
    warnings.push(`Real source count ${realCount} is below Phase 1 benchmark target ${minRealCount}.`);
  }
  if (!aiTargetMet) {
    warnings.push(`AI source count ${aiCount} is below Phase 1 benchmark target ${minAiCount}.`);
  }
  if (!generatorFamiliesMet) {
    warnings.push(`AI generator families count ${generatorFamiliesCount} is below Phase 1 benchmark target ${minGeneratorFamilies}.`);
  }
  if (realCount < 30) {
    warnings.push(
      `Only ${realCount} real base photo(s) present (minimum 30 required before disabling advisory-only classifier guard).`
    );
  }
  if (localFixtureCount > 0) {
    warnings.push(
      `${localFixtureCount} entry(ies) are local generated test fixtures (not externally URL-verified sources).`
    );
  }

  const ok =
    missing === 0 &&
    checksumMismatch === 0 &&
    unknownLabelCount === 0 &&
    unverifiedLicenseCount === 0 &&
    unverifiedSourceCount === 0 &&
    crossSplitSourceLeaks.length === 0 &&
    crossSplitHashLeaks.length === 0 &&
    crossSplitNearDuplicateLeaks.length === 0 &&
    dhashFailures.length === 0;

  return {
    ok,
    benchmarkEligible:
      ok &&
      nearDuplicateCheckExecuted &&
      realTargetMet &&
      aiTargetMet &&
      generatorFamiliesMet &&
      targetMet &&
      localFixtureCount === 0,
    targetCount,
    actualCount: items.length,
    targetMet,
    realTargetMet,
    aiTargetMet,
    generatorFamiliesCount,
    generatorFamiliesMet,
    missing,
    checksumMismatch,
    unknownLabelCount,
    unverifiedLicenseCount,
    unverifiedSourceCount,
    localFixtureCount,
    crossSplitSourceLeaks,
    crossSplitHashLeaks,
    crossSplitNearDuplicateLeaks,
    nearDuplicateCheckExecuted,
    nearDuplicateCheckedCount: dhashEntries.length,
    nearDuplicateMaxDistance,
    dhashFailures,
    duplicateHashes,
    splitCounts,
    labelCounts,
    generatorCounts,
    errors,
    warnings,
  };
}

export function buildSplitManifest(
  inputManifestPath: string,
  targetCount = 1000,
  options?: { checkNearDuplicates?: boolean; nearDuplicateMaxDistance?: number }
): {
  schemaVersion: number;
  generatedAt: string;
  targetCount: number;
  actualCount: number;
  targetMet: boolean;
  splitPolicy: string;
  warnings: string[];
  entries: DatasetEntryV2[];
} {
  const check = verifyManifest(inputManifestPath, {
    targetCount,
    checkNearDuplicates: options?.checkNearDuplicates,
    nearDuplicateMaxDistance: options?.nearDuplicateMaxDistance,
  });
  if (!check.ok) {
    throw new Error(`Input manifest failed verification:\n- ${check.errors.join('\n- ')}`);
  }
  const raw = JSON.parse(fs.readFileSync(inputManifestPath, 'utf8'));
  const items: Array<Record<string, unknown>> = Array.isArray(raw)
    ? raw
    : ((raw.entries ?? raw.images ?? []) as Array<Record<string, unknown>>);

  const entries: DatasetEntryV2[] = items.map((item) => {
    const relPath = String(item.path ?? '').replace(/\\/g, '/');
    const absPath = path.resolve(process.cwd(), relPath);
    const stat = fs.statSync(absPath);
    const originalSourceId = normalizeOriginalSourceId(item);
    const label = String(item.label).trim().toLowerCase() as DatasetLabel;
    const source = String(item.source ?? '').trim();
    const license = String(item.license ?? '').trim();
    const splitRaw = typeof item.split === 'string' ? item.split.trim().toLowerCase() : '';
    const split: DatasetSplit = VALID_SPLITS.has(splitRaw as DatasetSplit)
      ? (splitRaw as DatasetSplit)
      : assignSourceSplit(originalSourceId);

    return {
      id: String(item.id ?? relPath),
      originalSourceId,
      path: relPath,
      label,
      generator: String(item.generator ?? (label === 'real' ? 'camera_verified' : 'unknown')),
      source,
      sourceVerified: isHttpUrl(source),
      license,
      uploadDate: String(item.uploadDate ?? stat.mtime.toISOString().slice(0, 10)),
      split,
      sha256: sha256File(absPath),
      bytes: stat.size,
    };
  });

  // Guarantee zero empty calibration/test split on small sets by checking
  const calCount = entries.filter((e) => e.split === 'calibration').length;
  const testCount = entries.filter((e) => e.split === 'test').length;
  const warnings = [...check.warnings];
  if (calCount < 2 || testCount < 2) {
    warnings.push(`Small split detected: calibration=${calCount}, test=${testCount}.`);
  }

  return {
    schemaVersion: 2,
    generatedAt: new Date().toISOString(),
    targetCount,
    actualCount: entries.length,
    targetMet: entries.length >= targetCount,
    splitPolicy: 'deterministic sha256(originalSourceId) bucket: 30% calibration / 20% validation / 50% test (source- & hash-disjoint)',
    warnings,
    entries,
  };
}

function scanLocalDraft(rootDir: string, targetCount: number) {
  const resolvedRoot = path.resolve(process.cwd(), rootDir);
  if (!fs.existsSync(resolvedRoot)) {
    throw new Error(`Dataset directory not found: ${resolvedRoot}`);
  }
  const files: Array<{ path: string; sha256: string; bytes: number }> = [];
  const walk = (dir: string): void => {
    for (const d of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, d.name);
      if (d.isDirectory()) {
        walk(full);
        continue;
      }
      if (!IMAGE_EXTS.has(path.extname(d.name).toLowerCase())) continue;
      const stat = fs.statSync(full);
      files.push({
        path: path.relative(process.cwd(), full).replace(/\\/g, '/'),
        sha256: sha256File(full),
        bytes: stat.size,
      });
    }
  };
  walk(resolvedRoot);
  return {
    draftOnly: true,
    benchmarkEligible: false,
    targetCount,
    actualCount: files.length,
    targetMet: files.length >= targetCount,
    reason: 'Directory scanning lacks verified ground-truth labels, source URLs, and licenses. Supply a curated manifest via --assign-splits or --verify.',
    filesDiscovered: files.length,
  };
}

export interface ManifestConsistencyResult {
  ok: boolean;
  baseCount: number;
  splitCount: number;
  onlyInBase: string[];
  onlyInSplits: string[];
  mismatches: string[];
}

/**
 * Verifies that the raw source manifest (e.g. eval/manifest.json) and the canonical
 * split-assigned manifest (e.g. eval/manifest-splits.json) agree on entry IDs,
 * originalSourceId, SHA-256 checksums, labels, and deterministic split assignments.
 */
export function checkManifestConsistency(
  baseManifestPath: string,
  splitManifestPath: string
): ManifestConsistencyResult {
  const baseRaw = JSON.parse(fs.readFileSync(baseManifestPath, 'utf8'));
  const splitRaw = JSON.parse(fs.readFileSync(splitManifestPath, 'utf8'));
  const baseItems: Array<Record<string, unknown>> = Array.isArray(baseRaw)
    ? baseRaw
    : ((baseRaw.entries ?? baseRaw.images ?? []) as Array<Record<string, unknown>>);
  const splitItems: Array<Record<string, unknown>> = Array.isArray(splitRaw)
    ? splitRaw
    : ((splitRaw.entries ?? splitRaw.images ?? []) as Array<Record<string, unknown>>);

  const baseById = new Map<string, Record<string, unknown>>();
  const splitById = new Map<string, Record<string, unknown>>();
  const mismatches: string[] = [];

  for (const item of baseItems) {
    const id = String(item.id ?? item.path ?? '');
    if (baseById.has(id)) mismatches.push(`Duplicate id in base manifest: ${id}`);
    baseById.set(id, item);
  }
  for (const item of splitItems) {
    const id = String(item.id ?? item.path ?? '');
    if (splitById.has(id)) mismatches.push(`Duplicate id in split manifest: ${id}`);
    splitById.set(id, item);
  }

  const onlyInBase = [...baseById.keys()].filter((id) => !splitById.has(id));
  const onlyInSplits = [...splitById.keys()].filter((id) => !baseById.has(id));

  for (const [id, b] of baseById.entries()) {
    const s = splitById.get(id);
    if (!s) continue;
    const baseOrigId = normalizeOriginalSourceId(b);
    const splitOrigId = normalizeOriginalSourceId(s);
    if (baseOrigId !== splitOrigId) {
      mismatches.push(`${id}: originalSourceId mismatch (${baseOrigId} vs ${splitOrigId})`);
    }
    const baseHash = String(b.sha256 ?? '').trim().toLowerCase();
    const splitHash = String(s.sha256 ?? '').trim().toLowerCase();
    if (baseHash !== splitHash) {
      mismatches.push(`${id}: sha256 mismatch (${baseHash.slice(0, 12)} vs ${splitHash.slice(0, 12)})`);
    }
    const baseLabel = String(b.label ?? '').trim().toLowerCase();
    const splitLabel = String(s.label ?? '').trim().toLowerCase();
    if (baseLabel !== splitLabel) {
      mismatches.push(`${id}: label mismatch (${baseLabel} vs ${splitLabel})`);
    }
    const baseSplitRaw = typeof b.split === 'string' ? b.split.trim().toLowerCase() : '';
    const expectedSplit = VALID_SPLITS.has(baseSplitRaw as DatasetSplit)
      ? (baseSplitRaw as DatasetSplit)
      : assignSourceSplit(baseOrigId);
    const actualSplit = String(s.split ?? '').trim().toLowerCase();
    if (expectedSplit !== actualSplit) {
      mismatches.push(`${id}: split mismatch (expected ${expectedSplit}, got ${actualSplit})`);
    }
  }

  return {
    ok: onlyInBase.length === 0 && onlyInSplits.length === 0 && mismatches.length === 0,
    baseCount: baseItems.length,
    splitCount: splitItems.length,
    onlyInBase,
    onlyInSplits,
    mismatches,
  };
}

function main(): void {
  const args = process.argv.slice(2);
  const consistIdx = args.indexOf('--check-consistency');
  if (consistIdx !== -1 && args[consistIdx + 1] && args[consistIdx + 2]) {
    const res = checkManifestConsistency(args[consistIdx + 1], args[consistIdx + 2]);
    console.log(JSON.stringify(res, null, 2));
    process.exit(res.ok ? 0 : 1);
  }

  const targetIdx = args.indexOf('--target');
  const target = targetIdx !== -1 && args[targetIdx + 1] ? Number.parseInt(args[targetIdx + 1], 10) : 1000;
  const requireHttpSources = args.includes('--strict-external');
  const checkNearDuplicates = args.includes('--check-near-duplicates');
  const maxDistIdx = args.indexOf('--near-dup-max-distance');
  const nearDuplicateMaxDistance =
    maxDistIdx !== -1 && args[maxDistIdx + 1] ? Number.parseInt(args[maxDistIdx + 1], 10) : 6;

  const verifyIdx = args.indexOf('--verify');
  if (verifyIdx !== -1 && args[verifyIdx + 1]) {
    const res = verifyManifest(args[verifyIdx + 1], {
      targetCount: target,
      requireHttpSources,
      checkNearDuplicates,
      nearDuplicateMaxDistance,
    });
    console.log(JSON.stringify(res, null, 2));
    process.exit(res.ok ? 0 : 1);
  }

  const assignIdx = args.indexOf('--assign-splits');
  if (assignIdx !== -1 && args[assignIdx + 1]) {
    const outIdx = args.indexOf('--out');
    const out = outIdx !== -1 && args[outIdx + 1] ? args[outIdx + 1] : 'eval/manifest-splits.json';
    const manifest = buildSplitManifest(args[assignIdx + 1], target, {
      checkNearDuplicates,
      nearDuplicateMaxDistance,
    });
    fs.writeFileSync(path.resolve(process.cwd(), out), JSON.stringify(manifest, null, 2));
    console.log(`Wrote verified split manifest (${manifest.actualCount}/${manifest.targetCount}, targetMet=${manifest.targetMet}) to ${out}`);
    process.exit(0);
  }

  const dirIdx = args.indexOf('--dir');
  if (dirIdx !== -1 && args[dirIdx + 1]) {
    if (!args.includes('--allow-unverified-draft')) {
      console.error(
        'Refusing to build a benchmark manifest from a raw directory scan without verified labels, source URLs, and licenses. Use --verify <manifest.json>, --assign-splits <manifest.json>, or pass --allow-unverified-draft for inventory only.'
      );
      process.exit(1);
    }
    const draft = scanLocalDraft(args[dirIdx + 1], target);
    console.log(JSON.stringify(draft, null, 2));
    process.exit(0);
  }

  console.error('Usage: --verify <manifest.json> [--check-near-duplicates] | --check-consistency <base.json> <splits.json> | --assign-splits <manifest.json> --out <path> | --dir <dir> --allow-unverified-draft');
  process.exit(1);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main();
}
