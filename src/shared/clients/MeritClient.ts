import { config } from '../config';
import type { CircuitBreaker } from '../resilience/circuitBreaker';

export interface MeritRow {
  applicationId: string;
  userId: string | null;
  dob: string | null;
  shift: number;
  raw: number;
  normalised: number;
  rank: number;
}

/** Where published results come from (the scoring service's normalisation versions). */
export interface MeritSource {
  page(version: number, afterRank: number, limit: number): Promise<MeritRow[]>;
}

export class HttpMeritSource implements MeritSource {
  constructor(private readonly scoringUrl: string, private readonly breaker: CircuitBreaker) {}

  async page(version: number, afterRank: number, limit: number): Promise<MeritRow[]> {
    return this.breaker.exec(async (signal) => {
      const res = await fetch(`${this.scoringUrl}/internal/merit/${version}?afterRank=${afterRank}&limit=${limit}`, {
        headers: { 'x-internal-token': config.internalToken },
        signal,
      });
      if (!res.ok) throw new Error(`scoring returned ${res.status}`);
      return ((await res.json()) as { items: MeritRow[] }).items;
    });
  }
}
