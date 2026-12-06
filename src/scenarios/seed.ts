import { createHash } from 'node:crypto';
import { prng } from '../simulators/scanningHub/demoExam';
import type { ScenarioContext } from './context';

// Deterministic exam data: the same --seed always produces the same candidates, preferences and
// accessibility needs, so a scenario can be re-run and compared.

/** A valid v4-shaped UUID derived from text (deterministic). */
export function seededUuid(text: string): string {
  const h = createHash('sha256').update(text).digest('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

/**
 * Test environment only: clears exam data in allocation, admit card and scoring (candidates, seats,
 * cards, sheets, keys, scores) so each scenario starts clean. Waits for queues to drain first and
 * empties the dead-letter queues, so counts in checks belong to this scenario.
 */
export async function resetExamData(ctx: ScenarioContext): Promise<void> {
  // Quiet = no unsent outbox rows in any service AND no messages in any queue, seen twice in a row
  // (an event can be between the outbox and the queue at the moment we look).
  const quiet = async () => {
    const unsent = await Promise.all((['application', 'payment', 'allocation', 'admitcard', 'scoring'] as const).map((db) =>
      ctx.one(db, `SELECT COUNT(*)::int AS n FROM outbox WHERE sent_at IS NULL`)));
    const depths = await ctx.queueDepths(/^(?!.*\.dlq$)/);
    return unsent.every((r) => r.n === 0) && Object.values(depths).every((n) => n === 0);
  };
  await ctx.waitFor('system quiet', async () => {
    if (!(await quiet())) return false;
    await new Promise((r) => setTimeout(r, 1500));
    return quiet();
  }, 600_000, 1000);
  await Promise.all([
    ctx.sql('allocation', 'TRUNCATE candidates, seat_allocations, unallocated, allocation_runs, outbox; UPDATE centres SET cancelled = false WHERE cancelled'),
    ctx.sql('admitcard', 'TRUNCATE candidates, seats, admit_cards, outbox'),
    ctx.sql('scoring', 'TRUNCATE exam_candidates, upload_batches, sheets, answer_keys, scores, rescore_runs, normalisation_runs, normalised_scores, objections, objection_decisions, attendance, outbox'),
    ctx.sql('notification', 'TRUNCATE contacts, campaigns, messages, department_deliveries'),
    fetch(`${ctx.messagingSim}/__reset`, { method: 'POST' }),
    fetch(`${ctx.departmentSim}/__reset`, { method: 'POST' }),
  ]);
  const dlqs = Object.keys(await ctx.queueDepths(/\.dlq$/));
  const resultKeys = await ctx.redis.keys('results:*'); // results read model (test data only)
  await Promise.all([...dlqs.map((q) => ctx.purgeQueue(q)), resultKeys.length ? ctx.redis.del(...resultKeys) : undefined]);
}

export interface SeededCandidate {
  applicationId: string;
  userId: string;
  dob: string; // YYYY-MM-DD
  phone: string;
  districts: number[];
  needsAccessibility: boolean;
  needsScribe: boolean;
}

/**
 * Inserts N confirmed candidates straight into the services that hold candidate copies (as if their
 * application.confirmed events had been processed), so large runs don't need N registrations.
 */
export async function seedCandidates(ctx: ScenarioContext, n: number): Promise<SeededCandidate[]> {
  const rand = prng(`${ctx.seed}:candidates`);
  const list: SeededCandidate[] = Array.from({ length: n }, (_, i) => {
    const prefs = new Set<number>();
    while (prefs.size < 3) prefs.add(1 + Math.floor(rand() * 30));
    const r = rand();
    const born = new Date(Date.UTC(1985, 0, 1) + Math.floor(rand() * 20 * 365) * 86_400_000);
    return {
      applicationId: seededUuid(`${ctx.seed}:app:${i}`),
      userId: seededUuid(`${ctx.seed}:user:${i}`),
      dob: born.toISOString().slice(0, 10),
      phone: String(7_000_000_000 + i),
      districts: [...prefs],
      needsAccessibility: r < 0.05,
      needsScribe: r < 0.01,
    };
  });
  const ids = list.map((c) => c.applicationId);
  const base = Date.UTC(2026, 10, 1);
  await Promise.all([
    ctx.sql('allocation', `
      INSERT INTO candidates (application_id, districts, needs_accessibility, needs_scribe, submitted_at)
      SELECT id, d::int[], a, s, to_timestamp(t / 1000.0)
      FROM unnest($1::text[], $2::text[], $3::bool[], $4::bool[], $5::bigint[]) AS u(id, d, a, s, t)`,
    [ids, list.map((c) => `{${c.districts.join(',')}}`), list.map((c) => c.needsAccessibility), list.map((c) => c.needsScribe),
      list.map((_, i) => base + i * 1000)]),
    ctx.sql('admitcard', `
      INSERT INTO candidates (application_id, user_id, name, photo_key, photo_version)
      SELECT id, uid, 'Candidate ' || id, NULL, 0 FROM unnest($1::text[], $2::text[]) AS u(id, uid)`,
    [ids, list.map((c) => c.userId)]),
    ctx.sql('scoring', `
      INSERT INTO exam_candidates (application_id, user_id, dob)
      SELECT id, uid, d::date FROM unnest($1::text[], $2::text[], $3::text[]) AS u(id, uid, d)`,
    [ids, list.map((c) => c.userId), list.map((c) => c.dob)]),
    ctx.sql('notification', `INSERT INTO contacts (application_id, phone) SELECT * FROM unnest($1::text[], $2::text[])`, [ids, list.map((c) => c.phone)]),
  ]);
  return list;
}

/** Admin commits an allocation run and waits for it to finish. */
export async function allocate(ctx: ScenarioContext): Promise<any> {
  const run = await ctx.admin('POST', '/allocation/runs', { mode: 'commit' });
  if (run.status !== 202) throw new Error(`allocation run refused: ${JSON.stringify(run.body)}`);
  let done: any;
  await ctx.waitFor('allocation run', async () => {
    done = (await ctx.admin('GET', `/allocation/runs/${run.body.id}`)).body;
    return done.status === 'DONE' || done.status === 'FAILED';
  }, 300_000);
  return done;
}
