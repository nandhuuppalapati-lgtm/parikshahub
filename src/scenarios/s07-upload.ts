import { runHub, type HubResult } from '../simulators/scanningHub/hub';
import type { ScenarioContext } from './context';
import { allocate, resetExamData, seedCandidates } from './seed';

// Scenario 7: a hub's upload breaks part-way and must resume; another upload sends the same batch
// twice. No sheet is lost and none is stored twice. (Also covers unreadable sheets going to people
// and corrupt images being dead-lettered without blocking the rest: scenarios 8 and 16.)

/** Seeds, allocates (so scoring knows each candidate's shift) and runs the hub. */
export async function examWithUploads(ctx: ScenarioContext, opts: { breakAfter: number; duplicate: boolean; unreadable: number; corrupt: number }): Promise<HubResult> {
  await resetExamData(ctx);
  await seedCandidates(ctx, ctx.size);
  await allocate(ctx);
  await ctx.waitFor('scoring knows every shift', async () =>
    (await ctx.one('scoring', `SELECT COUNT(*)::int AS n FROM exam_candidates WHERE shift IS NOT NULL`)).n === ctx.size, 120_000);
  const hub = await runHub({
    gatewayUrl: ctx.gateway, scoringUrl: ctx.scoringUrl, password: ctx.password, limit: ctx.size,
    batchSize: 250, seed: ctx.seed, ...opts,
  });
  await ctx.waitFor('every sheet read', async () =>
    (await ctx.one('scoring', `SELECT COUNT(*)::int AS n FROM sheets WHERE status = 'RECEIVED'`)).n === 0, 300_000, 1000);
  return hub;
}

export async function scenario7(ctx: ScenarioContext): Promise<void> {
  const hub = await examWithUploads(ctx, { breakAfter: 120, duplicate: true, unreadable: 0.02, corrupt: 3 });
  ctx.check('upload broke and resumed', hub.resumedBatches === 1);

  const [sheets, batches, review] = await Promise.all([
    ctx.one('scoring', `SELECT COUNT(*)::int AS n FROM sheets`),
    ctx.sql('scoring', `SELECT b.id, b.expected, COUNT(s.id)::int AS received FROM upload_batches b LEFT JOIN sheets s ON s.batch_id = b.id GROUP BY b.id, b.expected`),
    ctx.sql<{ reason: string; n: number }>('scoring', `SELECT review_reason AS reason, COUNT(*)::int AS n FROM sheets WHERE status = 'NEEDS_REVIEW' GROUP BY review_reason`),
  ]);
  ctx.check('no sheet lost: one row per candidate', sheets.n === ctx.size, sheets.n);
  ctx.check('every batch complete after resuming', batches.every((b: any) => b.received === b.expected), batches.filter((b: any) => b.received !== b.expected));
  ctx.check('duplicate batch stored nothing new', hub.duplicates === hub.duplicateBatchSize && hub.stored === ctx.size, { stored: hub.stored, duplicates: hub.duplicates });

  const reasons = Object.fromEntries(review.map((r) => [r.reason, r.n])) as Record<string, number>;
  ctx.check('unreadable sheets went to people', (reasons.UNREADABLE ?? 0) === hub.unreadable, { expected: hub.unreadable, got: reasons.UNREADABLE ?? 0 });
  ctx.check('corrupt images dead-lettered and moved to review', (reasons.CORRUPT_IMAGE ?? 0) === hub.corrupt, { expected: hub.corrupt, got: reasons.CORRUPT_IMAGE ?? 0 });
  const dlq = await ctx.queueDepths(/^scoring\.sheets\.dlq$/);
  ctx.check('corrupt images in the dead-letter queue, nothing else', (dlq['scoring.sheets.dlq'] ?? 0) === hub.corrupt, dlq);
}
