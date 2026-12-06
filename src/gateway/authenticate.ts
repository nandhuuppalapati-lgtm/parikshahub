import type { Redis } from 'ioredis';
import type { Clock } from '../shared/clock';
import { verifyToken, type TokenClaims } from '../shared/auth/jwt';
import { forbidden, unauthorized } from '../shared/http/errors';
import type { Role } from '../shared/http/internalAuth';

/** Key holding a user's current token version. Bumped (by the application service) on phone change. */
export const tokenVersionKey = (userId: string) => `tokver:${userId}`;

export class Authenticator {
  constructor(
    private readonly redis: Redis,
    private readonly clock: Clock,
    private readonly secret: string,
  ) {}

  /**
   * Bearer token -> claims. Rejects tampered/expired tokens and tokens issued before the user's
   * last phone change (their version is lower than the current one). One Redis GET: O(1).
   */
  async authenticate(authorization: string | undefined, allowed: Role[]): Promise<TokenClaims> {
    const token = authorization?.startsWith('Bearer ') ? authorization.slice(7) : undefined;
    if (!token) throw unauthorized();
    const claims = verifyToken(token, this.clock.now().getTime(), this.secret);
    if (!claims) throw unauthorized('Session expired, please log in again');
    const current = Number((await this.redis.get(tokenVersionKey(claims.sub))) ?? 0);
    if (claims.ver < current) throw unauthorized('Session revoked, please log in again');
    if (!allowed.includes(claims.role)) throw forbidden();
    return claims;
  }
}
