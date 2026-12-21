import crypto from 'node:crypto';
import fs from 'node:fs';
import fsPromises from 'node:fs/promises';
import path from 'node:path';
import { Context, Reader } from '@contentauth/c2pa-node';
import { config } from '../config';

export type CryptoProvenanceStatus = 'verified' | 'present_invalid_or_untrusted' | 'absent';

export interface C2paTrustListMeta {
  source: string;
  commitSha: string;
  trustListDate: string;
  fetchedAt: string;
  files?: Record<string, { url: string; sha256: string }>;
}

export interface C2paVerificationResult {
  present: boolean;
  cryptoStatus: CryptoProvenanceStatus;
  validationState: 'Trusted' | 'Valid' | 'Invalid' | null;
  signatureValid: boolean;
  trustedIssuer: boolean;
  hashesMatch: boolean;
  claimGenerator: string | null;
  issuer: string | null;
  signingTime: string | null;
  signingAlgorithm: string | null;
  manifestCount: number;
  activeManifestLabel: string | null;
  actionsDetected: string[];
  digitalSourceTypes: string[];
  softwareAgents: string[];
  isAiDeclared: boolean;
  isAiEditDeclared?: boolean;
  isCameraDeclared: boolean;
  failureCodes: string[];
  successCodes: string[];
  trustListDate: string | null;
  onlineChecksEnabled: boolean;
  note: string;
  rawError?: string;
}

const C2PA_ASSETS_DIR = path.join(config.appRoot, 'server', 'assets', 'c2pa');
const DEFAULT_TRUST_PEM = path.join(C2PA_ASSETS_DIR, 'C2PA-TRUST-LIST.pem');
const DEFAULT_TSA_PEM = path.join(C2PA_ASSETS_DIR, 'C2PA-TSA-TRUST-LIST.pem');
const DEFAULT_META_PATH = path.join(C2PA_ASSETS_DIR, 'trust-list-meta.json');

const KNOWN_AI_CLAIM_PATTERN =
  /openai|dall|firefly|midjourney|imagen|gemini|runway|stability|flux|sora|ideogram|microsoft.*designer|leonardo|bing|fal\.ai|ai\.fal\.info|kling|luma|hailuo|minimax|suno|udio|elevenlabs|black\s*forest\s*labs|recraft|krea|heygen|synthesia|google\s+deepmind|synthid/i;

const KNOWN_CAMERA_CLAIM_PATTERN = /leica|sony|nikon|canon|hasselblad|pixel|apple|qualcomm|samsung/i;

const AI_DIGITAL_SOURCE_PATTERN =
  /trainedAlgorithmicMedia|compositeWithTrainedAlgorithmicMedia|algorithmicMedia|compositeSynthetic/i;

const AI_COMPOSITE_OR_EDIT_PATTERN =
  /compositeWithTrainedAlgorithmicMedia|compositeSynthetic/i;

let cachedMeta: C2paTrustListMeta | null = null;
let cachedTrustPem: string | null | undefined;
let cachedTsaPem: string | null | undefined;
let cachedLibraryVersion: string | null = null;

function readC2paLibraryVersion(): string {
  if (cachedLibraryVersion) return cachedLibraryVersion;
  try {
    const pkgPath = path.join(config.appRoot, 'node_modules', '@contentauth', 'c2pa-node', 'package.json');
    const parsed = JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as { version?: string };
    cachedLibraryVersion = parsed.version ?? 'unknown';
  } catch {
    cachedLibraryVersion = 'unknown';
  }
  return cachedLibraryVersion;
}

export function loadTrustListMeta(): C2paTrustListMeta | null {
  if (cachedMeta) return cachedMeta;
  try {
    if (fs.existsSync(DEFAULT_META_PATH)) {
      cachedMeta = JSON.parse(fs.readFileSync(DEFAULT_META_PATH, 'utf8')) as C2paTrustListMeta;
    }
  } catch {
    cachedMeta = null;
  }
  return cachedMeta;
}

