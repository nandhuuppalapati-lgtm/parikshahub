import type { PrismaClient } from '../../generated/allocation/client';
import { runOnce } from '../../shared/messaging/inbox';
import type { RabbitBus } from '../../shared/messaging/rabbit';
import type { AllocationService } from './domain/AllocationService';

/** Keeps our copy of confirmed candidates up to date. Idempotent through the inbox. */
export async function startConsumers(bus: RabbitBus, db: PrismaClient, service: AllocationService): Promise<void> {
  await bus.consume({ queue: 'allocation.candidates', bindings: ['application.confirmed.v1'], prefetch: 50 }, async (msg) => {
    await runOnce(db, 'allocation.candidate', msg.messageId, (tx) => service.onCandidateConfirmed(tx, msg.payload));
  });
}
