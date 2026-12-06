import type { Redis } from 'ioredis';

export interface RateLimitResult {
  allowed: boolean;
  remaining: number;
  retryAfterSec: number;
}

// Fixed-window counter in Redis: one key per (who, window), INCR on every hit.
// One round-trip (MULTI), O(1) time, one small key per caller. Shared by every gateway copy,
// so the limit holds even when the gateway is scaled out.
export class RateLimiter {
  constructor(private readonly redis: Redis) {}

  async hit(key: string, limit: number, windowSec: number): Promise<RateLimitResult> {
    const k = `rl:${key}`;
    const res = await this.redis.multi().incr(k).expire(k, windowSec, 'NX').ttl(k).exec();
    const count = Number(res?.[0]?.[1] ?? 0);
    const ttl = Number(res?.[2]?.[1] ?? windowSec);
    return {
      allowed: count <= limit,
      remaining: Math.max(0, limit - count),
      retryAfterSec: count <= limit ? 0 : Math.max(ttl, 1),
    };
  }
}