function loadPemFile(explicitPath: string, fallbackPath: string): string | null {
  const candidates = [explicitPath.trim(), fallbackPath].filter(Boolean);
  for (const candidate of candidates) {
    try {
      if (fs.existsSync(candidate)) {
        const text = fs.readFileSync(candidate, 'utf8').trim();
        if (text.includes('BEGIN CERTIFICATE')) return text;
      }
    } catch {
      // try next candidate
    }
  }
  return null;
}

function getTrustAnchors(overridePath?: string): string | null {
  if (overridePath !== undefined) {
    return loadPemFile(overridePath, '');
  }
  if (cachedTrustPem !== undefined) return cachedTrustPem;
  cachedTrustPem = loadPemFile(config.c2paTrustAnchorsPath, DEFAULT_TRUST_PEM);
  return cachedTrustPem;
}

function getTsaTrustAnchors(overridePath?: string): string | null {
  if (overridePath !== undefined) {
    return loadPemFile(overridePath, '');
  }
  if (cachedTsaPem !== undefined) return cachedTsaPem;
  cachedTsaPem = loadPemFile(config.c2paTsaTrustAnchorsPath, DEFAULT_TSA_PEM);
  return cachedTsaPem;
}

export const DEFAULT_TRUST_LIST_MAX_AGE_DAYS = 90;

export interface TrustListFreshness {
  trustListDate: string | null;
  ageDays: number | null;
  maxAgeDays: number;
  stale: boolean;
  warning: string | null;
}

export function getTrustListFreshness(options?: {
  trustListDate?: string | null;
  maxAgeDays?: number;
  nowMs?: number;
}): TrustListFreshness {
  const maxAgeDays = options?.maxAgeDays ?? DEFAULT_TRUST_LIST_MAX_AGE_DAYS;
  const rawDate = options?.trustListDate !== undefined ? options.trustListDate : (loadTrustListMeta()?.trustListDate ?? null);
  if (!rawDate) {
    return {
      trustListDate: null,
      ageDays: null,
      maxAgeDays,
      stale: true,
      warning: 'C2PA trust-list date is missing; freshness cannot be confirmed.',
    };
  }
  const parsedMs = Date.parse(rawDate);
  if (!Number.isFinite(parsedMs)) {
    return {
      trustListDate: rawDate,
      ageDays: null,
      maxAgeDays,
      stale: true,
      warning: `C2PA trust-list date "${rawDate}" is invalid; freshness cannot be confirmed.`,
    };
  }
  const nowMs = options?.nowMs ?? Date.now();
  const ageDays = Math.floor((nowMs - parsedMs) / (1000 * 60 * 60 * 24));
  if (ageDays < -1) {
    return {
      trustListDate: rawDate,
      ageDays,
      maxAgeDays,
      stale: true,
      warning: `C2PA trust-list date (${rawDate}) is in the future; verify clock and trust-list metadata.`,
    };
  }
  const stale = ageDays > maxAgeDays;
  return {
    trustListDate: rawDate,
    ageDays: Math.max(0, ageDays),
    maxAgeDays,
    stale,
    warning: stale
      ? `C2PA trust list is ${ageDays} day(s) old (exceeds ${maxAgeDays}-day freshness policy); refresh from c2pa-org/conformance-public.`
      : null,
  };
}

export function verifyTrustListChecksums(): {
  ok: boolean;
  checked: Array<{ file: string; ok: boolean; expectedSha256: string; actualSha256: string | null }>;
} {
  const meta = loadTrustListMeta();
  const files = meta?.files ?? {};
  const checked: Array<{ file: string; ok: boolean; expectedSha256: string; actualSha256: string | null }> = [];
  for (const [fileName, entry] of Object.entries(files)) {
    const safeName = path.basename(fileName);
    const fullPath = path.join(C2PA_ASSETS_DIR, safeName);
    if (!fs.existsSync(fullPath)) {
      checked.push({ file: safeName, ok: false, expectedSha256: entry.sha256, actualSha256: null });
      continue;
    }
    const actualSha256 = crypto.createHash('sha256').update(fs.readFileSync(fullPath)).digest('hex');
    checked.push({
      file: safeName,
      ok: actualSha256 === entry.sha256.toLowerCase(),
      expectedSha256: entry.sha256,
      actualSha256,
    });
  }
  return {
    ok: checked.length > 0 && checked.every((c) => c.ok),
    checked,
  };
}

