import { config } from '../config';
import { AppError } from '../http/errors';
import { currentTraceId } from '../logger';
import type { CircuitBreaker } from '../resilience/circuitBreaker';

// Client for the payment service's internal API, used by every service that charges a fee
// (application fee, objection fee). Infrastructure only: what to charge is decided by the caller.

export type PaymentPurpose = 'APPLICATION_FEE' | 'OBJECTION_FEE';

export interface PaymentOrderView {
  orderId: string;
  status: string;
  amountPaise: number;
  checkoutUrl: string | null;
}

export interface CreateOrder {
  purpose: PaymentPurpose;
  referenceId: string;
  payerId: string;
  amountPaise: number;
}

export interface PaymentClient {
  createOrder(input: CreateOrder): Promise<PaymentOrderView>;
}

/** Calls the payment service with the internal token, through a circuit breaker. */
export class HttpPaymentClient implements PaymentClient {
  constructor(private readonly baseUrl: string, private readonly breaker: CircuitBreaker) {}

  async createOrder(input: CreateOrder): Promise<PaymentOrderView> {
    const res = await this.breaker.exec(async (signal) => {
      const r = await fetch(`${this.baseUrl}/internal/orders`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-internal-token': config.internalToken, 'x-trace-id': currentTraceId() },
        body: JSON.stringify(input),
        signal,
      });
      if (r.status >= 500) throw new AppError(503, 'PAYMENT_UNAVAILABLE', 'Payments are temporarily unavailable, try again shortly');
      return r;
    });
    const body = await res.json();
    // 4xx from the payment service (e.g. 409 already paid) is passed on to the caller as is.
    if (!res.ok) throw new AppError(res.status, body?.error?.code ?? 'PAYMENT_ERROR', body?.error?.message ?? 'Payment failed');
    return body as PaymentOrderView;
  }
}
