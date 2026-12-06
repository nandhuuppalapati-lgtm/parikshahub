import type { ScenarioContext } from './context';
import { allocate, resetExamData, seedCandidates } from './seed';

// Scenario 17: the shape of seat.allocated changes (v1 flat -> v2 nested). The producer moves from
// v1, to v1+v2 side by side, to v2 only, with a runtime switch; an old consumer that only knows v1
// keeps working while both are published; the upgraded consumers handle both; nothing breaks.

const FLAG = 'flags:seat.allocated.versions';
const LEGACY_QUEUE = 'scenario17.legacy-v1-consumer';

const cardsAtVersion = (ctx: ScenarioContext, ids: string[], version: number) => ctx.one('admitcard', `
  SELECT COUNT(*) FILTER (WHERE status = 'READY' AND version = $2)::int AS exact,
         COUNT(*) FILTER (WHERE version > $2)::int AS beyond
  FROM admit_cards WHERE application_id = ANY($1)`, [ids, version]);

const seatedIn = async (ctx: ScenarioContext, centreId: string) =>
  (await ctx.sql<{ id: string }>('allocation', `SELECT application_id AS id FROM seat_allocations WHERE centre_id = $1`, [centreId])).map((r) => r.id);

export async function scenario17(ctx: ScenarioContext): Promise<void> {
  await resetExamData(ctx);
  try {
    // Phase 1: only v1 exists.
    await ctx.redis.set(FLAG, 'v1');
    await seedCandidates(ctx, ctx.size);
    await allocate(ctx);
    const readyCards = async () => (await ctx.one('admitcard', `SELECT COUNT(*)::int AS n FROM admit_cards WHERE status = 'READY'`)).n;
    await ctx.waitFor('cards from v1 events', async () => (await readyCards()) === ctx.size, 600_000, 1000);
    const v1Events = await ctx.one('allocation', `SELECT COUNT(*) FILTER (WHERE type = 'seat.allocated.v1')::int AS v1, COUNT(*) FILTER (WHERE type = 'seat.allocated.v2')::int AS v2 FROM outbox`);
    ctx.check('phase 1 (v1 only): every candidate has a card from v1 events', v1Events.v1 === ctx.size && v1Events.v2 === 0, v1Events);

    // An old service that was never upgraded: it only understands v1.
    const legacy = await ctx.listen(LEGACY_QUEUE, ['seat.allocated.v1']);
    const centres = await ctx.sql<{ id: string }>('allocation', `SELECT centre_id AS id FROM seat_allocations GROUP BY centre_id ORDER BY COUNT(*) DESC, centre_id LIMIT 2`);

    // Phase 2: v1 and v2 side by side.
    await ctx.redis.set(FLAG, 'v1,v2');
    const movedA = await seatedIn(ctx, centres[0].id);
    const a = await ctx.admin('POST', `/allocation/centres/${centres[0].id}/cancel`);
    await ctx.waitFor('phase 2 cards reissued', async () => (await cardsAtVersion(ctx, movedA, 2)).exact === movedA.length, 300_000, 1000);
    await ctx.waitFor('legacy consumer caught up', async () => legacy.received() >= movedA.length, 60_000);
    const after2 = await cardsAtVersion(ctx, movedA, 2);
    ctx.check('phase 2 (v1+v2): both shapes handled, one reissue per candidate (no v3)', a.status === 200 && after2.beyond === 0, { moved: movedA.length, ...after2 });
    ctx.check('phase 2: the v1-only consumer kept receiving every event', legacy.received() === movedA.length, { received: legacy.received() });

    // Phase 3: v2 only (the old consumer has been retired; it gets nothing more and nothing breaks).
    await ctx.redis.set(FLAG, 'v2');
    const movedB = await seatedIn(ctx, centres[1].id);
    const b = await ctx.admin('POST', `/allocation/centres/${centres[1].id}/cancel`);
    await ctx.waitFor('phase 3 cards reissued', async () => (await cardsAtVersion(ctx, movedB, 2)).exact === movedB.length, 300_000, 1000);
    ctx.check('phase 3 (v2 only): upgraded consumers reissued every moved card', b.status === 200, { moved: movedB.length });
    ctx.check('phase 3: nothing more reached the v1-only queue', legacy.received() === movedA.length, { received: legacy.received() });

    // Everyone downstream agrees with allocation, whatever shape told them.
    const truth = new Map((await ctx.sql<{ id: string; centre: string; shift: number }>('allocation', `SELECT application_id AS id, centre_id AS centre, shift FROM seat_allocations`)).map((r) => [r.id, r]));
    const [cards, shifts] = await Promise.all([
      ctx.sql<{ id: string; centre: string; shift: number }>('admitcard', `SELECT application_id AS id, centre_code AS centre, shift FROM seats`),
      ctx.sql<{ id: string; shift: number }>('scoring', `SELECT application_id AS id, shift FROM exam_candidates WHERE shift IS NOT NULL`),
    ]);
    const cardMismatch = cards.filter((c) => truth.get(c.id)?.centre !== c.centre || truth.get(c.id)?.shift !== c.shift).length;
    const shiftMismatch = shifts.filter((s) => truth.get(s.id)?.shift !== s.shift).length;
    ctx.check('admit card service agrees with allocation for every candidate', cardMismatch === 0 && cards.length === truth.size, { mismatched: cardMismatch });
    ctx.check('scoring service agrees with allocation for every candidate', shiftMismatch === 0 && shifts.length === truth.size, { mismatched: shiftMismatch });
    const dlq = await ctx.queueDepths(/^(admitcard|scoring)\..*\.dlq$/);
    ctx.check('nothing dead-lettered', Object.values(dlq).every((n) => n === 0), dlq);
  } finally {
    await ctx.redis.set(FLAG, 'v1');
    await ctx.deleteQueues(LEGACY_QUEUE);
  }
}