export function getC2paHealthInfo(): {
  library: string;
  libraryVersion: string;
  trustListAvailable: boolean;
  tsaTrustListAvailable: boolean;
  trustListDate: string | null;
  trustListCommitSha: string | null;
  trustListAgeDays: number | null;
  trustListStale: boolean;
  trustListWarning: string | null;
  onlineVerifyDefault: boolean;
} {
  const meta = loadTrustListMeta();
  const trustPem = getTrustAnchors();
  const tsaPem = getTsaTrustAnchors();
  const freshness = getTrustListFreshness({ trustListDate: meta?.trustListDate ?? null });
  return {
    library: '@contentauth/c2pa-node',
    libraryVersion: readC2paLibraryVersion(),
    trustListAvailable: Boolean(trustPem),
    tsaTrustListAvailable: Boolean(tsaPem),
    trustListDate: meta?.trustListDate ?? null,
    trustListCommitSha: meta?.commitSha ?? null,
    trustListAgeDays: freshness.ageDays,
    trustListStale: freshness.stale,
    trustListWarning: freshness.warning,
    onlineVerifyDefault: config.c2paOnlineVerify,
  };
}

interface ManifestAssertionLike {
  label?: string;
  data?: {
    actions?: Array<{
      action?: string;
      digitalSourceType?: string;
      softwareAgent?: string | { name?: string; version?: string };
    }>;
  };
}

interface ManifestLike {
  claim_generator?: string;
  claim_generator_info?: Array<{ name?: string; version?: string }>;
  signature_info?: {
    issuer?: string;
    time?: string;
    alg?: string;
  };
  assertions?: ManifestAssertionLike[];
}

interface ValidationEntryLike {
  code?: string;
  explanation?: string;
}

interface ManifestStoreLike {
  active_manifest?: string;
  manifests?: Record<string, ManifestLike>;
  validation_state?: 'Trusted' | 'Valid' | 'Invalid' | null;
  validation_status?: ValidationEntryLike[];
  validation_results?: {
    activeManifest?: {
      success?: ValidationEntryLike[];
      informational?: ValidationEntryLike[];
      failure?: ValidationEntryLike[];
    };
  };
}

function emptyAbsentResult(trustListDate: string | null, onlineChecksEnabled = false): C2paVerificationResult {
  return {
    present: false,
    cryptoStatus: 'absent',
    validationState: null,
    signatureValid: false,
    trustedIssuer: false,
    hashesMatch: false,
    claimGenerator: null,
    issuer: null,
    signingTime: null,
    signingAlgorithm: null,
    manifestCount: 0,
    activeManifestLabel: null,
    actionsDetected: [],
    digitalSourceTypes: [],
    softwareAgents: [],
    isAiDeclared: false,
    isCameraDeclared: false,
    failureCodes: [],
    successCodes: [],
    trustListDate,
    onlineChecksEnabled,
    note: 'No C2PA / Content Credentials manifest found in this file.',
  };
}

