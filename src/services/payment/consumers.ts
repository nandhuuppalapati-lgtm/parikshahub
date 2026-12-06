import type { PrismaClient } from '../../generated/payment/client';
import { runOnce } from '../../shared/messaging/inbox';
import type { RabbitBus } from '../../shared/messaging/rabbit';
import type { PaymentService } from './service';

/** Refund requests from other services (upheld objections). Applied once per message (inbox). */
export async function startConsumers(bus: RabbitBus, db: PrismaClient, service: PaymentService): Promise<void> {
  await bus.consume({ queue: 'payment.refund-requests', bindings: ['objection.upheld.v1'], prefetch: 50 }, async (msg) => {
    const { purpose, referenceId, reason } = msg.payload as { purpose: string; referenceId: string; reason: string };
    await runOnce(db, 'payment.refund-request', msg.messageId, (tx) => service.requestRefund(tx, purpose, referenceId, reason));
  });
}
