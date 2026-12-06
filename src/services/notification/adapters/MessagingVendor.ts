import { createHmac } from 'node:crypto';
import { safeEqual } from '../../../shared/http/internalAuth';
import type { CircuitBreaker } from '../../../shared/resilience/circuitBreaker';

export type Channel = 'SMS' | 'WHATSAPP';

export type SendResult = { messageId: string } | { rateLimited: true };

/** An SMS/WhatsApp vendor. A real one (e.g. an SMS gateway's SDK) is another implementation. */
export interface MessagingVendor {
  /** Must be idempotent on clientRef: sending the same ref twice delivers once. */
  send(channel: Channel, to: string, text: string, clientRef: string): Promise<SendResult>;
  verifyReceipt(rawBody: Buffer, signature: string | undefined): boolean;
}

export class SimulatedMessagingVendor implements MessagingVendor {
  constructor(private readonly baseUrl: string, private readonly secret: string, private readonly breaker: CircuitBreaker) {}

  async send(channel: Channel, to: string, text: string, clientRef: string): Promise<SendResult> {
    return this.breaker.exec(async (signal) => {
      const res = await fetch(`${this.baseUrl}/${channel === 'SMS' ? 'sms' : 'whatsapp'}/send`, {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ to, text, clientRef }), signal,
      });
      if (res.status === 429) return { rateLimited: true } as const;
      if (!res.ok) throw new Error(`vendor returned ${res.status}`);
      return { messageId: String(((await res.json()) as { messageId: string }).messageId) };
    });
  }

  verifyReceipt(rawBody: Buffer, signature: string | undefined): boolean {
    if (!signature) return false;
    return safeEqual(signature, createHmac('sha256', this.secret).update(rawBody).digest('hex'));
  }
}
