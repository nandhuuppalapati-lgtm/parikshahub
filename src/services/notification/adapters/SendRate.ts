import type { Redis } from 'ioredis';

const SLOT_MS = 100; // the second is split into 10 slots: no burst of a whole second's quota at once
const HEADROOM = 0.9; // stay 10% under the vendor's limit: a request taken at :999 may land in the next second

/**
 * Keeps sending under a vendor's per-second limit across ALL worker copies: one Redis counter per
 * channel per 100 ms slot, each allowing a tenth of 90% of the limit (9 per slot for 100/s). When a
 * slot is full, wait for the next one: back-pressure instead of flooding the vendor. O(1) per message.
 */
export class SendRate {
  constructor(private readonly redis: Redis) {}

  async acquire(channel: string, perSecond: number): Promise<void> {
    const perSlot = Math.max(1, Math.floor((perSecond * HEADROOM * SLOT_MS) / 1000));
    for (;;) {
      const slot = Math.floor(Date.now() / SLOT_MS);
      const key = `sendrate:${channel}:${slot}`;
      const [[, used]] = (await this.redis.multi().incr(key).pexpire(key, 5000).exec()) as [[unknown, number], unknown];
      if (used <= perSlot) return;
      await new Promise((r) => setTimeout(r, (slot + 1) * SLOT_MS - Date.now() + 1));
    }
  }
}
