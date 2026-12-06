import { killService, runningCount, startService } from './chaos';
import type { ScenarioContext } from './context';
import { allocate, resetExamData, seedCandidates } from './seed';

// Scenario 4: admit cards are generated in the background; the worker is killed part-way.
// The run must still complete with no gaps (every seat has a READY card) and no duplicates.

async function cardCounts(ctx: ScenarioContext) {
  const rows = await ctx.sql<{ status: string; n: number }>('admitcard', `SELECT status, COUNT(*)::int AS n FROM admit_cards GROUP BY status`);
  const by = Object.fromEntries(rows.map((r) => [r.status, r.n])) as Record<string, number>;
  return { queued: by.QUEUED ?? 0, ready: by.READY ?? 0 };
}

export async function scenario4(ctx: ScenarioContext): Promise<void> {
  await resetExamData(ctx);
  await seedCandidates(ctx, ctx.size);
  await allocate(ctx);

  // Wait until generation is clearly under way, then crash the worker (SIGKILL: no clean shutdown).
  await ctx.waitFor('generation under way', async () => (await cardCounts(ctx)).ready >= Math.ceil(ctx.size * 0.05), 120_000, 200);
  const killed = await killService('admitcard-worker');
  const atKill = await cardCounts(ctx);
  ctx.check('worker killed mid-run', killed > 0 && atKill.ready < ctx.size, { killed, readyAtKill: atKill.ready });
  await new Promise((r) => setTimeout(r, 3000));
  await startService('admitcard-worker');
  ctx.check('worker running again', (await runningCount('admitcard-worker')) > 0);

  await ctx.waitFor('all cards ready', async () => {
    const c = await cardCounts(ctx);
    return c.queued === 0 && c.ready >= ctx.size;
  }, 600_000, 1000);

  const [seats, current, dupes, missing] = await Promise.all([
    ctx.one('admitcard', `SELECT COUNT(*)::int AS n FROM seats`),
    ctx.one('admitcard', `SELECT COUNT(*)::int AS n FROM admit_cards WHERE status = 'READY'`),
    ctx.one('admitcard', `SELECT COUNT(*)::int AS n FROM (SELECT application_id FROM admit_cards WHERE status <> 'SUPERSEDED' GROUP BY application_id HAVING COUNT(*) > 1) d`),
    ctx.one('admitcard', `SELECT COUNT(*)::int AS n FROM seats s WHERE NOT EXISTS (SELECT 1 FROM admit_cards a WHERE a.application_id = s.application_id AND a.status = 'READY')`),
  ]);
  ctx.check('no gaps: every seat has a READY card', missing.n === 0 && current.n === seats.n, { seats: seats.n, ready: current.n });
  ctx.check('no duplicates: one current card per candidate', dupes.n === 0, dupes.n);
  const dlq = await ctx.queueDepths(/^admitcard\..*\.dlq$/);
  ctx.check('nothing dead-lettered', Object.values(dlq).every((n) => n === 0), dlq);
}
