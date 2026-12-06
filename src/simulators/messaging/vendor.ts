import { createHash, createHmac, randomUUID } from 'node:crypto';
import { logger } from '../../shared/logger';

// SMS and WhatsApp vendors with the behaviour from the brief:
//  - SMS accepts at most `smsPerSecond` messages per clock second (429 beyond that)
//  - SMS silently drops `dropRate` of messages: accepted (200, message id) but never delivered
//  - WhatsApp is reliable, but its delivery receipts arrive late
// Both are idempotent on the sender's clientRef, like real vendors' reference ids: sending the same
// clientRef again returns the same message id and delivers nothing new.

export type Channel = 'SMS' | 'WHATSAPP';

export interface VendorConfig {
  smsPerSecond: number;
  dropRate: number;
  smsReceiptDelayMs: number;
  whatsappReceiptDelayMs: number;
}

const DEFAULTS: VendorConfig = { smsPerSecond: 100, dropRate: 0.02, smsReceiptDelayMs: 500, whatsappReceiptDelayMs: 5000 };

interface Sent {
  messageId: string;
  channel: Channel;
  phone: string;
  dropped: boolean;
}

export class MessagingSim {
  config: VendorConfig = { ...DEFAULTS };
  private readonly byRef = new Map<string, Sent>();
  private readonly perSecond = new Map<number, number>(); // epoch second -> SMS accepted
  private readonly delivered = new Map<Channel, Map<string, number>>([['SMS', new Map()], ['WHATSAPP', new Map()]]);
  private rejected = 0;

  constructor(private readonly receiptUrl: (channel: Channel) => string, private readonly secret: string) {}

  reset(): void {
    this.config = { ...DEFAULTS };
    this.byRef.clear();
    this.perSecond.clear();
    for (const m of this.delivered.values()) m.clear();
    this.rejected = 0;
  }

  /** Returns the vendor message id, or null when the SMS rate limit is exceeded (HTTP 429). */
  send(channel: Channel, phone: string, clientRef: string): string | null {
    const existing = this.byRef.get(clientRef);
    if (existing) return existing.messageId; // idempotent: no second message

    if (channel === 'SMS') {
      const second = Math.floor(Date.now() / 1000);
      const used = this.perSecond.get(second) ?? 0;
      if (used >= this.config.smsPerSecond) {
        this.rejected++;
        return null;
      }
      this.perSecond.set(second, used + 1);
      this.perSecond.delete(second - 5); // keep the map small
    }
    // Deterministic "silent drop" from the reference, so runs are repeatable.
    const dropped = channel === 'SMS' && createHash('sha256').update(clientRef).digest().readUInt32LE(0) / 0xffffffff < this.config.dropRate;
    const sent: Sent = { messageId: `${channel.toLowerCase()}_${randomUUID()}`, channel, phone, dropped };
    this.byRef.set(clientRef, sent);
    if (!dropped) {
      const delay = channel === 'SMS' ? this.config.smsReceiptDelayMs : this.config.whatsappReceiptDelayMs;
      setTimeout(() => this.deliver(sent), delay);
    }
    return sent.messageId;
  }

  summary() {
    const per = (channel: Channel) => {
      const all = [...this.byRef.values()].filter((s) => s.channel === channel);
      const counts = [...this.delivered.get(channel)!.values()];
      return {
        accepted: all.length,
        dropped: all.filter((s) => s.dropped).length,
        deliveredPhones: counts.length,
        maxDeliveriesPerPhone: counts.reduce((m, n) => Math.max(m, n), 0),
      };
    };
    const reached = new Set([...this.delivered.get('SMS')!.keys(), ...this.delivered.get('WHATSAPP')!.keys()]);
    return { sms: { ...per('SMS'), rejected429: this.rejected }, whatsapp: per('WHATSAPP'), phonesReached: reached.size };
  }

  private deliver(sent: Sent): void {
    const counts = this.delivered.get(sent.channel)!;
    counts.set(sent.phone, (counts.get(sent.phone) ?? 0) + 1);
    void this.receipt(sent, 1);
  }

  /** Signed delivery receipt with retries (the receiver may not know the message id yet). */
  private async receipt(sent: Sent, attempt: number): Promise<void> {
    const body = JSON.stringify({ messageId: sent.messageId, status: 'delivered' });
    const signature = createHmac('sha256', this.secret).update(body).digest('hex');
    try {
      const res = await fetch(this.receiptUrl(sent.channel), {
        method: 'POST', headers: { 'content-type': 'application/json', 'x-sim-signature': signature }, body,
        signal: AbortSignal.timeout(5000),
      });
      if (!res.ok) throw new Error(`receiver returned ${res.status}`);
    } catch (err) {
      if (attempt >= 12) {
        logger.warn('receipt given up', { messageId: sent.messageId, error: String(err) });
        return;
      }
      // Like real vendors: retry often (back-off capped at 3 s) for about half a minute.
      setTimeout(() => void this.receipt(sent, attempt + 1), Math.min(500 * 2 ** attempt, 3000));
    }
  }
}
