import type { Redis } from 'ioredis';

/** Publishes a user's current token version where the gateway checks it on every request. */
export interface TokenVersionStore {
  set(userId: string, version: number): Promise<void>;
}

export class RedisTokenVersionStore implements TokenVersionStore {
  constructor(private readonly redis: Redis) {}

  async set(userId: string, version: number): Promise<void> {
    // Same key format the gateway reads (gateway/authenticate.ts tokenVersionKey).
    await this.redis.set(`tokver:${userId}`, String(version));
  }
}
