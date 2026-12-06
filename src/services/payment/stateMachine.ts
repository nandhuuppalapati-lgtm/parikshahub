import type { OrderStatus } from '../../generated/payment/enums';
import type { ProviderPaymentStatus } from './providers/PaymentProvider';

/**
 * The whole payment state machine as one pure function (no DB, no HTTP), so it is easy to test.
 * Returns the next status, or null when the result changes nothing.
 *
 *   CREATED --captured--> PAID
 *   CREATED --failed----> FAILED --captured (late success)--> PAID
 *   captured, but this purpose/reference is already PAID by another order -> REFUND_PENDING
 *   captured with a different amount than ordered -> AMOUNT_MISMATCH (a human checks)
 *   PAID --failed--> (ignored: a capture is never undone by a later "failed")
 */
export function nextStatus(
  current: OrderStatus,
  result: ProviderPaymentStatus,
  ctx: { amountMatches: boolean; paidByAnotherOrder: boolean },
): OrderStatus | null {
  if (result === 'created') return null;
  if (result === 'failed') return current === 'CREATED' ? 'FAILED' : null;
  // captured: only an order that hasn't been settled yet can move
  if (current !== 'CREATED' && current !== 'FAILED') return null;
  if (!ctx.amountMatches) return 'AMOUNT_MISMATCH';
  return ctx.paidByAnotherOrder ? 'REFUND_PENDING' : 'PAID';
}
