import type { PaymentOrder, Refund } from '../../generated/payment/client';
import { conflict, notFound, unauthorized } from '../../shared/http/errors';
import { logger } from '../../shared/logger';
import { addToOutbox } from '../../shared/messaging/outbox';
import type { PaymentProvider, ProviderResult } from './providers/PaymentProvider';
import type { PaymentRepository, Tx } from './repository';
import { nextStatus } from './stateMachine';

export const PAYMENT_SUCCEEDED = 'payment.succeeded.v1';
export const PAYMENT_REFUNDED = 'payment.refunded.v1';

export interface CreateOrderInput {
  purpose: string;
  referenceId: string;
  payerId: string;
  amountPaise: number;
}

export interface OrderView {
  orderId: string;
  status: string;
  amountPaise: number;
  checkoutUrl: string | null;
}

export class PaymentService {
  constructor(
    private readonly repo: PaymentRepository,
    private readonly provider: PaymentProvider,
    private readonly callbackUrl: string,
  ) {}

  get providerName(): string {
    return this.provider.name;
  }

  /**
   * Idempotent: a double-click (or a retry after a timeout) returns the same open order.
   * A second order is only possible after the previous one FAILED.
   */
  async createOrder(input: CreateOrderInput): Promise<OrderView> {
    let order = await this.repo.findActive(input.purpose, input.referenceId);
    if (order?.status === 'PAID') throw conflict('Already paid');
    if (!order) {
      try {
        order = await this.repo.create({ ...input, provider: this.provider.name });
      } catch (err: any) {
        // Two requests raced past findActive: the partial unique index let only one insert win.
        if (err?.code !== 'P2002') throw err;
        order = await this.repo.findActive(input.purpose, input.referenceId);
        if (!order) throw err;
      }
    }
    if (!order.providerOrderId) {
      // Safe to repeat: the provider is idempotent on our order id. If the provider is down,
      // the circuit breaker fails fast and the order stays CREATED for the next attempt.
      const { providerOrderId } = await this.provider.createOrder({
        orderId: order.id,
        amountPaise: order.amountPaise,
        referenceId: order.referenceId,
        callbackUrl: this.callbackUrl,
      });
      order = await this.repo.setProviderOrderId(order.id, providerOrderId);
    }
    return this.view(order);
  }

  async getOrder(id: string): Promise<OrderView> {
    const order = await this.repo.findById(id);
    if (!order) throw notFound('Order not found');
    return this.view(order);
  }

  async handleWebhook(rawBody: Buffer, headers: Record<string, string | string[] | undefined>): Promise<void> {
    if (!this.provider.verifyWebhook(rawBody, headers)) throw unauthorized('Invalid webhook signature');
    const event = this.provider.parseWebhook(rawBody);
    await this.applyResult(event, event.eventId);
  }

  /**
   * The single place where a provider result changes an order: used by webhooks AND the reconciler.
   * Runs in one transaction with the order row locked, so concurrent callbacks are serialised,
   * and the status change and its event (outbox) commit together.
   */
  async applyResult(result: ProviderResult, eventId?: string): Promise<void> {
    await this.repo.transaction(async (tx) => {
      const order = await this.repo.lockByProviderOrderId(tx, result.providerOrderId);
      if (!order) throw notFound('Unknown provider order');
      if (eventId && !(await this.repo.recordEvent(tx, eventId, order.id, result.status))) {
        logger.info('duplicate webhook ignored', { orderId: order.id, eventId });
        return;
      }
      // If two different orders for the same reference are captured at the same instant, both may see
      // "no other PAID order". The partial unique index then rejects the second PAID update, this
      // transaction rolls back (event not recorded), the webhook returns 500 and the provider retries;
      // on retry the first order is visible as PAID, so this one becomes REFUND_PENDING.
      const next = nextStatus(order.status, result.status, {
        amountMatches: result.amountPaise === undefined || result.amountPaise === order.amountPaise,
        paidByAnotherOrder: result.status === 'captured' && (await this.repo.isPaidByAnotherOrder(tx, order)),
      });
      if (!next) return;

      const updated = await this.repo.updateStatus(tx, order.id, next, result.providerPaymentId);
      logger.info('payment order moved', { orderId: order.id, from: order.status, to: next });

      if (next === 'PAID') {
        await addToOutbox(tx, PAYMENT_SUCCEEDED, {
          orderId: updated.id,
          purpose: updated.purpose,
          referenceId: updated.referenceId,
          payerId: updated.payerId,
          amountPaise: updated.amountPaise,
        });
      } else if (next === 'REFUND_PENDING') {
        await this.repo.createRefund(tx, order.id, order.amountPaise, 'DUPLICATE_PAYMENT');
      } else if (next === 'AMOUNT_MISMATCH') {
        logger.error('ALERT amount mismatch, needs review', { orderId: order.id, expected: order.amountPaise, got: result.amountPaise });
      }
    });
  }

  /**
   * Another service asks for the fee of a purpose+reference back (e.g. an upheld objection).
   * Runs inside the inbox transaction. At most one refund per order exists (unique order id), so a
   * repeated request does nothing; the reconciler performs it with a fixed idempotency key.
   */
  async requestRefund(tx: Tx, purpose: string, referenceId: string, reason: string): Promise<void> {
    const order = await this.repo.chargedOrder(tx, purpose, referenceId);
    if (!order) throw new Error(`no paid order for ${purpose} ${referenceId}`); // retried, then dead-lettered
    if (order.refund) return;
    await this.repo.createRefund(tx, order.id, order.amountPaise, reason);
    await this.repo.updateStatus(tx, order.id, 'REFUND_PENDING');
  }

  /** Reconciler: ask the provider about an order whose callback never arrived. */
  async reconcile(order: PaymentOrder): Promise<void> {
    if (!order.providerOrderId) return;
    await this.applyResult(await this.provider.fetchStatus(order.providerOrderId));
  }

  /**
   * Refund exactly once: the idempotency key is fixed per order, so retries after a crash
   * or timeout can't refund twice at the provider; doneAt is set in the same transaction as the event.
   */
  async processRefund(refund: Refund & { order: PaymentOrder }, now: Date): Promise<void> {
    if (!refund.order.providerPaymentId) return;
    const { refundId } = await this.provider.refund({
      providerPaymentId: refund.order.providerPaymentId,
      amountPaise: refund.amountPaise,
      idempotencyKey: `refund-${refund.orderId}`,
    });
    await this.repo.transaction(async (tx) => {
      await this.repo.completeRefund(tx, refund.id, refundId, now);
      await this.repo.updateStatus(tx, refund.orderId, 'REFUNDED');
      await addToOutbox(tx, PAYMENT_REFUNDED, {
        orderId: refund.orderId,
        purpose: refund.order.purpose,
        referenceId: refund.order.referenceId,
        amountPaise: refund.amountPaise,
        reason: refund.reason,
      });
    });
    logger.info('refund completed', { orderId: refund.orderId, reason: refund.reason });
  }

  private view(order: PaymentOrder): OrderView {
    return {
      orderId: order.id,
      status: order.status,
      amountPaise: order.amountPaise,
      checkoutUrl: order.providerOrderId && order.status === 'CREATED' ? this.provider.checkoutUrl(order.providerOrderId) : null,
    };
  }
}
