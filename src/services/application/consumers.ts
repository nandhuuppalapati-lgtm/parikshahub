import type { PrismaClient } from '../../generated/application/client';
import { runOnce } from '../../shared/messaging/inbox';
import type { RabbitBus } from '../../shared/messaging/rabbit';
import type { ApplicationService } from './domain/ApplicationService';

/** Events this service reacts to. Each handler is idempotent through the inbox (runOnce). */
export async function startConsumers(bus: RabbitBus, db: PrismaClient, apps: ApplicationService): Promise<void> {
  await bus.consume({ queue: 'application.payment-events', bindings: ['payment.succeeded.v1'], prefetch: 20 }, async (msg) => {
    if (msg.payload.purpose !== 'APPLICATION_FEE') return; // e.g. objection fees belong to someone else
    await runOnce(db, 'application.fee-paid', msg.messageId, (tx) => apps.onFeePaid(tx, msg.payload.referenceId));
  });
}
