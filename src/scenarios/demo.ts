// Demo data for a fresh public deployment, so every role has something to see:
//   docker compose run --rm tools node --import tsx src/scenarios/demo.ts
// Run once on an empty system: it resets exam data (candidates, seats, cards, sheets, scores).
//
// Leaves: a demo candidate (phone 9000000001, OTP shown on screen) with a confirmed application, an
// admit card and a published result; 2,000 more candidates through the whole cycle; 30 paid
// objections on one question waiting for the experts' decision.
import { signToken } from '../shared/auth/jwt';
import { config } from '../shared/config';
import { demoKey, demoSheet } from '../simulators/scanningHub/demoExam';
import { runHub } from '../simulators/scanningHub/hub';
import { ScenarioContext } from './context';
import { allocate, resetExamData, seedCandidates } from './seed';

const PHONE = '9000000001';
const EMAIL = 'demo.candidate@example.com';
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const SIZE = 2000;

async function demoCandidate(ctx: ScenarioContext): Promise<string> {
  const start = await ctx.api('POST', '/auth/register/start', { body: { phone: PHONE, email: EMAIL } });
  if (start.status === 409) throw new Error('The demo candidate already exists: this script is for a fresh deployment');
  const reg = await ctx.api('POST', '/auth/register/verify', {
    body: { phone: PHONE, email: EMAIL, phoneOtp: await ctx.otp(PHONE, 'REGISTER'), emailOtp: await ctx.otp(EMAIL, 'REGISTER') },
  });
  const token = reg.body.token as string;
  await ctx.api('PUT', '/applications/me', { token, body: { name: 'Demo Candidate', dob: '2000-01-15', districts: [1, 2, 3] } });
  await ctx.api('PUT', '/applications/me/photo', { token, raw: PNG, contentType: 'image/png' });
  const app = await ctx.api('POST', '/applications/me/submit', { token });
  const order = await ctx.api('POST', '/applications/me/pay', { token });
  await fetch(`${ctx.paymentSim}${new URL(order.body.checkoutUrl).pathname}/pay`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
  await ctx.waitFor('demo candidate confirmed', async () => (await ctx.api('GET', '/applications/me', { token })).body.status === 'CONFIRMED', 60_000);
  return app.body.id as string;
}

async function main() {
  const ctx = new ScenarioContext('demo', SIZE);
  const step = (s: string) => console.log(`- ${s}`);

  await resetExamData(ctx);
  await ctx.sim('POST', '/__reset');
  const demoId = await demoCandidate(ctx);
  step(`demo candidate ${demoId} registered, paid, confirmed`);
  await seedCandidates(ctx, SIZE);
  await ctx.waitFor('allocation knows every candidate', async () =>
    (await ctx.one('allocation', `SELECT COUNT(*)::int AS n FROM candidates`)).n === SIZE + 1, 120_000);
  const run = await allocate(ctx);
  step(`seats allocated: ${run.allocated}`);
  await ctx.waitFor('admit cards ready', async () =>
    (await ctx.one('admitcard', `SELECT COUNT(*)::int AS n FROM admit_cards WHERE status = 'READY'`)).n === SIZE + 1, 600_000, 2000);
  step('admit cards ready');
  await ctx.waitFor('scoring knows every shift', async () =>
    (await ctx.one('scoring', `SELECT COUNT(*)::int AS n FROM exam_candidates WHERE shift IS NOT NULL`)).n === SIZE + 1, 120_000);

  await runHub({ gatewayUrl: ctx.gateway, scoringUrl: ctx.scoringUrl, password: ctx.password, limit: SIZE + 1, batchSize: 250, breakAfter: 0, duplicate: false, unreadable: 0.02, corrupt: 0, seed: ctx.seed });
  for (const shift of [1, 2, 3]) await ctx.admin('POST', '/keys', { shift, answers: demoKey(shift, ctx.seed), dropped: [], note: 'Provisional key' });
  await ctx.waitFor('sheets read and scored', async () =>
    (await ctx.one('scoring', `SELECT COUNT(*)::int AS n FROM sheets WHERE status IN ('RECEIVED', 'READ')`)).n === 0, 300_000, 2000);
  for (const item of (await ctx.admin('GET', '/scores/review?limit=10000')).body as { id: string }[]) {
    const applicationId = item.id.replace(/^SH-/, '');
    const { shift } = await ctx.one('scoring', `SELECT shift FROM exam_candidates WHERE application_id = $1`, [applicationId]);
    await ctx.admin('POST', `/scores/review/${item.id}`, { applicationId, shift, responses: demoSheet(applicationId, shift, true, ctx.seed).responses });
  }
  step('answer sheets uploaded, scored, unreadable ones reviewed');

  await ctx.waitFor('normalised', async () => ['DONE', 'UNCHANGED'].includes((await ctx.admin('POST', '/scores/normalise')).body.status), 180_000, 2000);
  const { v: version } = await ctx.one('scoring', `SELECT MAX(version)::int AS v FROM normalisation_runs`);
  await ctx.waitFor('results prepared', async () => (await ctx.admin('GET', '/results/status')).body.prepared?.[String(version)] !== undefined, 120_000);
  await ctx.admin('POST', '/results/publications', { revision: version, publishAt: new Date().toISOString() });
  step(`results published (revision ${version})`);

  // 30 paid objections on question 5 of shift 1, left for the experts to decide in the control room.
  const objectors = await ctx.sql<{ id: string; user: string }>('scoring', `SELECT application_id AS id, user_id AS user FROM exam_candidates WHERE shift = 1 AND user_id IS NOT NULL AND application_id <> $1 ORDER BY application_id LIMIT 30`, [demoId]);
  for (const o of objectors) {
    const token = signToken({ sub: o.user, role: 'candidate', ver: 0 }, 600, Date.now(), config.jwtSecret);
    const r = await ctx.api('POST', '/objections', { token, body: { shift: 1, question: 5, claimedAnswer: 'B', reason: 'Two options are correct' } });
    if (r.body.order?.checkoutUrl) await fetch(`${ctx.paymentSim}${new URL(r.body.order.checkoutUrl).pathname}/pay`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
  }
  step('30 objections filed and paid (shift 1, question 5), waiting for a decision');

  console.log(`\nDemo ready. Logins (password Demo@12345 for staff):
  candidate  phone ${PHONE} (Log in; the OTP is shown on screen)
  admin      admin      exam centre  centre1      scanning hub  hub1`);
  await ctx.close();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
