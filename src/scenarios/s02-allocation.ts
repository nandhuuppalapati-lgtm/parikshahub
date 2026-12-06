import type { ScenarioContext } from './context';
import { allocate, resetExamData, seedCandidates } from './seed';

// Scenario 2: allocate every applicant. No centre-shift overfills, every accessibility need is met,
// every candidate has exactly one seat, and running it again gives an identical result.

export async function scenario2(ctx: ScenarioContext): Promise<void> {
  await resetExamData(ctx);
  const candidates = await seedCandidates(ctx, ctx.size);

  const demand = (await ctx.admin('GET', '/allocation/demand')).body;
  ctx.check('demand report sees every candidate, no shortfall', demand.candidates === ctx.size && demand.shortfall.seats === 0 && demand.shortfall.accessibleSeats === 0, demand.shortfall);

  const run = await allocate(ctx);
  ctx.check('commit run finished', run.status === 'DONE', run.status);
  ctx.check('every candidate seated', run.allocated === candidates.length && run.unallocated === 0, { allocated: run.allocated, unallocated: run.unallocated });

  const again = await ctx.admin('POST', '/allocation/runs', { mode: 'commit' });
  ctx.check('a second commit is refused', again.status === 409, again.status);

  const verify = await ctx.admin('POST', '/allocation/runs', { mode: 'verify' });
  let v: any;
  await ctx.waitFor('verify run', async () => {
    v = (await ctx.admin('GET', `/allocation/runs/${verify.body.id}`)).body;
    return v.status === 'DONE' || v.status === 'FAILED';
  });
  ctx.check('re-running gives an identical result (same hashes)', v.matches === true && v.resultHash === run.resultHash, { matches: v.matches });

  const [overfilled, oneSeat, accessible, outOfRange] = await Promise.all([
    ctx.one('allocation', `SELECT COUNT(*)::int AS n FROM (SELECT s.centre_id, s.shift FROM seat_allocations s JOIN centres c ON c.id = s.centre_id
      GROUP BY s.centre_id, s.shift, c.seats_per_shift HAVING COUNT(*) + COUNT(s.scribe_seat_no) > c.seats_per_shift) x`),
    ctx.one('allocation', `SELECT COUNT(*)::int AS seats, COUNT(DISTINCT application_id)::int AS people FROM seat_allocations`),
    ctx.one('allocation', `SELECT COUNT(*)::int AS n FROM seat_allocations s JOIN candidates c USING (application_id)
      WHERE (c.needs_accessibility OR c.needs_scribe) AND NOT s.ground_floor`),
    ctx.one('allocation', `SELECT COUNT(*)::int AS n FROM seat_allocations s JOIN centres c ON c.id = s.centre_id
      WHERE COALESCE(s.scribe_seat_no, s.seat_no) > c.seats_per_shift OR c.cancelled`),
  ]);
  ctx.check('no centre-shift holds more people than seats', overfilled.n === 0, overfilled.n);
  ctx.check('exactly one seat per candidate', oneSeat.seats === oneSeat.people && oneSeat.people === ctx.size, oneSeat);
  ctx.check('every accessibility candidate on the ground floor', accessible.n === 0, accessible.n);
  ctx.check('no seat number beyond capacity, no cancelled centre used', outOfRange.n === 0, outOfRange.n);
}
