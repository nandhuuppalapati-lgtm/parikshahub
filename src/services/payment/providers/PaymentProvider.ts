// The only thing the payment service knows about a payment provider.
// Razorpay, Stripe or the simulator each implement this; swapping one is a config change,
// and nothing else in the flow moves.
export type ProviderPaymentStatus = 'created' | 'captured' | 'failed';

export interface ProviderResult {
  providerOrderId: string;
  status: ProviderPaymentStatus;
  providerPaymentId?: string;
  amountPaise?: number;
}

export interface WebhookEvent extends ProviderResult {
  eventId: string; // the provider's id for this notification
}

export interface PaymentProvider {
  readonly name: string;

  /** Must be idempotent on orderId: calling it twice returns the same provider order. */
  createOrder(input: { orderId: string; amountPaise: number; referenceId: string; callbackUrl: string }): Promise<{ providerOrderId: string }>;

  checkoutUrl(providerOrderId: string): string;

  /** Checks the provider's signature over the exact raw bytes received. */
  verifyWebhook(rawBody: Buffer, headers: Record<string, string | string[] | undefined>): boolean;

  parseWebhook(rawBody: Buffer): WebhookEvent;

  /** Ask the provider directly. This is the source of truth when it and a callback disagree. */
  fetchStatus(providerOrderId: string): Promise<ProviderResult>;

  /** Must be idempotent on idempotencyKey: retrying never refunds twice. */
  refund(input: { providerPaymentId: string; amountPaise: number; idempotencyKey: string }): Promise<{ refundId: string }>;
}