function extractManifestFields(active: ManifestLike | undefined): {
  claimGenerator: string | null;
  issuer: string | null;
  signingTime: string | null;
  signingAlgorithm: string | null;
  actionsDetected: string[];
  digitalSourceTypes: string[];
  softwareAgents: string[];
} {
  const actionsDetected: string[] = [];
  const digitalSourceTypes: string[] = [];
  const softwareAgents: string[] = [];

  if (!active) {
    return {
      claimGenerator: null,
      issuer: null,
      signingTime: null,
      signingAlgorithm: null,
      actionsDetected,
      digitalSourceTypes,
      softwareAgents,
    };
  }

  let claimGenerator: string | null = null;
  if (typeof active.claim_generator === 'string' && active.claim_generator.trim()) {
    claimGenerator = active.claim_generator.trim();
  } else if (Array.isArray(active.claim_generator_info) && active.claim_generator_info.length > 0) {
    const first = active.claim_generator_info[0];
    claimGenerator = [first?.name, first?.version].filter(Boolean).join(' ').trim() || null;
  }

  for (const assertion of active.assertions ?? []) {
    if (!assertion.label || !/^c2pa\.actions/i.test(assertion.label)) continue;
    for (const action of assertion.data?.actions ?? []) {
      if (action.action && !actionsDetected.includes(action.action)) {
        actionsDetected.push(action.action);
      }
      if (action.digitalSourceType && !digitalSourceTypes.includes(action.digitalSourceType)) {
        digitalSourceTypes.push(action.digitalSourceType);
      }
      if (action.softwareAgent) {
        const agentStr =
          typeof action.softwareAgent === 'string'
            ? action.softwareAgent
            : [action.softwareAgent.name, action.softwareAgent.version].filter(Boolean).join(' ');
        if (agentStr.trim() && !softwareAgents.includes(agentStr.trim())) {
          softwareAgents.push(agentStr.trim());
        }
      }
    }
  }

  return {
    claimGenerator,
    issuer: active.signature_info?.issuer ?? null,
    signingTime: active.signature_info?.time ?? null,
    signingAlgorithm: active.signature_info?.alg ?? null,
    actionsDetected,
    digitalSourceTypes,
    softwareAgents,
  };
}

