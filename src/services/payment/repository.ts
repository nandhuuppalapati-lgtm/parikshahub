import type { OrderStatus } from '../../generated/payment/enums';
import type { PaymentOrder, Prisma, PrismaClient, Refund } from '../../generated/payment/client';

export type Tx = Prisma.TransactionClient;

/** Database access for the payment service. No business rules here. */
export class PaymentRepository {
  constructor(readonly db: PrismaClient) {}

  transaction<T>(fn: (tx: Tx) => Promise<T>): Promise<T> {
    return this.db.$transaction(fn, { timeout: 15_000 });
  }

  /** The order that is still open (CREATED) or already PAID for this purpose+reference, if any. */
  findActive(purpose: string, referenceId: string): Promise<PaymentOrder | null> {
    return this.db.paymentOrder.findFirst({
      where: { purpose, referenceId, status: { in: ['CREATED', 'PAID'] } },
      orderBy: { createdAt: 'desc' },
    });
  }

  findById(id: string): Promise<PaymentOrder | null> {
    return this.db.paymentOrder.findUnique({ where: { id } });
  }

  create(data: { purpose: string; referenceId: string; payerId: string; amountPaise: number; provider: string }): Promise<PaymentOrder> {
    return this.db.paymentOrder.create({ data });
  }

  setProviderOrderId(id: string, providerOrderId: string): Promise<PaymentOrder> {
    return this.db.paymentOrder.update({ where: { id }, data: { providerOrderId } });
  }

  /** Lock the order row for this transaction, so a webhook and the reconciler can't both move it. */
  async lockByProviderOrderId(tx: Tx, providerOrderId: string): Promise<PaymentOrder | null> {
    const rows = await tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM payment_orders WHERE provider_order_id = ${providerOrderId} FOR UPDATE`;
    return rows.length ? tx.paymentOrder.findUnique({ where: { id: rows[0].id } }) : null;
  }

  /** Records a webhook. Returns false if this event id was already processed (duplicate callback). */
  async recordEvent(tx: Tx, eventId: string, orderId: string, status: string): Promise<boolean> {
    const inserted = await tx.$executeRaw`
      INSERT INTO provider_events (event_id, order_id, status) VALUES (${eventId}, ${orderId}, ${status})
      ON CONFLICT DO NOTHING`;
    return inserted === 1;
  }

  async isPaidByAnotherOrder(tx: Tx, order: PaymentOrder): Promise<boolean> {
    const other = await tx.paymentOrder.findFirst({
      where: { purpose: order.purpose, referenceId: order.referenceId, status: 'PAID', id: { not: order.id } },
      select: { id: true },
    });
    return other !== null;
  }

  updateStatus(tx: Tx, id: string, status: OrderStatus, providerPaymentId?: string): Promise<PaymentOrder> {
    return tx.paymentOrder.update({ where: { id }, data: { status, ...(providerPaymentId ? { providerPaymentId } : {}) } });
  }

  /** The order that took the money for this purpose+reference (PAID, or already being refunded). */
  chargedOrder(tx: Tx, purpose: string, referenceId: string): Promise<(PaymentOrder & { refund: Refund | null }) | null> {
    return tx.paymentOrder.findFirst({
      where: { purpose, referenceId, status: { in: ['PAID', 'REFUND_PENDING', 'REFUNDED'] } },
      include: { refund: true },
    });
  }

  createRefund(tx: Tx, orderId: string, amountPaise: number, reason: string): Promise<Refund> {
    return tx.refund.create({ data: { orderId, amountPaise, reason } });
  }

  completeRefund(tx: Tx, refundId: string, providerRef: string, doneAt: Date): Promise<Refund> {
    return tx.refund.update({ where: { id: refundId }, data: { providerRef, doneAt } });
  }

  /**
   * Orders whose outcome we don't trust yet: still CREATED (callback lost or late) or FAILED (a callback
   * may say "failed" while the money was actually taken). Only recent ones (since `since`), older than
   * `before` so normal callbacks get a chance first. Oldest first, at most `limit`.
   */
  unsettled(before: Date, since: Date, limit: number): Promise<PaymentOrder[]> {
    return this.db.paymentOrder.findMany({
      where: { status: { in: ['CREATED', 'FAILED'] }, createdAt: { lt: before, gt: since }, providerOrderId: { not: null } },
      orderBy: { updatedAt: 'asc' },
      take: limit,
    });
  }

  pendingRefunds(limit: number): Promise<(Refund & { order: PaymentOrder })[]> {
    return this.db.refund.findMany({ where: { doneAt: null }, include: { order: true }, orderBy: { createdAt: 'asc' }, take: limit });
  }
}
