import { demoKey, demoSheet } from '../simulators/scanningHub/demoExam';
import type { ScenarioContext } from './context';
import { examWithUploads } from './s07-upload';

// Scenario 10: a revised key changes three answers and drops one question. Every affected sheet is
// re-scored, normalisation is recomputed, and the candidate can see why their marks changed.

const NEXT: Record<string, string> = { A: 'B', B: 'C', C: 'D', D: 'A' };

async function latestNormVersion(ctx: ScenarioContext): Promise<number> {
  return (await ctx.one('scoring', `SELECT COALESCE(MAX(version), 0)::int AS v FROM normalisation_runs`)).v;
}

export async function scenario10(ctx: ScenarioContext): Promise<void> {
  await examWithUploads(ctx, { breakAfter: 0, duplicate: false, unreadable: 0.02, corrupt: 0 });

  // Provisional keys for all shifts.
  for (const shift of [1, 2, 3]) {
    await ctx.admin('POST', '/keys', { shift, answers: demoKey(shift, ctx.seed), dropped: [], note: 'provisional key' });
  }
  await ctx.waitFor('all readable sheets scored', async () =>
    (await ctx.one('scoring', `SELECT COUNT(*)::int AS n FROM sheets WHERE status = 'READ'`)).n === 0, 120_000);

  // People key in the unreadable sheets (the reviewer reads the paper: here, the simulator's answers).
  const queue = (await ctx.admin('GET', '/scores/review?limit=10000')).body as { id: string }[];
  for (const item of queue) {
    const applicationId = item.id.replace(/^SH-/, '');
    const { shift } = await ctx.one('scoring', `SELECT shift FROM exam_candidates WHERE application_id = $1`, [applicationId]);
    await ctx.admin('POST', `/scores/review/${item.id}`, { applicationId, shift, responses: demoSheet(applicationId, shift, true, ctx.seed).responses });
  }
  ctx.check('review queue cleared by people', (await ctx.admin('GET', '/scores/review')).body.length === 0, queue.length);

  await ctx.waitFor('first normalisation', async () => ['DONE', 'UNCHANGED'].includes((await ctx.admin('POST', '/scores/normalise')).body.status), 120_000, 2000);
  const firstVersion = await latestNormVersion(ctx);

  const sample = await ctx.one('scoring', `SELECT application_id AS id FROM sheets WHERE shift = 1 AND status = 'SCORED' ORDER BY id LIMIT 1`);
  const before = (await ctx.admin('GET', `/scores/candidates/${sample.id}`)).body;

  // Revised key for shift 1: answers of Q1-Q3 changed, Q4 dropped.
  const answers = demoKey(1, ctx.seed).map((a, i) => (i < 3 ? [NEXT[a[0]]] : a));
  const v2 = (await ctx.admin('POST', '/keys', { shift: 1, answers, dropped: [4], note: 'revised after objections' })).body;
  ctx.check('revised key published as version 2', v2.version === 2, v2.version);

  await ctx.waitFor('re-scoring finished', async () =>
    (await ctx.one('scoring', `SELECT COUNT(*)::int AS n FROM rescore_runs WHERE key_id = $1 AND finished_at IS NOT NULL`, [v2.keyId])).n === 1, 300_000);
  await ctx.waitFor('normalisation recomputed', async () => {
    await ctx.admin('POST', '/scores/normalise');
    return (await latestNormVersion(ctx)) > firstVersion;
  }, 120_000, 2000);

  const [shiftSheets, v2Scores, otherShifts, trace] = await Promise.all([
    ctx.one('scoring', `SELECT COUNT(*)::int AS n FROM sheets WHERE shift = 1`),
    ctx.one('scoring', `SELECT COUNT(*)::int AS n, COUNT(DISTINCT sheet_id)::int AS sheets FROM scores WHERE key_id = $1`, [v2.keyId]),
    ctx.one('scoring', `SELECT COUNT(*)::int AS n FROM scores sc JOIN answer_keys k ON k.id = sc.key_id WHERE sc.shift <> 1 AND k.version > 1`),
    ctx.one('scoring', `SELECT n.key_id, n.sheet_id FROM normalised_scores n JOIN normalisation_runs r ON r.id = n.run_id
      WHERE n.application_id = $1 ORDER BY r.version DESC LIMIT 1`, [sample.id]),
  ]);
  ctx.check('every shift-1 sheet re-scored with the revised key, once', v2Scores.n === shiftSheets.n && v2Scores.sheets === shiftSheets.n, { sheets: shiftSheets.n, scores: v2Scores.n });
  ctx.check('other shifts untouched', otherShifts.n === 0, otherShifts.n);
  ctx.check('normalised mark traces to its sheet and the revised key', trace?.key_id === v2.keyId && trace?.sheet_id === `SH-${sample.id}`, trace);

  const after = (await ctx.admin('GET', `/scores/candidates/${sample.id}`)).body;
  const delta = after.history[after.history.length - 1].raw - before.history[before.history.length - 1].raw;
  const explained = after.changesSincePreviousKey.reduce((s: number, c: any) => s + c.changeInMarks, 0);
  ctx.check('candidate sees both key versions', after.history.map((h: any) => h.keyVersion).join() === '1,2');
  ctx.check('explanation names only changed questions (1-4)', after.changesSincePreviousKey.every((c: any) => c.question >= 1 && c.question <= 4), after.changesSincePreviousKey.map((c: any) => c.question));
  ctx.check('explained changes add up to the change in marks', Math.abs(explained - delta) < 1e-9, { delta, explained });
  ctx.check('normalised mark uses the revised key', after.normalised?.keyVersion === 2, after.normalised);
}
