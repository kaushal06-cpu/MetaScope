import crypto from 'node:crypto';
import type { Request, Response } from 'express';
import { config } from '../config';

export const OWNER_COOKIE_NAME = 'metascope_owner';
export const OWNER_TOKEN_HEADER = 'X-Owner-Token';
export const OWNER_TOKEN_HEADER_LOWER = 'x-owner-token';

/**
 * Generates a cryptographically strong random owner token (256-bit entropy).
 */
export function generateOwnerToken(): string {
  return crypto.randomBytes(32).toString('base64url');
}

/**
 * Stores only the SHA-256 hash of an owner token so raw secrets are never persisted
 * in upload session metadata, job stores, or Redis.
 */
export function hashOwnerToken(token: string): string {
  return crypto.createHash('sha256').update(token, 'utf8').digest('hex');
}

/**
 * Constant-time verification comparing a presented token against a stored SHA-256 hex digest.
 */
export function verifyOwnerToken(presentedToken: string | null | undefined, expectedHash: string | null | undefined): boolean {
  if (!presentedToken || !expectedHash) return false;
  if (typeof presentedToken !== 'string' || typeof expectedHash !== 'string') return false;
  const trimmed = presentedToken.trim();
  if (trimmed.length < 16 || trimmed.length > 256) return false;

  const actualHash = hashOwnerToken(trimmed);
  const actualBuf = Buffer.from(actualHash, 'hex');
  const expectedBuf = Buffer.from(expectedHash, 'hex');
  if (actualBuf.length === 0 || actualBuf.length !== expectedBuf.length) {
    return false;
  }
  return crypto.timingSafeEqual(actualBuf, expectedBuf);
}

/**
 * Minimal Cookie header parser (avoids adding cookie-parser dependency).
 */
export function parseCookies(cookieHeader: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!cookieHeader) return out;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    const rawVal = part.slice(idx + 1).trim();
    if (!key) continue;
    try {
      out[key] = decodeURIComponent(rawVal);
    } catch {
      out[key] = rawVal;
    }
  }
  return out;
}

/**
 * Extracts all candidate owner tokens from the request (X-Owner-Token header and/or owner cookie).
 * Supports both same-origin cookies and cross-origin X-Owner-Token clients.
 */
export function extractCandidateOwnerTokens(req: Request): string[] {
  const candidates: string[] = [];
  const headerVal = req.header(OWNER_TOKEN_HEADER_LOWER);
  if (headerVal && headerVal.trim()) {
    candidates.push(headerVal.trim());
  }
  const cookies = parseCookies(req.header('cookie'));
  const cookieVal = cookies[OWNER_COOKIE_NAME];
  if (cookieVal && cookieVal.trim()) {
    candidates.push(cookieVal.trim());
  }
  return candidates;
}

export function requestOwnsHash(req: Request, expectedHash: string | null | undefined): boolean {
  if (!expectedHash) return false;
  const candidates = extractCandidateOwnerTokens(req);
  for (const candidate of candidates) {
    if (verifyOwnerToken(candidate, expectedHash)) {
      return true;
    }
  }
  return false;
}

/**
 * Attaches the owner token via both an HttpOnly SameSite=Lax cookie (same-origin browsers)
 * and the X-Owner-Token response header (cross-origin SPAs and API clients).
 */
export function attachOwnerToken(req: Request, res: Response, token: string): void {
  const isHttps = req.secure || req.header('x-forwarded-proto')?.split(',')[0]?.trim().toLowerCase() === 'https';
  const cookieParts = [
    `${OWNER_COOKIE_NAME}=${encodeURIComponent(token)}`,
    'Path=/api',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${Math.max(3600, Math.ceil(config.uploadSessionTtlMs / 1000))}`,
  ];
  if (config.isProduction && isHttps) {
    cookieParts.push('Secure');
  }
  res.append('Set-Cookie', cookieParts.join('; '));
  res.setHeader(OWNER_TOKEN_HEADER, token);
}
