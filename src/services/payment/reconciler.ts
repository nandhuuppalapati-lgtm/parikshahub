import type { Clock } from '../../shared/clock';
import { logger } from '../../shared/logger';
import type { PaymentRepository } from './repository';
import type { PaymentService } from './service';

/**
 * Background safety net. Callbacks can be lost, late or wrong, so every few seconds:
 *  - orders still CREATED, or FAILED in the last 24h, after `staleAfterMs`: ask the provider (its status
 *    query is the source of truth; a lying "failed" callback is corrected to PAID here)
 *  - refunds not done yet: (re)try them with their fixed idempotency key
 * Work per tick is capped at `batch` items, so memory and provider load stay bounded.
 */
export class Reconciler {
  private timer?: NodeJS.Timeout;

  constructor(
    private readonly service: PaymentService,
    private readonly repo: PaymentRepository,
    private readonly clock: Clock,
    private readonly intervalMs = 5_000,
    private readonly staleAfterMs = 30_000,
    private readonly batch = 100,
  ) {}

  start(): void {
    const tick = async () => {
      let busy = false;
      try {
        busy = (await this.runOnce()) >= this.batch;
      } catch (err) {
        logger.error('reconciler tick failed', { error: String(err) });
      }
      // A full batch means there is a backlog (e.g. thousands of refunds): go again right away.
      this.timer = setTimeout(tick, busy ? 0 : this.intervalMs);
    };
    this.timer = setTimeout(tick, this.intervalMs);
  }

  stop(): void {
    clearTimeout(this.timer);
  }

  /** Returns the size of the larger of the two batches handled (so the caller can tell a backlog). */
  async runOnce(): Promise<number> {
    const now = this.clock.now();
    const [stale, refunds] = await Promise.all([
      this.repo.unsettled(new Date(now.getTime() - this.staleAfterMs), new Date(now.getTime() - 24 * 3_600_000), this.batch),
      this.repo.pendingRefunds(this.batch),
    ]);
    // Each item is independent, so run them in parallel; one failure doesn't stop the others.
    await Promise.all([
      ...stale.map((o) => this.service.reconcile(o).catch((err) =>
        logger.warn('reconcile failed', { orderId: o.id, error: String(err) }))),
      ...refunds.map((r) => this.service.processRefund(r, now).catch((err) =>
        logger.warn('refund attempt failed, will retry', { orderId: r.orderId, error: String(err) }))),
    ]);
    return Math.max(stale.length, refunds.length);
  }
}
