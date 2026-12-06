import { createHmac } from 'node:crypto';
import { safeEqual, type Role } from '../http/internalAuth';

// Minimal HS256 JWT with Node's crypto (no extra library to justify).
// `ver` is the user's token version: changing the phone bumps it, so every older token stops working.
export interface TokenClaims {
  sub: string;
  role: Role;
  ver: number;
  exp: number; // unix seconds
}

const HEADER = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');

function signature(data: string, secret: string): string {
  return createHmac('sha256', secret).update(data).digest('base64url');
}

export function signToken(claims: Omit<TokenClaims, 'exp'>, ttlSec: number, nowMs: number, secret: string): string {
  const body = Buffer.from(JSON.stringify({ ...claims, exp: Math.floor(nowMs / 1000) + ttlSec })).toString('base64url');
  const data = `${HEADER}.${body}`;
  return `${data}.${signature(data, secret)}`;
}

/** Returns the claims, or null if the token is malformed, tampered with or expired. */
export function verifyToken(token: string, nowMs: number, secret: string): TokenClaims | null {
  const parts = token.split('.');
  if (parts.length !== 3 || parts[0] !== HEADER) return null;
  const [header, body, sig] = parts;
  if (!safeEqual(sig, signature(`${header}.${body}`, secret))) return null;
  try {
    const claims = JSON.parse(Buffer.from(body, 'base64url').toString()) as TokenClaims;
    return claims.exp * 1000 > nowMs ? claims : null;
  } catch {
    return null;
  }
}
