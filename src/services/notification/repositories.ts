import type { Campaign, Prisma, PrismaClient } from '../../generated/notification/client';
import type { Channel } from './adapters/MessagingVendor';

export type Tx = Prisma.TransactionClient;

export interface ClaimedMessage {
  id: string;
  campaign_id: string;
  phone: string;
  attempts: number;
}

/** Database access only, no business rules. */
export class NotificationRepository {
  constructor(readonly db: PrismaClient) {}

  async upsertContact(tx: Tx, applicationId: string, phone: string): Promise<void> {
    await tx.contact.upsert({ where: { applicationId }, create: { applicationId, phone }, update: { phone } });
  }

  /**
   * Creates the campaign and one SMS per contact in a single INSERT ... SELECT (no rows through Node,
   * whatever the audience size). The unique (application, topic, channel) makes a repeat a no-op.
   */
  async createCampaign(topic: string, text: string): Promise<Campaign> {
    return this.db.$transaction(async (tx) => {
      const campaign = await tx.campaign.create({ data: { topic, text, total: 0 } });
      const total = await tx.$executeRaw`
        INSERT INTO messages (id, campaign_id, topic, application_id, channel, phone, status)
        SELECT gen_random_uuid()::text, ${campaign.id}, ${topic}, application_id, 'SMS', phone, 'QUEUED' FROM contacts
        ON CONFLICT DO NOTHING`;
      return tx.campaign.update({ where: { id: campaign.id }, data: { total } });
    }, { timeout: 120_000 });
  }

  campaignTexts(ids: string[]): Promise<{ id: string; text: string }[]> {
    return this.db.campaign.findMany({ where: { id: { in: ids } }, select: { id: true, text: true } });
  }

  /**
   * Claims up to `limit` messages to send: QUEUED ones, plus SENDING ones whose worker died
   * (claimed before `staleBefore`). SKIP LOCKED lets several workers claim different rows at once.
   */
  claim(channel: Channel, limit: number, staleBefore: Date): Promise<ClaimedMessage[]> {
    return this.db.$queryRaw<ClaimedMessage[]>`
      UPDATE messages SET status = 'SENDING', claimed_at = now(), attempts = attempts + 1
      WHERE id IN (
        SELECT id FROM messages
        WHERE channel = ${channel}::"Channel" AND (status = 'QUEUED' OR (status = 'SENDING' AND claimed_at < ${staleBefore}))
        ORDER BY created_at LIMIT ${limit} FOR UPDATE SKIP LOCKED)
      RETURNING id, campaign_id, phone, attempts`;
  }

  async markSent(id: string, vendorMessageId: string, at: Date): Promise<void> {
    await this.db.message.updateMany({ where: { id, status: 'SENDING' }, data: { status: 'SENT', vendorMessageId, sentAt: at } });
  }

  async release(id: string, status: 'QUEUED' | 'FAILED'): Promise<void> {
    await this.db.message.updateMany({ where: { id, status: 'SENDING' }, data: { status } });
  }

  /** 'updated' | 'already' (repeated receipt) | 'unknown' (we haven't stored the vendor id yet). */
  async markDelivered(vendorMessageId: string, at: Date): Promise<'updated' | 'already' | 'unknown'> {
    const { count } = await this.db.message.updateMany({
      where: { vendorMessageId, status: { in: ['SENT', 'SENDING'] } }, data: { status: 'DELIVERED', deliveredAt: at },
    });
    if (count === 1) return 'updated';
    return (await this.db.message.findUnique({ where: { vendorMessageId }, select: { id: true } })) ? 'already' : 'unknown';
  }

  /**
   * Fallback: every SMS with no delivery receipt by `before` (or that failed) gets a WhatsApp message.
   * One INSERT ... SELECT; the unique constraint guarantees at most one WhatsApp per candidate and topic.
   */
  queueFallbacks(before: Date): Promise<number> {
    return this.db.$executeRaw`
      INSERT INTO messages (id, campaign_id, topic, application_id, channel, phone, status)
      SELECT gen_random_uuid()::text, m.campaign_id, m.topic, m.application_id, 'WHATSAPP', m.phone, 'QUEUED'
      FROM messages m
      WHERE m.channel = 'SMS' AND ((m.status = 'SENT' AND m.sent_at < ${before}) OR m.status = 'FAILED')
        AND NOT EXISTS (SELECT 1 FROM messages w WHERE w.application_id = m.application_id AND w.topic = m.topic AND w.channel = 'WHATSAPP')
      ON CONFLICT DO NOTHING`;
  }

  async stats(topic: string) {
    const [byChannel, reached, campaign] = await Promise.all([
      this.db.message.groupBy({ by: ['channel', 'status'], where: { topic }, _count: { _all: true } }),
      this.db.$queryRaw<{ n: number }[]>`SELECT COUNT(DISTINCT application_id)::int AS n FROM messages WHERE topic = ${topic} AND status = 'DELIVERED'`,
      this.db.campaign.findUnique({ where: { topic } }),
    ]);
    return {
      topic,
      audience: campaign?.total ?? 0,
      reached: reached[0]?.n ?? 0,
      messages: byChannel.map((g) => ({ channel: g.channel, status: g.status, count: g._count._all })),
    };
  }
}
