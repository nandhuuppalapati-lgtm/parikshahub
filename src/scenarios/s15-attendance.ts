import { runHub } from '../simulators/scanningHub/hub';
import { demoKey } from '../simulators/scanningHub/demoExam';
import type { ScenarioContext } from './context';
import { allocate, resetExamData, seedCandidates } from './seed';

// Scenario 15: a centre was offline, so attendance arrives hours late and out of order. A candidate
// marked absent has an answer sheet uploaded: it is flagged, not scored. Late marks are applied by the
// time they were MADE, not the time they arrived, and re-sending a batch changes nothing.

const at = (hhmm: string) => `2026-12-20T${hhmm}:00+05:30`;

export async function scenario15(ctx: ScenarioContext): Promise<void> {
  await resetExamData(ctx);
  await seedCandidates(ctx, ctx.size);
  await allocate(ctx);
  await ctx.waitFor('scoring knows every shift', async () =>
    (await ctx.one('scoring', `SELECT COUNT(*)::int AS n FROM exam_candidates WHERE shift IS NOT NULL`)).n === ctx.size, 120_000);
  for (const shift of [1, 2, 3]) await ctx.admin('POST', '/keys', { shift, answers: demoKey(shift, ctx.seed), dropped: [], note: 'final key' });

  const people = await ctx.sql<{ id: string; shift: number }>('scoring', `SELECT application_id AS id, shift FROM exam_candidates ORDER BY application_id LIMIT 4`);
  const [x, z, w, v] = people;
  const token = await ctx.staffToken('centre1');
  const sync = (marks: { who: { id: string; shift: number }; status: 'PRESENT' | 'ABSENT'; time: string }[]) => ctx.api('POST', '/attendance/batch', {
    token,
    body: { centreCode: 'D01C01', marks: marks.map((m) => ({ applicationId: m.who.id, shift: m.who.shift, status: m.status, recordedAt: at(m.time) })) },
  });
  const sheetOf = (id: string) => ctx.one('scoring', `SELECT status, review_reason AS reason FROM sheets WHERE application_id = $1`, [id]);

  // Before any sheet arrives: X absent, Z present at 10:10, V absent at 10:03 ...
  const first = await sync([{ who: x, status: 'ABSENT', time: '10:05' }, { who: z, status: 'PRESENT', time: '10:10' }, { who: v, status: 'ABSENT', time: '10:03' }]);
  // ... then, out of order, an OLDER mark for Z (10:02 absent) arrives late: it must not win.
  const stale = await sync([{ who: z, status: 'ABSENT', time: '10:02' }]);
  ctx.check('an older mark arriving later is ignored', stale.body.changed === 0, stale.body);

  await runHub({ gatewayUrl: ctx.gateway, scoringUrl: ctx.scoringUrl, password: ctx.password, limit: ctx.size, batchSize: 250, breakAfter: 0, duplicate: false, unreadable: 0, corrupt: 0, seed: ctx.seed });
  await ctx.waitFor('every sheet read', async () => (await ctx.one('scoring', `SELECT COUNT(*)::int AS n FROM sheets WHERE status = 'RECEIVED'`)).n === 0, 300_000, 1000);

  const [sx, sz, sv] = await Promise.all([sheetOf(x.id), sheetOf(z.id), sheetOf(v.id)]);
  const xScores = await ctx.one('scoring', `SELECT COUNT(*)::int AS n FROM scores WHERE application_id = $1`, [x.id]);
  ctx.check('sheet of a candidate marked absent is flagged, not scored', sx.status === 'NEEDS_REVIEW' && sx.reason === 'MARKED_ABSENT' && xScores.n === 0, { ...sx, scores: xScores.n });
  ctx.check('candidate whose latest mark is "present" is scored', sz.status === 'SCORED', sz);

  // Hours later the offline centre syncs: W was marked absent (W's sheet is already scored); V's
  // absence was corrected to present at 10:20.
  const late = await sync([{ who: w, status: 'ABSENT', time: '10:01' }, { who: v, status: 'PRESENT', time: '10:20' }]);
  ctx.check('late sync flags an already scored sheet and releases a corrected one', late.body.sheetsFlagged === 1 && late.body.sheetsReleased === 1, late.body);
  await ctx.waitFor('released sheet scored', async () => (await sheetOf(v.id)).status === 'SCORED', 60_000);
  const sw = await sheetOf(w.id);
  ctx.check('the late-absent sheet no longer counts (in review)', sw.status === 'NEEDS_REVIEW' && sw.reason === 'MARKED_ABSENT', sw);
  ctx.check('the corrected candidate is scored after all', (await sheetOf(v.id)).status === 'SCORED' && sv.reason === 'MARKED_ABSENT');

  const again = await sync([{ who: x, status: 'ABSENT', time: '10:05' }, { who: z, status: 'PRESENT', time: '10:10' }, { who: v, status: 'ABSENT', time: '10:03' }]);
  ctx.check('re-sending an old batch changes nothing', again.body.changed === 0 && first.body.changed === 3, { first: first.body.changed, again: again.body.changed });

  // Normalisation waits for the flagged sheets; reviewers confirm both absences (void).
  const waiting = await ctx.admin('POST', '/scores/normalise');
  ctx.check('normalisation waits while absent-flagged sheets are undecided', waiting.body.status === 'WAITING', waiting.body);
  const ids = await ctx.sql<{ id: string }>('scoring', `SELECT id FROM sheets WHERE review_reason = 'MARKED_ABSENT' AND status = 'NEEDS_REVIEW'`);
  for (const s of ids) await ctx.admin('POST', `/scores/review/${s.id}`, { action: 'void' });
  await ctx.waitFor('normalised', async () => ['DONE', 'UNCHANGED'].includes((await ctx.admin('POST', '/scores/normalise')).body.status), 120_000, 2000);
  const merit = await ctx.one('scoring', `
    SELECT COUNT(*)::int AS n, COUNT(*) FILTER (WHERE n.application_id = ANY($1))::int AS absent
    FROM normalised_scores n JOIN normalisation_runs r ON r.id = n.run_id WHERE r.version = (SELECT MAX(version) FROM normalisation_runs)`, [[x.id, w.id]]);
  ctx.check('voided sheets of absent candidates are not in the merit list', merit.absent === 0 && merit.n === ctx.size - 2, merit);
}
