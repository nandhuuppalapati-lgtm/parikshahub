import type { Clock } from '../../../shared/clock';
import { conflict, notFound, unauthorized } from '../../../shared/http/errors';
import { logger } from '../../../shared/logger';
import type { Channel, MessagingVendor } from '../adapters/MessagingVendor';
import type { SendRate } from '../adapters/SendRate';
import type { NotificationRepository, Tx } from '../repositories';

export interface ChannelLimits {
  SMS: number;
  WHATSAPP: number;
}

export interface NotificationOptions {
  perSecond: ChannelLimits; // vendor limits, shared by all workers
  receiptTimeoutMs: number; // SMS without a delivery receipt after this -> WhatsApp
  claimTimeoutMs: number; // a SENDING message older than this belongs to a dead worker
  maxAttempts: number;
  batch: number;
}

/**
 * Reach every candidate at least once, never twice on the same channel:
 *  - one row per (candidate, topic, channel), unique in the database
 *  - our row id is the vendor's idempotency key, so re-sending after a crash delivers nothing twice
 *  - SMS goes at the vendor's rate (100/s); silent drops are found by missing delivery receipts and
 *    reach the candidate on WhatsApp instead (more expensive, so only for those)
 */
export class NotificationService {
  private readonly texts = new Map<string, string>(); // campaign id -> text (tiny cache)

  constructor(
    private readonly repo: NotificationRepository,
    private readonly vendor: MessagingVendor,
    private readonly rate: SendRate,
    private readonly clock: Clock,
    private readonly opts: NotificationOptions,
  ) {}

  async onCandidateConfirmed(tx: Tx, e: { applicationId: string; phone?: string | null }): Promise<void> {
    if (e.phone) await this.repo.upsertContact(tx, e.applicationId, e.phone);
  }

  async createCampaign(topic: string, text: string) {
    try {
      const c = await this.repo.createCampaign(topic, text);
      logger.info('campaign created', { topic, audience: c.total });
      return c;
    } catch (err: any) {
      if (err?.code === 'P2002') throw conflict(`A campaign for ${topic} already exists`);
      throw err;
    }
  }

  /** Worker: claim a batch and send it, each message waiting for a slot under the vendor's rate. */
  async dispatch(channel: Channel): Promise<number> {
    const rows = await this.repo.claim(channel, this.opts.batch, new Date(this.clock.now().getTime() - this.opts.claimTimeoutMs));
    if (rows.length === 0) return 0;
    await this.loadTexts(rows.map((r) => r.campaign_id));
    await Promise.all(rows.map(async (row) => {
      try {
        await this.rate.acquire(channel, this.opts.perSecond[channel]);
        const res = await this.vendor.send(channel, row.phone, this.texts.get(row.campaign_id) ?? '', row.id);
        if ('rateLimited' in res) return this.repo.release(row.id, 'QUEUED');
        await this.repo.markSent(row.id, res.messageId, this.clock.now());
      } catch (err) {
        const giveUp = row.attempts >= this.opts.maxAttempts;
        logger.warn('send failed', { channel, id: row.id, attempt: row.attempts, giveUp, error: String(err) });
        await this.repo.release(row.id, giveUp ? 'FAILED' : 'QUEUED');
      }
    }));
    return rows.length;
  }

  /** Worker: SMS with no receipt in time (silently dropped) or failed -> WhatsApp. */
  async queueFallbacks(): Promise<number> {
    const n = await this.repo.queueFallbacks(new Date(this.clock.now().getTime() - this.opts.receiptTimeoutMs));
    if (n) logger.info('WhatsApp fallback queued', { count: n });
    return n;
  }

  /** Vendor delivery receipt (signed). Unknown ids answer 404 so the vendor retries a bit later. */
  async receipt(rawBody: Buffer, signature: string | undefined): Promise<void> {
    if (!this.vendor.verifyReceipt(rawBody, signature)) throw unauthorized('Invalid receipt signature');
    const { messageId } = JSON.parse(rawBody.toString('utf8')) as { messageId: string };
    if ((await this.repo.markDelivered(messageId, this.clock.now())) === 'unknown') throw notFound('Unknown message');
  }

  stats(topic: string) {
    return this.repo.stats(topic);
  }

  private async loadTexts(ids: string[]): Promise<void> {
    const missing = [...new Set(ids)].filter((id) => !this.texts.has(id));
    if (missing.length) for (const c of await this.repo.campaignTexts(missing)) this.texts.set(c.id, c.text);
  }
}
