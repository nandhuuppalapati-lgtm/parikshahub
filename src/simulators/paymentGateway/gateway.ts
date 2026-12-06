import { createHmac, randomUUID } from 'node:crypto';
import { logger } from '../../shared/logger';

// A fake payment provider with switches that inject the failures from the brief.
// State is in memory: restarting the simulator forgets it (fine for a test double).

export interface Faults {
  down: boolean; // every API call returns 503
  payTimeout: boolean; // capture the money, but answer the payer with a 504 after a delay
  dropCallback: boolean; // never send the webhook
  duplicateCallback: boolean; // send the success webhook twice
  duplicateDelayMs: number; // ...the second one this much later
  duplicateSameEventId: boolean; // false = the duplicate has a NEW event id (harder case)
  callbackSaysFailed: boolean; // money captured, but the webhook says "failed"
}

const DEFAULT_FAULTS: Faults = {
  down: false,
  payTimeout: false,
  dropCallback: false,
  duplicateCallback: false,
  duplicateDelayMs: 0,
  duplicateSameEventId: false,
  callbackSaysFailed: false,
};

interface Order {
  id: string;
  merchantOrderId: string;
  referenceId: string;
  amountPaise: number;
  callbackUrl: string;
  status: 'created' | 'captured' | 'failed';
  paymentId?: string;
}

interface RefundRecord {
  id: string;
  paymentId: string;
  amountPaise: number;
}

export class PaymentGatewaySim {
  faults: Faults = { ...DEFAULT_FAULTS };
  private readonly orders = new Map<string, Order>(); // by provider order id
  private readonly byMerchantOrder = new Map<string, string>(); // merchant order id -> provider order id
  private readonly refunds = new Map<string, RefundRecord>(); // by idempotency key
  private readonly refundedByPayment = new Map<string, number>(); // payment id -> refunded paise

  constructor(private readonly webhookSecret: string) {}

  reset(): void {
    this.faults = { ...DEFAULT_FAULTS };
    this.orders.clear();
    this.byMerchantOrder.clear();
    this.refunds.clear();
    this.refundedByPayment.clear();
  }

  /** Idempotent on merchantOrderId, like real providers' receipt/idempotency keys. */
  createOrder(input: { merchantOrderId: string; referenceId: string; amountPaise: number; callbackUrl: string }): Order {
    const existing = this.byMerchantOrder.get(input.merchantOrderId);
    if (existing) return this.orders.get(existing)!;
    const order: Order = { id: `order_${randomUUID()}`, status: 'created', ...input };
    this.orders.set(order.id, order);
    this.byMerchantOrder.set(input.merchantOrderId, order.id);
    return order;
  }

  getOrder(id: string): Order | undefined {
    return this.orders.get(id);
  }

  /** The payer completes checkout. Paying an already captured order changes nothing. */
  pay(id: string, outcome: 'success' | 'failure'): Order | undefined {
    const order = this.orders.get(id);
    if (!order || order.status === 'captured') return order;
    if (outcome === 'success') {
      order.status = 'captured';
      order.paymentId = `pay_${randomUUID()}`;
    } else {
      order.status = 'failed';
    }
    this.scheduleWebhooks(order);
    return order;
  }

  /** Idempotent on idempotencyKey: the same key never refunds twice. */
  refund(input: { paymentId: string; amountPaise: number; idempotencyKey: string }): RefundRecord {
    const existing = this.refunds.get(input.idempotencyKey);
    if (existing) return existing;
    const record: RefundRecord = { id: `rfnd_${randomUUID()}`, paymentId: input.paymentId, amountPaise: input.amountPaise };
    this.refunds.set(input.idempotencyKey, record);
    this.refundedByPayment.set(input.paymentId, (this.refundedByPayment.get(input.paymentId) ?? 0) + input.amountPaise);
    return record;
  }

  /** Money view for invariant checks: how much was really taken from this payer for this reference. */
  ledger(referenceId: string) {
    let capturedPaise = 0;
    let refundedPaise = 0;
    let captures = 0;
    for (const o of this.orders.values()) { // O(orders): test-only endpoint
      if (o.referenceId !== referenceId || o.status !== 'captured') continue;
      captures++;
      capturedPaise += o.amountPaise;
      refundedPaise += this.refundedByPayment.get(o.paymentId!) ?? 0;
    }
    return { referenceId, captures, capturedPaise, refundedPaise, netPaise: capturedPaise - refundedPaise };
  }

  /** Ledger for many references in one pass over the orders: O(orders + references). */
  ledgerMany(referenceIds: string[]) {
    const wanted = new Set(referenceIds);
    const out = new Map<string, { referenceId: string; captures: number; capturedPaise: number; refundedPaise: number; netPaise: number }>();
    for (const id of wanted) out.set(id, { referenceId: id, captures: 0, capturedPaise: 0, refundedPaise: 0, netPaise: 0 });
    for (const o of this.orders.values()) {
      if (o.status !== 'captured' || !wanted.has(o.referenceId)) continue;
      const row = out.get(o.referenceId)!;
      const refunded = this.refundedByPayment.get(o.paymentId!) ?? 0;
      row.captures++;
      row.capturedPaise += o.amountPaise;
      row.refundedPaise += refunded;
      row.netPaise += o.amountPaise - refunded;
    }
    return [...out.values()];
  }

  private scheduleWebhooks(order: Order): void {
    if (this.faults.dropCallback) return;
    const f = this.faults;
    const status = order.status === 'captured' && f.callbackSaysFailed ? 'failed' : order.status;
    const first = { eventId: `evt_${randomUUID()}`, orderId: order.id, paymentId: order.paymentId, status, amountPaise: order.amountPaise };
    void this.deliver(order.callbackUrl, first);
    if (f.duplicateCallback && order.status === 'captured') {
      const second = { ...first, eventId: f.duplicateSameEventId ? first.eventId : `evt_${randomUUID()}` };
      setTimeout(() => void this.deliver(order.callbackUrl, second), f.duplicateDelayMs);
    }
  }

  /** Signed webhook with retries and back-off, like a real provider. */
  private async deliver(url: string, event: object, attempt = 1): Promise<void> {
    const body = JSON.stringify(event);
    const signature = createHmac('sha256', this.webhookSecret).update(body).digest('hex');
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-sim-signature': signature },
        body,
        signal: AbortSignal.timeout(5000),
      });
      if (res.status >= 500) throw new Error(`merchant returned ${res.status}`);
    } catch (err) {
      if (attempt >= 5) {
        logger.warn('webhook given up', { url, error: String(err) });
        return;
      }
      setTimeout(() => void this.deliver(url, event, attempt + 1), 500 * 2 ** attempt);
    }
  }
}