function buildVerificationResultFromStore(
  store: ManifestStoreLike,
  trustListDate: string | null,
  trustListLoaded: boolean,
  onlineChecksEnabled: boolean
): C2paVerificationResult {
  const activeLabel = store.active_manifest ?? null;
  const manifests = store.manifests ?? {};
  const manifestCount = Object.keys(manifests).length;
  const activeManifest = activeLabel ? manifests[activeLabel] : undefined;
  const fields = extractManifestFields(activeManifest);

  const activeResults = store.validation_results?.activeManifest;
  const successEntries = activeResults?.success ?? [];
  const failureEntries = [
    ...(activeResults?.failure ?? []),
    ...(store.validation_status ?? []),
  ];
  const successCodes = Array.from(new Set(successEntries.map((e) => e.code).filter((c): c is string => Boolean(c))));
  const failureCodes = Array.from(new Set(failureEntries.map((e) => e.code).filter((c): c is string => Boolean(c))));

  const state = store.validation_state ?? null;

  const hasHashFailure = failureCodes.some((c) => /mismatch|hash|dataHash|bmffHash|integrity/i.test(c));
  const hasSigFailure = failureCodes.some((c) => /signature|claimSignature|cose/i.test(c));
  const hasTrustFailure = failureCodes.some((c) => /untrusted|trust/i.test(c));

  const hashValidated =
    !hasHashFailure &&
    (successCodes.some((c) => /dataHash\.match|bmffHash\.match|hardBinding|match/i.test(c)) ||
      state === 'Valid' ||
      state === 'Trusted');
  const signatureValid =
    !hasSigFailure &&
    (successCodes.some((c) => /claimSignature\.validated/i.test(c)) || state === 'Valid' || state === 'Trusted');
  const trustedIssuer =
    trustListLoaded &&
    !hasTrustFailure &&
    (state === 'Trusted' || successCodes.some((c) => /signingCredential\.trusted/i.test(c)));

  const isAiEditDeclared =
    fields.digitalSourceTypes.some((d) => AI_COMPOSITE_OR_EDIT_PATTERN.test(d)) ||
    (fields.actionsDetected.some((a) => /edited|filtered|inpaint|retouch|generative/i.test(a)) &&
      fields.digitalSourceTypes.some((d) => AI_DIGITAL_SOURCE_PATTERN.test(d)));

  const isAiDeclared =
    fields.digitalSourceTypes.some((d) => AI_DIGITAL_SOURCE_PATTERN.test(d)) ||
    Boolean(fields.claimGenerator && KNOWN_AI_CLAIM_PATTERN.test(fields.claimGenerator)) ||
    fields.softwareAgents.some((a) => KNOWN_AI_CLAIM_PATTERN.test(a));

  const isCameraDeclared =
    !isAiDeclared &&
    Boolean(
      (fields.claimGenerator && KNOWN_CAMERA_CLAIM_PATTERN.test(fields.claimGenerator)) ||
        fields.softwareAgents.some((a) => KNOWN_CAMERA_CLAIM_PATTERN.test(a))
    );

  // Strict rule: NEVER mark 'verified' without real cryptographic + hash + trust-list validation
  const isVerified =
    state === 'Trusted' &&
    signatureValid &&
    hashValidated &&
    trustedIssuer &&
    failureCodes.length === 0;

  const cryptoStatus: CryptoProvenanceStatus = isVerified ? 'verified' : 'present_invalid_or_untrusted';

  let note: string;
  if (isVerified) {
    note = `C2PA signature, asset hash binding, and signer certificate chain validated against the official C2PA trust list${trustListDate ? ` (${trustListDate.slice(0, 10)})` : ''}.`;
  } else if (hasHashFailure) {
    note = `C2PA manifest is present but INVALID: asset hash binding failed (${failureCodes.join(', ')}). The file bytes were modified after signing.`;
  } else if (hasSigFailure) {
    note = `C2PA manifest is present but INVALID: signature verification failed (${failureCodes.join(', ')}).`;
  } else if (state === 'Valid' && !trustedIssuer) {
    note = `C2PA signature and asset hash are structurally valid, but the signer certificate is NOT on the trusted C2PA list (${failureCodes.join(', ') || 'signingCredential.untrusted'}). Treated as present but invalid/untrusted.`;
  } else if (!trustListLoaded) {
    note = 'C2PA manifest is present, but no C2PA trust list PEM is loaded on this server, so signer trust could not be verified.';
  } else {
    note = `C2PA manifest is present but invalid/untrusted (state=${state ?? 'unknown'}${failureCodes.length ? `, codes=${failureCodes.join(', ')}` : ''}).`;
  }

  return {
    present: true,
    cryptoStatus,
    validationState: state,
    signatureValid,
    trustedIssuer,
    hashesMatch: hashValidated,
    claimGenerator: fields.claimGenerator,
    issuer: fields.issuer,
    signingTime: fields.signingTime,
    signingAlgorithm: fields.signingAlgorithm,
    manifestCount: manifestCount || 1,
    activeManifestLabel: activeLabel,
    actionsDetected: fields.actionsDetected,
    digitalSourceTypes: fields.digitalSourceTypes,
    softwareAgents: fields.softwareAgents,
    isAiDeclared,
    isAiEditDeclared,
    isCameraDeclared,
    failureCodes,
    successCodes,
    trustListDate,
    onlineChecksEnabled,
    note: onlineChecksEnabled
      ? `${note} (Online OCSP revocation & remote manifest checks enabled.)`
      : note,
  };
}

