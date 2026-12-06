import { demoKey } from '../simulators/scanningHub/demoExam';
import type { ScenarioContext } from './context';
import { examWithUploads } from './s07-upload';

// Scenario 14: after publication, one shift's normalisation turns out wrong. A corrected revision is
// published with a reason; ranks change; every department is told, including one whose server was
// down, which gets it once it is back.

const DOWN = 'DEPT01';
const NEXT: Record<string, string> = { A: 'B', B: 'C', C: 'D', D: 'A' };

export async function scenario14(ctx: ScenarioContext): Promise<void> {
  await examWithUploads(ctx, { breakAfter: 0, duplicate: false, unreadable: 0, corrupt: 0 });
  const latestVersion = async () => (await ctx.one('scoring', `SELECT COALESCE(MAX(version), 0)::int AS v FROM normalisation_runs`)).v;
  const publish = async (reason?: string) => {
    const version = await latestVersion();
    await ctx.waitFor(`revision ${version} prepared`, async () => (await ctx.admin('GET', '/results/status')).body.prepared?.[String(version)] !== undefined, 120_000);
    const r = await ctx.admin('POST', '/results/publications', { revision: version, publishAt: new Date().toISOString(), ...(reason ? { reason } : {}) });
    if (r.status !== 201) throw new Error(`publication failed: ${JSON.stringify(r.body)}`);
    return version;
  };
  const deliveries = (revision: number) => ctx.admin('GET', `/notifications/departments/${revision}`).then((r) => r.body);

  for (const shift of [1, 2, 3]) await ctx.admin('POST', '/keys', { shift, answers: demoKey(shift, ctx.seed), dropped: [], note: 'final key' });
  await ctx.waitFor('first normalisation', async () => ['DONE', 'UNCHANGED'].includes((await ctx.admin('POST', '/scores/normalise')).body.status), 180_000, 2000);
  const first = await publish();
  await ctx.waitFor('every department told about revision 1', async () => (await deliveries(first)).delivered === 40, 120_000, 1000);

  // One department's server goes down; then shift 1's marks are corrected and re-normalised.
  await fetch(`${ctx.departmentSim}/__config`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ down: [DOWN] }) });
  const answers = demoKey(1, ctx.seed).map((a, i) => (i < 8 ? [NEXT[a[0]]] : a));
  const key = (await ctx.admin('POST', '/keys', { shift: 1, answers, dropped: [], note: 'shift 1 corrected' })).body;
  await ctx.waitFor('shift re-scored', async () =>
    (await ctx.one('scoring', `SELECT COUNT(*)::int AS n FROM rescore_runs WHERE key_id = $1 AND finished_at IS NOT NULL`, [key.keyId])).n === 1, 300_000);
  await ctx.waitFor('re-normalised', async () => {
    await ctx.admin('POST', '/scores/normalise');
    return (await latestVersion()) > first;
  }, 120_000, 2000);
  const second = await publish('Shift 1 normalisation corrected');

  const changed = await ctx.one('scoring', `
    SELECT COUNT(*)::int AS n FROM normalised_scores a
    JOIN normalisation_runs ra ON ra.id = a.run_id AND ra.version = $1
    JOIN normalised_scores b ON b.application_id = a.application_id
    JOIN normalisation_runs rb ON rb.id = b.run_id AND rb.version = $2
    WHERE a.rank <> b.rank`, [first, second]);
  ctx.check('the corrected revision changes ranks', changed.n > 0, { candidatesWithNewRank: changed.n });

  await ctx.waitFor('all departments but the one that is down told', async () => (await deliveries(second)).delivered === 39, 120_000, 1000);
  await ctx.waitFor('the down department being retried', async () => ((await deliveries(second)).pending[0]?.attempts ?? 0) >= 3, 120_000, 1000);
  const pending = (await deliveries(second)).pending;
  ctx.check('the down department is retried, not given up', pending.length === 1 && pending[0].department === DOWN, pending);

  await fetch(`${ctx.departmentSim}/__config`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ down: [] }) });
  await ctx.waitFor('down department receives it once back', async () => (await deliveries(second)).delivered === 40, 120_000, 1000);

  const inboxes = await (await fetch(`${ctx.departmentSim}/__received`)).json() as Record<string, { revisions: number[]; duplicates: number; badSignatures: number }>;
  const wrong = Object.entries(inboxes).filter(([, b]) => b.revisions.join() !== `${first},${second}` || b.badSignatures > 0);
  ctx.check('every department received both revisions exactly once, signed', Object.keys(inboxes).length === 40 && wrong.length === 0, wrong.slice(0, 3));
  const payload = await ctx.one('notification', `SELECT payload FROM department_deliveries WHERE department_code = $1 AND revision = $2`, [DOWN, second]);
  ctx.check('the correction carries its reason and what changed', payload.payload.reason === 'Shift 1 normalisation corrected' && Array.isArray(payload.payload.changes?.added), { reason: payload.payload.reason });

  const sample = await ctx.one('scoring', `SELECT n.application_id AS id, to_char(c.dob, 'YYYY-MM-DD') AS dob FROM normalised_scores n
    JOIN normalisation_runs r ON r.id = n.run_id JOIN exam_candidates c USING (application_id) WHERE r.version = $1 LIMIT 1`, [second]);
  const lookup = await ctx.api('GET', `/results/lookup?applicationId=${sample.id}&dob=${sample.dob}`);
  ctx.check('candidates see the correction and its reason, nothing silent', lookup.body.revision === second && lookup.body.history?.length === 2 && lookup.body.history[1].reason === 'Shift 1 normalisation corrected', lookup.body.history);
}
