import { createHmac } from 'node:crypto';
import { safeEqual } from '../../../shared/http/internalAuth';
import type { CircuitBreaker } from '../../../shared/resilience/circuitBreaker';
import type { PaymentProvider, ProviderResult, WebhookEvent } from './PaymentProvider';

/** Talks to our payment gateway simulator over HTTP, the same way a real provider SDK would. */
export class SimulatorProvider implements PaymentProvider {
  readonly name = 'simulator';

  constructor(
    private readonly baseUrl: string, // API address, as this service reaches it (internal network)
    private readonly publicUrl: string, // checkout address, as the candidate's browser reaches it
    private readonly webhookSecret: string,
    private readonly breaker: CircuitBreaker,
  ) {}

  async createOrder(input: { orderId: string; amountPaise: number; referenceId: string; callbackUrl: string }) {
    const body = await this.call('/v1/orders', {
      merchantOrderId: input.orderId,
      amountPaise: input.amountPaise,
      referenceId: input.referenceId,
      callbackUrl: input.callbackUrl,
    });
    return { providerOrderId: String(body.id) };
  }

  checkoutUrl(providerOrderId: string): string {
    return `${this.publicUrl}/checkout/${providerOrderId}`;
  }

  verifyWebhook(rawBody: Buffer, headers: Record<string, string | string[] | undefined>): boolean {
    const sig = headers['x-sim-signature'];
    if (typeof sig !== 'string') return false;
    const expected = createHmac('sha256', this.webhookSecret).update(rawBody).digest('hex');
    return safeEqual(sig, expected);
  }

  parseWebhook(rawBody: Buffer): WebhookEvent {
    const e = JSON.parse(rawBody.toString('utf8'));
    return {
      eventId: String(e.eventId),
      providerOrderId: String(e.orderId),
      status: e.status === 'captured' ? 'captured' : 'failed',
      providerPaymentId: e.paymentId ?? undefined,
      amountPaise: e.amountPaise,
    };
  }

  async fetchStatus(providerOrderId: string): Promise<ProviderResult> {
    const body = await this.call(`/v1/orders/${encodeURIComponent(providerOrderId)}`);
    return {
      providerOrderId,
      status: body.status,
      providerPaymentId: body.paymentId ?? undefined,
      amountPaise: body.amountPaise,
    };
  }

  async refund(input: { providerPaymentId: string; amountPaise: number; idempotencyKey: string }) {
    const body = await this.call('/v1/refunds', {
      paymentId: input.providerPaymentId,
      amountPaise: input.amountPaise,
      idempotencyKey: input.idempotencyKey,
    });
    return { refundId: String(body.id) };
  }

  /** Every call goes through the circuit breaker with a timeout. 5xx/network errors count as failures. */
  private async call(path: string, json?: unknown): Promise<any> {
    const res = await this.breaker.exec(async (signal) => {
      const r = await fetch(`${this.baseUrl}${path}`, {
        method: json === undefined ? 'GET' : 'POST',
        headers: { 'content-type': 'application/json' },
        body: json === undefined ? undefined : JSON.stringify(json),
        signal,
      });
      if (r.status >= 500) throw new Error(`payment provider returned ${r.status}`);
      return r;
    });
    if (!res.ok) throw new Error(`payment provider rejected ${path}: ${res.status}`);
    return res.json();
  }
}
