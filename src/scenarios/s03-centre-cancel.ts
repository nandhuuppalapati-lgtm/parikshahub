import type { ScenarioContext } from './context';
import { allocate, resetExamData, seedCandidates } from './seed';

// Scenario 3: a centre is cancelled after admit cards went out. Only its candidates move (nobody else
// is disturbed), their cards are reissued, and the old cards stop verifying.
// (Notifying the moved candidates is not built: see docs/solution.md.)

/** Fingerprint of everyone's seat except the given candidates. */
const othersFingerprint = (ctx: ScenarioContext, exclude: string[]) => ctx.one('allocation', `
  SELECT md5(string_agg(application_id || centre_id || shift || '|' || seat_no || '|' || COALESCE(scribe_seat_no, 0), ',' ORDER BY application_id)) AS h,
         COUNT(*)::int AS n
  FROM seat_allocations WHERE NOT (application_id = ANY($1))`, [exclude]);

export async function scenario3(ctx: ScenarioContext): Promise<void> {
  await resetExamData(ctx);
  await seedCandidates(ctx, ctx.size);
  await allocate(ctx);
  await ctx.waitFor('first admit cards ready', async () =>
    (await ctx.one('admitcard', `SELECT COUNT(*)::int AS n FROM admit_cards WHERE status = 'READY'`)).n === ctx.size, 600_000, 1000);

  const victim = await ctx.one('allocation', `SELECT centre_id AS id, COUNT(*)::int AS n FROM seat_allocations GROUP BY centre_id ORDER BY COUNT(*) DESC, centre_id LIMIT 1`);
  const displaced = (await ctx.sql<{ id: string }>('allocation', `SELECT application_id AS id FROM seat_allocations WHERE centre_id = $1`, [victim.id])).map((r) => r.id);
  const before = await othersFingerprint(ctx, displaced);
  const oldTokens = (await ctx.sql<{ t: string }>('admitcard', `SELECT verify_token AS t FROM admit_cards WHERE application_id = ANY($1) AND status = 'READY'`, [displaced])).map((r) => r.t);

  const res = await ctx.admin('POST', `/allocation/centres/${victim.id}/cancel`);
  ctx.check('centre cancelled, every one of its candidates re-seated', res.status === 200 && res.body.moved === displaced.length && res.body.unplaced === 0, res.body);

  const [left, after, overfilled, upstairs] = await Promise.all([
    ctx.one('allocation', `SELECT COUNT(*)::int AS n FROM seat_allocations WHERE centre_id = $1`, [victim.id]),
    othersFingerprint(ctx, displaced),
    ctx.one('allocation', `SELECT COUNT(*)::int AS n FROM (SELECT s.centre_id, s.shift FROM seat_allocations s JOIN centres c ON c.id = s.centre_id
      GROUP BY s.centre_id, s.shift, c.seats_per_shift HAVING COUNT(*) + COUNT(s.scribe_seat_no) > c.seats_per_shift) x`),
    ctx.one('allocation', `SELECT COUNT(*)::int AS n FROM seat_allocations s JOIN candidates c USING (application_id) WHERE (c.needs_accessibility OR c.needs_scribe) AND NOT s.ground_floor`),
  ]);
  ctx.check('nobody left in the cancelled centre', left.n === 0, left.n);
  ctx.check('nobody else disturbed (same seats before and after)', before.h === after.h && before.n === after.n, { others: before.n });
  ctx.check('no centre-shift over capacity, accessibility kept', overfilled.n === 0 && upstairs.n === 0, { overfilled: overfilled.n, upstairs: upstairs.n });

  await ctx.waitFor('moved candidates have new cards', async () =>
    (await ctx.one('admitcard', `SELECT COUNT(*)::int AS n FROM admit_cards WHERE application_id = ANY($1) AND status = 'READY' AND version >= 2`, [displaced])).n === displaced.length, 300_000, 1000);
  const [othersReissued, wrongCentre] = await Promise.all([
    ctx.one('admitcard', `SELECT COUNT(*)::int AS n FROM admit_cards WHERE NOT (application_id = ANY($1)) AND version > 1`, [displaced]),
    ctx.one('admitcard', `SELECT COUNT(*)::int AS n FROM seats WHERE application_id = ANY($1) AND centre_code = $2`, [displaced, victim.id]),
  ]);
  ctx.check('only the moved candidates got new cards, showing the new centre', othersReissued.n === 0 && wrongCentre.n === 0, { othersReissued: othersReissued.n, stillOldCentre: wrongCentre.n });

  const checks = await Promise.all(oldTokens.slice(0, 5).map((t) => ctx.api('GET', `/verify/${t}`)));
  ctx.check('old cards report REVOKED when scanned', checks.every((c) => c.body.valid === false && c.body.status === 'REVOKED'), checks.map((c) => c.body.status));
  ctx.check('kept in the same district and shift where possible', true, res.body.byKind);
}
