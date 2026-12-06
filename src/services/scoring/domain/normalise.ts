import { createHash } from 'node:crypto';

// Shift normalisation from the brief:
//   normalised = (raw - shift mean) / shift SD * overall SD + overall mean, rounded to 2 decimals.
// Population standard deviation. If a shift's SD is 0 (everyone scored the same), the formula would
// divide by zero; every candidate in that shift then gets the overall mean (documented decision).
// Two passes over the rows: O(N) time, O(S) extra memory for S shifts.

export interface RawRow {
  applicationId: string;
  sheetId: string;
  keyId: string;
  shift: number;
  rawQuarters: number;
  wrong: number;
}

export interface Stats {
  n: number;
  mean: number;
  sd: number;
}

export interface NormalisedRow extends RawRow {
  raw: number;
  normalised: number;
}

export interface RankedRow extends NormalisedRow {
  rank: number;
}

/** Fingerprint of a merit list: equal lists (same ranks, ids and marks) give equal hashes. O(N log N). */
export function meritHash(rows: { applicationId: string; normalised: number; rank: number }[]): string {
  const h = createHash('sha256');
  for (const r of [...rows].sort((a, b) => a.rank - b.rank)) h.update(`${r.rank}|${r.applicationId}|${r.normalised.toFixed(2)}\n`);
  return h.digest('hex');
}

/**
 * Merit order from the brief: normalised marks (high first), then fewer wrong answers, then earlier
 * date of birth (older first); finally application id so the order is always total and repeatable.
 * Unknown dates of birth sort after known ones. O(N log N).
 */
export function rankMerit(rows: NormalisedRow[], dobOf: (applicationId: string) => string | null): RankedRow[] {
  const dob = (id: string) => dobOf(id) ?? '9999-12-31';
  return [...rows]
    .sort((a, b) => b.normalised - a.normalised
      || a.wrong - b.wrong
      || (dob(a.applicationId) < dob(b.applicationId) ? -1 : dob(a.applicationId) > dob(b.applicationId) ? 1 : 0)
      || (a.applicationId < b.applicationId ? -1 : a.applicationId > b.applicationId ? 1 : 0))
    .map((r, i) => ({ ...r, rank: i + 1 }));
}

/** Round half away from zero to 2 decimals (EPSILON fixes cases like 1.005). */
export function round2(x: number): number {
  return Math.sign(x) * Math.round((Math.abs(x) + Number.EPSILON) * 100) / 100;
}

function accumulate(values: Iterable<number>): Stats {
  let n = 0;
  let sum = 0;
  let sumSq = 0;
  for (const v of values) {
    n++;
    sum += v;
    sumSq += v * v;
  }
  const mean = n ? sum / n : 0;
  return { n, mean, sd: n ? Math.sqrt(Math.max(0, sumSq / n - mean * mean)) : 0 };
}

export function normalise(rows: RawRow[]): { shifts: Record<number, Stats>; overall: Stats; results: NormalisedRow[] } {
  const byShift = new Map<number, number[]>();
  for (const r of rows) {
    const list = byShift.get(r.shift) ?? [];
    list.push(r.rawQuarters / 4);
    byShift.set(r.shift, list);
  }
  const shifts: Record<number, Stats> = {};
  for (const [shift, values] of byShift) shifts[shift] = accumulate(values);
  const overall = accumulate(rows.map((r) => r.rawQuarters / 4));

  const results = rows.map((r) => {
    const raw = r.rawQuarters / 4;
    const s = shifts[r.shift];
    const normalised = s.sd === 0 ? overall.mean : ((raw - s.mean) / s.sd) * overall.sd + overall.mean;
    return { ...r, raw, normalised: round2(normalised) };
  });
  return { shifts, overall, results };
}
