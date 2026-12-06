import { signToken } from '../shared/auth/jwt';
import { config } from '../shared/config';
import { demoKey } from '../simulators/scanningHub/demoExam';
import { crashAndRecover } from './chaos';
import type { ScenarioContext } from './context';
import { allocate, resetExamData, seedCandidates } from './seed';

// Scenario 9: 12,000 objections are filed and paid for (with duplicate gateway callbacks); the experts
// uphold some questions and reject others (one decision is submitted three times, two at once), and the
// payment service is killed while refunds are going out. Every upheld objection is refunded exactly
// once, checked against the payment provider's own ledger.

const OBJECTIONS_PER_CANDIDATE = 6;
const QUESTIONS = 20; // objections spread over questions 1..20 of each shift; odd ones get upheld
const PARALLEL = 40;

async function inParallel<T>(items: T[], limit: number, fn: (item: T) => Promise<void>): Promise<void> {
  for (let i = 0; i < items.length; i += limit) await Promise.all(items.slice(i, i + limit).map(fn));
}

export async function scenario9(ctx: ScenarioContext): Promise<void> {
  await resetExamData(ctx);
  await ctx.sim('POST', '/__reset');
  const candidates = await seedCandidates(ctx, Math.ceil(12_000 / OBJECTIONS_PER_CANDIDATE));
  await allocate(ctx);
  await ctx.waitFor('scoring knows every shift', async () =>
    (await ctx.one('scoring', `SELECT COUNT(*)::int AS n FROM exam_candidates WHERE shift IS NOT NULL`)).n === candidates.length, 120_000);
  for (const shift of [1, 2, 3]) await ctx.admin('POST', '/keys', { shift, answers: demoKey(shift, ctx.seed), dropped: [], note: 'provisional key' });

  // Candidates file and pay (test tokens: these candidates were seeded, not registered through OTPs).
  await ctx.sim('POST', '/__faults', { duplicateCallback: true, duplicateDelayMs: 2000 });
  const shiftOf = new Map((await ctx.sql<{ id: string; shift: number }>('scoring', `SELECT application_id AS id, shift FROM exam_candidates`)).map((r) => [r.id, r.shift]));
  const jobs = candidates.flatMap((c, i) => Array.from({ length: OBJECTIONS_PER_CANDIDATE }, (_, k) => ({ c, question: 1 + ((i + k * 3) % QUESTIONS) })));
  let filed = 0;
  await inParallel(jobs, PARALLEL, async ({ c, question }) => {
    const token = signToken({ sub: c.userId, role: 'candidate', ver: 0 }, 3600, Date.now(), config.jwtSecret);
    const r = await ctx.api('POST', '/objections', { token, body: { shift: shiftOf.get(c.applicationId), question, claimedAnswer: 'A', reason: 'The key looks wrong' } });
    if (r.status !== 201 || !r.body.order?.checkoutUrl) return;
    filed++;
    await fetch(`${ctx.paymentSim}${new URL(r.body.order.checkoutUrl).pathname}/pay`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
  });
  ctx.check('12,000 objections filed with a payment order each', filed === jobs.length, { filed, expected: jobs.length });
  await ctx.waitFor('all objections paid', async () =>
    (await ctx.one('scoring', `SELECT COUNT(*)::int AS n FROM objections WHERE status = 'PAID'`)).n === jobs.length, 300_000, 1000);
  // Payment data is not reset between runs: every money check is scoped to this run's objections.
  const objectionIds = (await ctx.sql<{ id: string }>('scoring', `SELECT id FROM objections`)).map((r) => r.id);
  const pay = await ctx.one('payment', `
    SELECT COUNT(DISTINCT o.id)::int AS orders, COUNT(e.event_id)::int AS callbacks
    FROM payment_orders o LEFT JOIN provider_events e ON e.order_id = o.id
    WHERE o.purpose = 'OBJECTION_FEE' AND o.status = 'PAID' AND o.reference_id = ANY($1)`, [objectionIds]);
  ctx.check('one paid order per objection although callbacks came twice', pay.orders === jobs.length && pay.callbacks > pay.orders, pay);

  // Decisions: odd questions upheld, even rejected. Shift 1 / Q1 is submitted three times (two at once).
  const decide = (shift: number, question: number) => ctx.admin('POST', '/objections/decisions', {
    shift, question, outcome: question % 2 ? 'UPHELD' : 'REJECTED', note: question % 2 ? 'Key corrected' : 'Key stands',
  });
  const dup = await Promise.all([decide(1, 1), decide(1, 1)]);
  const decisions: { shift: number; question: number }[] = [];
  for (const shift of [1, 2, 3]) for (let q = 1; q <= QUESTIONS; q++) decisions.push({ shift, question: q });
  await inParallel(decisions, 10, async (d) => { await decide(d.shift, d.question); });
  const third = await decide(1, 1);
  ctx.check('repeated decision accepted without effect', dup.some((d) => d.status === 200) && third.status === 200 && third.body.affected === 0, { first: dup.map((d) => d.status), third: third.body.affected });
  const flip = await ctx.admin('POST', '/objections/decisions', { shift: 1, question: 1, outcome: 'REJECTED', note: 'change of mind' });
  ctx.check('a decision cannot be reversed', flip.status === 409, flip.status);

  const upheldIds = (await ctx.sql<{ id: string }>('scoring', `SELECT id FROM objections WHERE status = 'UPHELD'`)).map((r) => r.id);
  const rejectedIds = (await ctx.sql<{ id: string }>('scoring', `SELECT id FROM objections WHERE status = 'REJECTED'`)).map((r) => r.id);
  const expectedUpheld = jobs.filter((j) => j.question % 2 === 1).length;
  ctx.check('outcomes applied to every paid objection', upheldIds.length === expectedUpheld && rejectedIds.length === jobs.length - expectedUpheld, { upheld: upheldIds.length, rejected: rejectedIds.length });

  // Crash the payment service while refunds are going out.
  const refundsDone = () => ctx.one('payment', `
    SELECT COUNT(*) FILTER (WHERE r.done_at IS NOT NULL)::int AS done, COUNT(*)::int AS total
    FROM refunds r JOIN payment_orders o ON o.id = r.order_id WHERE o.reference_id = ANY($1)`, [objectionIds]);
  await ctx.waitFor('refunds under way', async () => (await refundsDone()).done > 0, 120_000, 100);
  const atKill = await refundsDone();
  const killed = await crashAndRecover('payment');
  ctx.check('payment service crashed mid-refunds and came back', killed > 0 && atKill.done < expectedUpheld, atKill);
  await ctx.waitFor('all refunds done', async () => (await refundsDone()).done === expectedUpheld, 600_000, 2000);

  const [rows, ledger] = await Promise.all([
    refundsDone(),
    ctx.sim('POST', '/v1/ledger', { referenceIds: [...upheldIds, ...rejectedIds] }) as Promise<{ referenceId: string; captures: number; refundedPaise: number; netPaise: number }[]>,
  ]);
  const upheld = new Set(upheldIds);
  const badUpheld = ledger.filter((l) => upheld.has(l.referenceId) && !(l.captures === 1 && l.refundedPaise === 10_000 && l.netPaise === 0)).length;
  const badRejected = ledger.filter((l) => !upheld.has(l.referenceId) && !(l.captures === 1 && l.refundedPaise === 0 && l.netPaise === 10_000)).length;
  ctx.check('exactly one refund record per upheld objection', rows.total === expectedUpheld, rows);
  ctx.check('provider ledger: every upheld objection refunded exactly once (net Rs 0)', badUpheld === 0, { wrong: badUpheld });
  ctx.check('provider ledger: rejected objections kept their fee, nothing refunded', badRejected === 0, { wrong: badRejected });
  const dlq = await ctx.queueDepths(/^payment\..*\.dlq$|^scoring\.payments\.dlq$/);
  ctx.check('nothing dead-lettered', Object.values(dlq).every((n) => n === 0), dlq);
  await ctx.sim('POST', '/__reset');
}
