import type { Redis } from 'ioredis';

export type SeatEventVersion = 'v1' | 'v2';

/** Which versions of seat.allocated to publish: a runtime switch, so a shape change needs no redeploy. */
export interface EventVersions {
  seatAllocated(): Promise<SeatEventVersion[]>;
}

/** Reads the switch from Redis (key flags:seat.allocated.versions, e.g. "v1,v2"); env default otherwise. */
export class RedisEventVersions implements EventVersions {
  constructor(private readonly redis: Redis, private readonly fallback = process.env.SEAT_EVENT_VERSIONS ?? 'v1') {}

  async seatAllocated(): Promise<SeatEventVersion[]> {
    const raw = (await this.redis.get('flags:seat.allocated.versions')) ?? this.fallback;
    const versions = raw.split(',').map((v) => v.trim()).filter((v): v is SeatEventVersion => v === 'v1' || v === 'v2');
    return versions.length ? versions : ['v1'];
  }
}
