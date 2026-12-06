import type { ScenarioContext } from './context';
import { allocate, resetExamData, seedCandidates } from './seed';

// Scenario 5: while the bulk admit card run is still going, a candidate updates their photo.
// Only that candidate's card is regenerated, and it is ready before the bulk run finishes.

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
const MIN_SIZE = 6000; // a bulk run long enough to still be going when the photo arrives

export async function scenario5(ctx: ScenarioContext): Promise<void> {
  await resetExamData(ctx);
  await seedCandidates(ctx, Math.max(ctx.size, MIN_SIZE));
  await allocate(ctx);

  // The candidate whose bulk card is last in line: without priority it would be drawn at the very end.
  await ctx.waitFor('bulk run under way', async () =>
    (await ctx.one('admitcard', `SELECT COUNT(*)::int AS n FROM admit_cards WHERE status = 'READY'`)).n > 50, 120_000, 200);
  const last = await ctx.one('admitcard', `SELECT application_id AS id FROM admit_cards WHERE status = 'QUEUED' ORDER BY created_at DESC LIMIT 1`);
  ctx.check('the candidate\'s bulk card is still waiting', Boolean(last?.id));

  // The event the application service emits after a photo upload (this candidate was seeded directly).
  const photoKey = `photos/${last.id}/scenario5.png`;
  await ctx.putObject(photoKey, PNG, 'image/png');
  await ctx.publish('application.photo_updated.v1', { applicationId: last.id, photoKey, photoVersion: 2 });

  await ctx.waitFor('reissued card ready', async () =>
    (await ctx.one('admitcard', `SELECT COUNT(*)::int AS n FROM admit_cards WHERE application_id = $1 AND version = 2 AND status = 'READY'`, [last.id])).n === 1, 120_000, 200);
  const [bulkLeft, versions, others] = await Promise.all([
    ctx.one('admitcard', `SELECT COUNT(*)::int AS n FROM admit_cards WHERE status = 'QUEUED'`),
    ctx.sql<{ version: number; status: string }>('admitcard', `SELECT version, status FROM admit_cards WHERE application_id = $1 ORDER BY version`, [last.id]),
    ctx.one('admitcard', `SELECT COUNT(*)::int AS n FROM admit_cards WHERE application_id <> $1 AND version > 1`, [last.id]),
  ]);
  ctx.check('reissued card ready while the bulk run is still going', bulkLeft.n > 0, { bulkStillQueued: bulkLeft.n });
  ctx.check('old card superseded, new version current', versions.map((v) => `${v.version}:${v.status}`).join() === '1:SUPERSEDED,2:READY', versions);
  ctx.check('only that candidate regenerated', others.n === 0, others.n);
}