export async function verifyC2paFromBuffer(
  buffer: Buffer,
  mimeType: string,
  options?: { trustAnchorsPath?: string; tsaTrustAnchorsPath?: string; onlineVerify?: boolean }
): Promise<C2paVerificationResult> {
  const meta = loadTrustListMeta();
  const trustListDate = meta?.trustListDate ?? null;
  const trustPem = getTrustAnchors(options?.trustAnchorsPath);
  const tsaPem = getTsaTrustAnchors(options?.tsaTrustAnchorsPath);
  const onlineVerify = Boolean(options?.onlineVerify ?? config.c2paOnlineVerify);

  const contextSettings: Record<string, unknown> = {
    verify: {
      verifyAfterReading: true,
      verifyTrust: true,
      verifyTimestampTrust: Boolean(tsaPem),
      ocspFetch: onlineVerify,
      remoteManifestFetch: onlineVerify,
    },
    trust: {
      verifyTrustList: Boolean(trustPem),
      ...(trustPem ? { trustAnchors: trustPem } : {}),
      ...(tsaPem ? { tsaTrustAnchors: tsaPem } : {}),
    },
  };

  const context = new Context(contextSettings);

  try {
    const reader = await Reader.fromAsset({ buffer, mimeType }, context);
    if (!reader) {
      return emptyAbsentResult(trustListDate, onlineVerify);
    }
    const store = reader.json() as unknown as ManifestStoreLike;
    if (!store || typeof store !== 'object') {
      return {
        ...emptyAbsentResult(trustListDate, onlineVerify),
        present: true,
        cryptoStatus: 'present_invalid_or_untrusted',
        failureCodes: ['manifest.empty'],
        note: 'C2PA reader returned an empty manifest store; treated as present but invalid/untrusted.',
      };
    }
    return buildVerificationResultFromStore(store, trustListDate, Boolean(trustPem), onlineVerify);
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    // Reader throws for assets with no manifest OR unsupported MIME formats OR corrupted JUMBF
    if (/no jumbf|no claim|manifest.*not found|not supported|unsupported/i.test(message)) {
      return emptyAbsentResult(trustListDate, onlineVerify);
    }
    return {
      ...emptyAbsentResult(trustListDate, onlineVerify),
      present: true,
      cryptoStatus: 'present_invalid_or_untrusted',
      failureCodes: ['c2pa.parse_or_verify_error'],
      note: `C2PA manifest could not be cleanly verified (${message.slice(0, 180)}). Treated as present but invalid/untrusted.`,
      rawError: message.slice(0, 400),
    };
  }
}

export async function verifyC2paFromPath(
  filePath: string,
  mimeType: string,
  options?: { trustAnchorsPath?: string; tsaTrustAnchorsPath?: string; onlineVerify?: boolean }
): Promise<C2paVerificationResult> {
  const stat = await fsPromises.stat(filePath);
  // Avoid buffering multi-GB video files entirely into RAM for C2PA inspection;
  // for files <= 128 MB read buffer directly; otherwise pass file path asset.
  if (stat.size <= 128 * 1024 * 1024) {
    const buf = await fsPromises.readFile(filePath);
    return verifyC2paFromBuffer(buf, mimeType, options);
  }

  const meta = loadTrustListMeta();
  const trustListDate = meta?.trustListDate ?? null;
  const trustPem = getTrustAnchors(options?.trustAnchorsPath);
  const tsaPem = getTsaTrustAnchors(options?.tsaTrustAnchorsPath);
  const onlineVerify = Boolean(options?.onlineVerify ?? config.c2paOnlineVerify);

  const context = new Context({
    verify: {
      verifyAfterReading: true,
      verifyTrust: true,
      verifyTimestampTrust: Boolean(tsaPem),
      ocspFetch: onlineVerify,
      remoteManifestFetch: onlineVerify,
    },
    trust: {
      verifyTrustList: Boolean(trustPem),
      ...(trustPem ? { trustAnchors: trustPem } : {}),
      ...(tsaPem ? { tsaTrustAnchors: tsaPem } : {}),
    },
  });

  try {
    const reader = await Reader.fromAsset({ path: filePath, mimeType }, context);
    if (!reader) return emptyAbsentResult(trustListDate, onlineVerify);
    const store = reader.json() as unknown as ManifestStoreLike;
    return buildVerificationResultFromStore(store, trustListDate, Boolean(trustPem), onlineVerify);
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    if (/no jumbf|no claim|manifest.*not found|not supported|unsupported/i.test(message)) {
      return emptyAbsentResult(trustListDate, onlineVerify);
    }
    return {
      ...emptyAbsentResult(trustListDate, onlineVerify),
      present: true,
      cryptoStatus: 'present_invalid_or_untrusted',
      failureCodes: ['c2pa.parse_or_verify_error'],
      note: `C2PA manifest could not be cleanly verified (${message.slice(0, 180)}). Treated as present but invalid/untrusted.`,
      rawError: message.slice(0, 400),
    };
  }
}
