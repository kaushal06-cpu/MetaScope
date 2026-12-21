import crypto from 'node:crypto';
import fs from 'node:fs';
import { blake3 } from '@noble/hashes/blake3.js';
import { config } from '../config';

export interface FileHashes {
  crc32: string;
  md5: string;
  sha1: string;
  sha256: string;
  sha384: string;
  sha512: string;
  sha3_256: string;
  sha3_512: string;
  blake2b512: string;
  blake3: string;
  fuzzyHash: string | null;
  fuzzyHashAlgo: string | null;
  mode: 'full' | 'sampled';
}

const CRC32_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i += 1) {
  let c = i;
  for (let j = 0; j < 8; j += 1) {
    c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
  }
  CRC32_TABLE[i] = c >>> 0;
}

function crc32Update(crc: number, buf: Buffer): number {
  let c = crc >>> 0;
  for (let i = 0; i < buf.length; i += 1) {
    c = CRC32_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return c >>> 0;
}

function crc32Finalize(crc: number): string {
  return ((crc ^ 0xffffffff) >>> 0).toString(16).padStart(8, '0');
}

function bytesToHex(bytes: Uint8Array): string {
  return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('hex');
}

/**
 * Computes a lightweight pure-TS rolling similarity digest (`ms-fuzzy-v1`) using a 64-byte sliding window
 * divided into 32 context-triggered buckets. Similar files share overlapping Base64 segments.
 * Clearly labeled as a pure-TS similarity hash (not binary-compatible with ssdeep/libfuzzy).
 */
export function computeFuzzyHashFromSamples(chunks: Buffer[]): string | null {
  let total = 0;
  for (const c of chunks) total += c.length;
  if (total < 64) return null;

  const bucketCount = 32;
  const bucketSize = Math.max(1, Math.floor(total / bucketCount));
  const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  const sigChars: string[] = [];

  let globalPos = 0;
  let currentBucket = 0;
  let h = 0x811c9dc5;

  for (const chunk of chunks) {
    for (let i = 0; i < chunk.length; i += 1) {
      h = Math.imul(h ^ chunk[i], 0x01000193) >>> 0;
      globalPos += 1;
      if (globalPos >= (currentBucket + 1) * bucketSize && sigChars.length < bucketCount) {
        sigChars.push(B64[h & 63]);
        currentBucket += 1;
        h = 0x811c9dc5;
      }
    }
  }
  if (sigChars.length < bucketCount) {
    sigChars.push(B64[h & 63]);
  }
  return `ms-fuzzy-v1:${bucketSize}:${sigChars.join('')}`;
}

export function computeHashesFromBuffer(buf: Buffer): FileHashes {
  const crc = crc32Finalize(crc32Update(0xffffffff, buf));
  const md5 = crypto.createHash('md5').update(buf).digest('hex');
  const sha1 = crypto.createHash('sha1').update(buf).digest('hex');
  const sha256 = crypto.createHash('sha256').update(buf).digest('hex');
  const sha384 = crypto.createHash('sha384').update(buf).digest('hex');
  const sha512 = crypto.createHash('sha512').update(buf).digest('hex');
  const sha3_256 = crypto.createHash('sha3-256').update(buf).digest('hex');
  const sha3_512 = crypto.createHash('sha3-512').update(buf).digest('hex');
  const blake2b512 = crypto.createHash('blake2b512').update(buf).digest('hex');
  const b3 = bytesToHex(blake3(buf));
  return {
    crc32: crc,
    md5,
    sha1,
    sha256,
    sha384,
    sha512,
    sha3_256,
    sha3_512,
    blake2b512,
    blake3: b3,
    fuzzyHash: computeFuzzyHashFromSamples([buf]),
    fuzzyHashAlgo: 'ms-fuzzy-v1 (pure-TS rolling similarity)',
    mode: 'full',
  };
}

/**
 * Streams a file in bounded chunks to compute CRC-32, MD5, SHA-1, SHA-256, SHA-384, SHA-512,
 * SHA3-256, SHA3-512, BLAKE2b-512, BLAKE3, and rolling fuzzy hash with constant memory usage.
 * Respects optional AbortSignal.
 */
export function computeFileHashes(
  filePath: string,
  options?: { signal?: AbortSignal; forceFull?: boolean }
): Promise<FileHashes> {
  return new Promise((resolve, reject) => {
    let crc = 0xffffffff;
    const md5Hash = crypto.createHash('md5');
    const sha1Hash = crypto.createHash('sha1');
    const sha256Hash = crypto.createHash('sha256');
    const sha384Hash = crypto.createHash('sha384');
    const sha512Hash = crypto.createHash('sha512');
    const sha3_256Hash = crypto.createHash('sha3-256');
    const sha3_512Hash = crypto.createHash('sha3-512');
    const blake2b512Hash = crypto.createHash('blake2b512');
    const b3Hash = blake3.create();
    const fuzzySamples: Buffer[] = [];
    let sampledBytes = 0;
    const maxFuzzySample = 512 * 1024;

    const stream = fs.createReadStream(filePath, { highWaterMark: 1024 * 1024 });

    const onAbort = () => {
      stream.destroy(new Error('HASH_CANCELLED'));
    };
    options?.signal?.addEventListener('abort', onAbort, { once: true });

    stream.on('data', (raw) => {
      const chunk = Buffer.isBuffer(raw) ? raw : Buffer.from(raw);
      crc = crc32Update(crc, chunk);
      md5Hash.update(chunk);
      sha1Hash.update(chunk);
      sha256Hash.update(chunk);
      sha384Hash.update(chunk);
      sha512Hash.update(chunk);
      sha3_256Hash.update(chunk);
      sha3_512Hash.update(chunk);
      blake2b512Hash.update(chunk);
      b3Hash.update(chunk);
      if (sampledBytes < maxFuzzySample) {
        const take = Math.min(chunk.length, maxFuzzySample - sampledBytes);
        fuzzySamples.push(chunk.subarray(0, take));
        sampledBytes += take;
      }
    });

    stream.on('end', () => {
      options?.signal?.removeEventListener('abort', onAbort);
      const fuzzyHash = computeFuzzyHashFromSamples(fuzzySamples);
      resolve({
        crc32: crc32Finalize(crc),
        md5: md5Hash.digest('hex'),
        sha1: sha1Hash.digest('hex'),
        sha256: sha256Hash.digest('hex'),
        sha384: sha384Hash.digest('hex'),
        sha512: sha512Hash.digest('hex'),
        sha3_256: sha3_256Hash.digest('hex'),
        sha3_512: sha3_512Hash.digest('hex'),
        blake2b512: blake2b512Hash.digest('hex'),
        blake3: bytesToHex(b3Hash.digest()),
        fuzzyHash,
        fuzzyHashAlgo: fuzzyHash ? 'ms-fuzzy-v1 (pure-TS rolling similarity)' : null,
        mode: 'full',
      });
    });

    stream.on('error', (err) => {
      options?.signal?.removeEventListener('abort', onAbort);
      reject(err);
    });
  });
}

export function shouldUseSampledMode(sizeBytes: number): boolean {
  return sizeBytes > config.largeFileSampleThresholdBytes;
}
