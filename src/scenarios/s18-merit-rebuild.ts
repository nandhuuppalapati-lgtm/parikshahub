import { demoKey } from '../simulators/scanningHub/demoExam';
import type { ScenarioContext } from './context';
import { examWithUploads } from './s07-upload';

// Scenario 18: the published merit list is deleted (database rows and the results read model). It is
// rebuilt from the system's history and must match what was published exactly.

const listFingerprint = (ctx: ScenarioContext, version: number) => ctx.one('scoring', `
  SELECT COUNT(*)::int AS n, md5(string_agg(n.rank || '|' || n.application_id || '|' || n.normalised, ',' ORDER BY n.rank)) AS h
  FROM normalised_scores n JOIN normalisation_runs r ON r.id = n.run_id WHERE r.version = $1`, [version]);

export async function scenario18(ctx: ScenarioContext): Promise<void> {
  await examWithUploads(ctx, { breakAfter: 0, duplicate: false, unreadable: 0, corrupt: 0 });
  for (const shift of [1, 2, 3]) await ctx.admin('POST', '/keys', { shift, answers: demoKey(shift, ctx.seed), dropped: [], note: 'final key' });
  await ctx.waitFor('normalised', async () => ['DONE', 'UNCHANGED'].includes((await ctx.admin('POST', '/scores/normalise')).body.status), 180_000, 2000);
  const { v: version } = await ctx.one('scoring', `SELECT MAX(version)::int AS v FROM normalisation_runs`);
  await ctx.waitFor('results prepared', async () => (await ctx.admin('GET', '/results/status')).body.prepared?.[String(version)] !== undefined, 120_000);
  await ctx.admin('POST', '/results/publications', { revision: version, publishAt: new Date().toISOString() });

  // What was published: the database merit list and the read model people look results up in.
  const published = await listFingerprint(ctx, version);
  const readModelBefore = await ctx.redis.hgetall(`results:rev:${version}`);
  const check = await ctx.admin('POST', `/scores/merit/${version}/rebuild`);
  ctx.check('a rebuild from history matches the stored list before anything is deleted', check.body.matches === true, check.body);

  // Lose it all.
  await ctx.sql('scoring', `DELETE FROM normalised_scores WHERE run_id = (SELECT id FROM normalisation_runs WHERE version = $1)`, [version]);
  await ctx.redis.del(`results:rev:${version}`);
  await ctx.redis.hdel('results:prepared', String(version));
  ctx.check('merit list and read model deleted', (await listFingerprint(ctx, version)).n === 0 && (await ctx.redis.exists(`results:rev:${version}`)) === 0);

  const rebuilt = await ctx.admin('POST', `/scores/merit/${version}/rebuild`);
  const after = await listFingerprint(ctx, version);
  ctx.check('merit list restored from history', rebuilt.body.restored === true && after.n === published.n, { rows: after.n });
  ctx.check('restored list identical to the published one', after.h === published.h, { before: published.h, after: after.h });

  // The read model is rebuilt from the restored list, the same way it was first filled.
  await ctx.publish('scoring.normalised.v1', { version, rebuild: true });
  await ctx.waitFor('read model rebuilt', async () => (await ctx.redis.hexists('results:prepared', String(version))) === 1, 120_000);
  const readModelAfter = await ctx.redis.hgetall(`results:rev:${version}`);
  const differing = Object.keys(readModelBefore).filter((id) => readModelBefore[id] !== readModelAfter[id]).length;
  ctx.check('every published result answers exactly as before', differing === 0 && Object.keys(readModelAfter).length === Object.keys(readModelBefore).length, { records: Object.keys(readModelAfter).length, differing });
}
