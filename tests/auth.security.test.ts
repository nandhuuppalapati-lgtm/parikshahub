import { describe, expect, it } from 'vitest';
import { assertWindowOpen } from '../src/services/application/domain/registrationWindow';
import { signToken, verifyToken } from '../src/shared/auth/jwt';
import { hashPassword, verifyPassword } from '../src/shared/auth/password';
import { AppError } from '../src/shared/http/errors';
import { safeEqual } from '../src/shared/http/internalAuth';

describe('JWT and password security', () => {
  const secret = 'test-jwt-secret';
  const baseMs = Date.UTC(2026, 11, 6, 10, 0, 0);

  it('signs and verifies valid tokens and preserves token version', () => {
    const token = signToken({ sub: 'user-1', role: 'candidate', ver: 2 }, 3600, baseMs, secret);
    const claims = verifyToken(token, baseMs + 10_000, secret);
    expect(claims).toEqual({ sub: 'user-1', role: 'candidate', ver: 2, exp: Math.floor(baseMs / 1000) + 3600 });
  });

  it('rejects expired, tampered, wrong-secret, or malformed tokens', () => {
    const token = signToken({ sub: 'user-1', role: 'admin', ver: 0 }, 60, baseMs, secret);
    expect(verifyToken(token, baseMs + 60_000, secret)).toBeNull();
    expect(verifyToken(token, baseMs + 1000, 'wrong-secret')).toBeNull();

    const [h, b, sig] = token.split('.');
    const tamperedBody = Buffer.from(JSON.stringify({ sub: 'user-2', role: 'admin', ver: 0, exp: Math.floor(baseMs / 1000) + 60 })).toString('base64url');
    expect(verifyToken(`${h}.${tamperedBody}.${sig}`, baseMs + 1000, secret)).toBeNull();

    const noneHeader = Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url');
    expect(verifyToken(`${noneHeader}.${b}.${sig}`, baseMs + 1000, secret)).toBeNull();
    expect(verifyToken('not.a.valid.jwt', baseMs, secret)).toBeNull();
  });

  it('hashes passwords with unique salts and verifies correctly', async () => {
    const h1 = await hashPassword('Demo@12345');
    const h2 = await hashPassword('Demo@12345');
    expect(h1).not.toBe(h2);
    expect(await verifyPassword('Demo@12345', h1)).toBe(true);
    expect(await verifyPassword('Wrong@123', h1)).toBe(false);
    expect(await verifyPassword('Demo@12345', 'invalid-format')).toBe(false);
  });

  it('compares secrets with safeEqual', () => {
    expect(safeEqual('token-abc', 'token-abc')).toBe(true);
    expect(safeEqual('token-abc', 'token-abd')).toBe(false);
    expect(safeEqual('token-abc', 'token-ab')).toBe(false);
  });
});

describe('registrationWindow', () => {
  const window = {
    opensAt: new Date('2026-12-01T00:00:00Z'),
    closesAt: new Date('2026-12-10T23:59:59Z'),
  };

  it('allows requests within the inclusive window', () => {
    expect(() => assertWindowOpen(window, { now: () => new Date('2026-12-01T00:00:00Z') })).not.toThrow();
    expect(() => assertWindowOpen(window, { now: () => new Date('2026-12-10T23:59:59Z') })).not.toThrow();
  });

  it('rejects requests before opening or after closing', () => {
    for (const ts of ['2026-11-30T23:59:59Z', '2026-12-11T00:00:00Z']) {
      try {
        assertWindowOpen(window, { now: () => new Date(ts) });
        expect.unreachable('should have thrown');
      } catch (err) {
        expect(err).toBeInstanceOf(AppError);
        expect((err as AppError).status).toBe(400);
      }
    }
  });
});
