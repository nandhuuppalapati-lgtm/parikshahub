import { demoKey } from '../simulators/scanningHub/demoExam';
import { runningCount, startService, stopService } from './chaos';
import type { ScenarioContext } from './context';
import { examWithUploads } from './s07-upload';

// Scenario 12: results go live for everyone at the announced minute (nobody sees them a second
// earlier) and lookups keep working while the scoring services are stopped. Also checks merit order.

export async function scenario12(ctx: ScenarioContext): Promise<void> {
  await examWithUploads(ctx, { breakAfter: 0, duplicate: false, unreadable: 0, corrupt: 0 });
  for (const shift of [1, 2, 3]) {
    await ctx.admin('POST', '/keys', { shift, answers: demoKey(shift, ctx.seed), dropped: [], note: 'final key' });
  }
  await ctx.waitFor('normalised', async () => ['DONE', 'UNCHANGED'].includes((await ctx.admin('POST', '/scores/normalise')).body.status), 180_000, 2000);
  const { v: version } = await ctx.one('scoring', `SELECT MAX(version)::int AS v FROM normalisation_runs`);

  // Merit order: ranks 1..N with no gaps or ties, ordered by normalised desc, wrong asc, dob asc, id.
  const merit = await ctx.one('scoring', `
    WITH r AS (
      SELECT n.rank, n.normalised, n.wrong, c.dob, n.application_id,
             LAG(n.normalised) OVER w AS pn, LAG(n.wrong) OVER w AS pw, LAG(c.dob) OVER w AS pd, LAG(n.application_id) OVER w AS pa
      FROM normalised_scores n JOIN normalisation_runs run ON run.id = n.run_id
      LEFT JOIN exam_candidates c ON c.application_id = n.application_id
      WHERE run.version = $1 WINDOW w AS (ORDER BY n.rank))
    SELECT COUNT(*)::int AS n, MIN(rank)::int AS lo, MAX(rank)::int AS hi, COUNT(DISTINCT rank)::int AS distinct_ranks,
      COUNT(*) FILTER (WHERE pn IS NOT NULL AND NOT (
        pn > normalised OR (pn = normalised AND (pw < wrong OR (pw = wrong AND (pd < dob OR (pd = dob AND pa < application_id))))))) ::int AS out_of_order
    FROM r`, [version]);
  ctx.check('merit ranks are 1..N with no ties', merit.lo === 1 && merit.hi === merit.n && merit.distinct_ranks === merit.n, merit);
  ctx.check('merit order follows marks, wrong answers, date of birth', merit.out_of_order === 0, merit.out_of_order);

  await ctx.waitFor('results prepared', async () => (await ctx.admin('GET', '/results/status')).body.prepared?.[String(version)] !== undefined, 120_000);
  const samples = await ctx.sql<{ id: string; dob: string }>('scoring', `
    SELECT n.application_id AS id, to_char(c.dob, 'YYYY-MM-DD') AS dob FROM normalised_scores n
    JOIN normalisation_runs r ON r.id = n.run_id JOIN exam_candidates c ON c.application_id = n.application_id
    WHERE r.version = $1 ORDER BY n.rank LIMIT 5`, [version]);
  const lookup = (s: { id: string; dob: string }) => ctx.api('GET', `/results/lookup?applicationId=${s.id}&dob=${s.dob}`);

  ctx.check('nothing visible before publication is scheduled', (await lookup(samples[0])).status === 403);
  const publishAt = new Date(Date.now() + 20_000);
  const pub = await ctx.admin('POST', '/results/publications', { revision: version, publishAt: publishAt.toISOString() });
  ctx.check('publication scheduled', pub.status === 201, pub.status);
  ctx.check('still embargoed before the minute', (await lookup(samples[0])).status === 403);

  // Stop scoring entirely: result day must not depend on it.
  await Promise.all([stopService('scoring'), stopService('scoring-worker')]);
  ctx.check('scoring services stopped', (await runningCount('scoring')) === 0 && (await runningCount('scoring-worker')) === 0);

  await new Promise((r) => setTimeout(r, Math.max(0, publishAt.getTime() - Date.now()) + 500));
  const answers = await Promise.all(samples.map(lookup));
  ctx.check('live at the minute for everyone, with scoring down', answers.every((a) => a.status === 200), answers.map((a) => a.status));
  ctx.check('ranks served match the merit list', answers.every((a, i) => a.body.rank === i + 1), answers.map((a) => a.body.rank));
  ctx.check('wrong date of birth looks like "not found"', (await ctx.api('GET', `/results/lookup?applicationId=${samples[0].id}&dob=1900-01-01`)).status === 404);

  const again = await ctx.admin('POST', '/results/publications', { revision: version, publishAt: new Date().toISOString(), reason: 'again' });
  ctx.check('a revision cannot be published twice', again.status === 409, again.status);

  await Promise.all([startService('scoring'), startService('scoring-worker')]);
  await ctx.waitFor('scoring back', async () => (await ctx.admin('GET', '/scores/status')).status === 200, 120_000, 1000);
}
