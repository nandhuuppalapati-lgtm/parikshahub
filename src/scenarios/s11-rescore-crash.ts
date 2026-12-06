import { demoKey } from '../simulators/scanningHub/demoExam';
import { killService, runningCount, startService } from './chaos';
import type { ScenarioContext } from './context';
import { examWithUploads } from './s07-upload';

// Scenario 11: while re-scoring a shift after a key revision, the scoring worker crashes.
// It must resume from its checkpoint and finish, with no sheet scored twice and none skipped.

const MIN_SIZE = 6000; // enough sheets in a shift for several chunks, so the crash lands mid-run

export async function scenario11(ctx: ScenarioContext): Promise<void> {
  const size = Math.max(ctx.size, MIN_SIZE);
  const original = ctx.size;
  (ctx as { size: number }).size = size;
  try {
    await examWithUploads(ctx, { breakAfter: 0, duplicate: false, unreadable: 0, corrupt: 0 });
  } finally {
    (ctx as { size: number }).size = original;
  }

  for (const shift of [1, 2, 3]) {
    await ctx.admin('POST', '/keys', { shift, answers: demoKey(shift, ctx.seed), dropped: [], note: 'provisional key' });
  }
  await ctx.waitFor('all sheets scored', async () =>
    (await ctx.one('scoring', `SELECT COUNT(*)::int AS n FROM sheets WHERE status <> 'SCORED'`)).n === 0, 300_000);

  const answers = demoKey(1, ctx.seed).map((a, i) => (i < 10 ? [a[0] === 'A' ? 'B' : 'A'] : a));
  const v2 = (await ctx.admin('POST', '/keys', { shift: 1, answers, dropped: [], note: 'revised' })).body;

  // Crash the worker as soon as some chunks are committed but the run is not finished.
  let progress = { done: 0, finished: false };
  await ctx.waitFor('re-scoring under way', async () => {
    const r = await ctx.one('scoring', `SELECT done, finished_at IS NOT NULL AS finished FROM rescore_runs WHERE key_id = $1`, [v2.keyId]);
    progress = r ? { done: r.done, finished: r.finished } : progress;
    return progress.done > 0 || progress.finished;
  }, 120_000, 20);
  const killed = await killService('scoring-worker');
  const { n: shiftSheets } = await ctx.one('scoring', `SELECT COUNT(*)::int AS n FROM sheets WHERE shift = 1`);
  const atKill = await ctx.one('scoring', `SELECT done, finished_at IS NOT NULL AS finished FROM rescore_runs WHERE key_id = $1`, [v2.keyId]);
  ctx.check('worker crashed in the middle of re-scoring', killed > 0 && !atKill.finished && atKill.done < shiftSheets, { killed, doneAtKill: atKill.done, sheets: shiftSheets });

  await new Promise((r) => setTimeout(r, 3000));
  if ((await runningCount('scoring-worker')) === 0) await startService('scoring-worker');
  await ctx.waitFor('re-scoring finished after the restart', async () =>
    (await ctx.one('scoring', `SELECT COUNT(*)::int AS n FROM rescore_runs WHERE key_id = $1 AND finished_at IS NOT NULL`, [v2.keyId])).n === 1, 300_000, 1000);

  const [run, scores, missing] = await Promise.all([
    ctx.one('scoring', `SELECT done FROM rescore_runs WHERE key_id = $1`, [v2.keyId]),
    ctx.one('scoring', `SELECT COUNT(*)::int AS n, COUNT(DISTINCT sheet_id)::int AS sheets FROM scores WHERE key_id = $1`, [v2.keyId]),
    ctx.one('scoring', `SELECT COUNT(*)::int AS n FROM sheets s WHERE s.shift = 1 AND NOT EXISTS (SELECT 1 FROM scores sc WHERE sc.sheet_id = s.id AND sc.key_id = $1)`, [v2.keyId]),
  ]);
  ctx.check('resumed from the checkpoint: every sheet processed exactly once', run.done === shiftSheets, { done: run.done, sheets: shiftSheets });
  ctx.check('no sheet scored twice with the revised key', scores.n === scores.sheets, scores);
  ctx.check('no sheet skipped', missing.n === 0 && scores.sheets === shiftSheets, { missing: missing.n });
}
