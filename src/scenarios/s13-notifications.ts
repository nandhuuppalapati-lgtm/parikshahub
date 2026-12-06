import { crashAndRecover } from './chaos';
import type { ScenarioContext } from './context';
import { resetExamData, seedCandidates } from './seed';

// Scenario 13: everyone is notified through an SMS vendor limited to 100/s that silently drops ~2%.
// Every candidate is reached (dropped ones on WhatsApp), nobody gets the same message twice on a
// channel, and the vendor is never pushed past its limit; the sending worker is killed mid-way.

const TOPIC = 'RESULT_REV_1';

export async function scenario13(ctx: ScenarioContext): Promise<void> {
  await resetExamData(ctx);
  const candidates = await seedCandidates(ctx, ctx.size);
  const started = Date.now();
  const campaign = await ctx.admin('POST', '/notifications/campaigns', { topic: TOPIC, text: 'ParikshaHub: results are published. Check yours at the portal.' });
  ctx.check('campaign queued for every candidate', campaign.status === 201 && campaign.body.total === candidates.length, campaign.body.total);
  const again = await ctx.admin('POST', '/notifications/campaigns', { topic: TOPIC, text: 'again' });
  ctx.check('the same campaign cannot be started twice', again.status === 409, again.status);

  // Crash the sender part-way through.
  await ctx.waitFor('sending under way', async () =>
    (await ctx.one('notification', `SELECT COUNT(*)::int AS n FROM messages WHERE status IN ('SENT', 'DELIVERED')`)).n > candidates.length * 0.3, 120_000, 200);
  ctx.check('notification worker crashed mid-run and came back', (await crashAndRecover('notification-worker')) > 0);

  const reached = async () => (await ctx.one('notification', `SELECT COUNT(DISTINCT application_id)::int AS n FROM messages WHERE topic = $1 AND status = 'DELIVERED'`, [TOPIC])).n;
  await ctx.waitFor('every candidate reached', async () => (await reached()) === candidates.length, candidates.length * 10 + 180_000, 2000);
  const seconds = (Date.now() - started) / 1000;

  const [dupes, vendor] = await Promise.all([
    ctx.one('notification', `SELECT COUNT(*)::int AS n FROM (SELECT application_id, channel FROM messages WHERE topic = $1 GROUP BY 1, 2 HAVING COUNT(*) > 1) d`, [TOPIC]),
    fetch(`${ctx.messagingSim}/__summary`).then((r) => r.json()) as Promise<any>,
  ]);
  ctx.check('every candidate reached on at least one channel', vendor.phonesReached === candidates.length, { reached: vendor.phonesReached, candidates: candidates.length });
  ctx.check('nobody got the same message twice on a channel', dupes.n === 0 && vendor.sms.maxDeliveriesPerPhone <= 1 && vendor.whatsapp.maxDeliveriesPerPhone <= 1, { sms: vendor.sms.maxDeliveriesPerPhone, whatsapp: vendor.whatsapp.maxDeliveriesPerPhone });
  ctx.check('silently dropped SMS reached on WhatsApp (and only those)', vendor.sms.dropped > 0 && vendor.whatsapp.accepted === vendor.sms.dropped, { dropped: vendor.sms.dropped, whatsapp: vendor.whatsapp.accepted });
  ctx.check('the vendor\'s 100/s limit was never exceeded', vendor.sms.rejected429 === 0, vendor.sms.rejected429);
  ctx.check('sending took at least audience / 100 seconds (rate respected)', seconds >= candidates.length / 100, { seconds: Math.round(seconds) });
}
