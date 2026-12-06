import type { Redis } from 'ioredis';
import type { MeritRow } from '../../../shared/clients/MeritClient';

// The results read model lives only in Redis: a lookup is one HGET, and it keeps answering while the
// scoring service and its database are down. It can always be rebuilt from scoring's normalisation
// versions (the history), so losing Redis loses no information.
//
//   results:rev:{N}       HASH applicationId -> JSON record of revision N
//   results:users         HASH userId -> applicationId
//   results:prepared      HASH N -> JSON { count, preparedAt }   (fully copied revisions only)
//   results:publications  HASH N -> JSON { publishAt, reason }   (when each revision goes live)

export interface ResultRecord {
  rank: number;
  normalised: number;
  raw: number;
  shift: number;
  dob: string | null;
}

export interface Publication {
  revision: number;
  publishAt: string;
  reason: string;
}

export class ResultStore {
  constructor(private readonly redis: Redis) {}

  /** Writes one page in a single pipeline (one round-trip for up to thousands of rows). */
  async putPage(revision: number, rows: MeritRow[]): Promise<void> {
    const p = this.redis.pipeline();
    for (const r of rows) {
      const rec: ResultRecord = { rank: r.rank, normalised: r.normalised, raw: r.raw, shift: r.shift, dob: r.dob };
      p.hset(`results:rev:${revision}`, r.applicationId, JSON.stringify(rec));
      if (r.userId) p.hset('results:users', r.userId, r.applicationId);
    }
    await p.exec();
  }

  async markPrepared(revision: number, count: number, at: Date): Promise<void> {
    await this.redis.hset('results:prepared', String(revision), JSON.stringify({ count, preparedAt: at.toISOString() }));
  }

  async isPrepared(revision: number): Promise<boolean> {
    return (await this.redis.hexists('results:prepared', String(revision))) === 1;
  }

  async prepared(): Promise<Record<string, unknown>> {
    const all = await this.redis.hgetall('results:prepared');
    return Object.fromEntries(Object.entries(all).map(([k, v]) => [k, JSON.parse(v)]));
  }

  async addPublication(p: Publication): Promise<void> {
    await this.redis.hset('results:publications', String(p.revision), JSON.stringify(p));
  }

  async publications(): Promise<Publication[]> {
    const all = await this.redis.hgetall('results:publications');
    return Object.values(all).map((v) => JSON.parse(v) as Publication).sort((a, b) => a.revision - b.revision);
  }

  async applicationOf(userId: string): Promise<string | null> {
    return this.redis.hget('results:users', userId);
  }

  /** The record in each of the given revisions (one pipelined round-trip). */
  async records(applicationId: string, revisions: number[]): Promise<(ResultRecord | null)[]> {
    if (revisions.length === 0) return [];
    const p = this.redis.pipeline();
    for (const rev of revisions) p.hget(`results:rev:${rev}`, applicationId);
    const out = (await p.exec()) ?? [];
    return out.map(([, v]) => (typeof v === 'string' ? (JSON.parse(v) as ResultRecord) : null));
  }

  /** Test/load-test helper: random sample of records of a revision. */
  async sample(revision: number, n: number): Promise<{ applicationId: string; dob: string | null }[]> {
    const flat = (await this.redis.call('HRANDFIELD', `results:rev:${revision}`, String(n), 'WITHVALUES')) as string[];
    const out: { applicationId: string; dob: string | null }[] = [];
    for (let i = 0; i < flat.length; i += 2) out.push({ applicationId: flat[i], dob: (JSON.parse(flat[i + 1]) as ResultRecord).dob });
    return out;
  }
}
