import type { PrismaClient } from '../../generated/scoring/client';
import { readSeatAllocated, SEAT_ALLOCATED_V1, SEAT_ALLOCATED_V2 } from '../../shared/contracts/seatAllocated';
import { runOnce } from '../../shared/messaging/inbox';
import type { RabbitBus } from '../../shared/messaging/rabbit';
import type { ObjectionService } from './domain/ObjectionService';
import type { ScoringService } from './domain/ScoringService';

const CONFIRMED = 'application.confirmed.v1';
const PAID = 'payment.succeeded.v1';

/**
 * Candidates (userId, date of birth, shift) and objection fee payments. Each applied once (inbox).
 * Both shapes of seat.allocated are read (setting the shift twice to the same value is harmless).
 */
export async function startConsumers(bus: RabbitBus, db: PrismaClient, scoring: ScoringService, objections: ObjectionService): Promise<void> {
  await bus.consume({ queue: 'scoring.candidates', bindings: [CONFIRMED, SEAT_ALLOCATED_V1, SEAT_ALLOCATED_V2], prefetch: 50 }, async (msg) => {
    await runOnce(db, 'scoring.candidates', msg.messageId, (tx) =>
      msg.type === CONFIRMED ? scoring.onCandidateConfirmed(tx, msg.payload) : scoring.onSeatAllocated(tx, readSeatAllocated(msg.type, msg.payload)));
  });
  await bus.consume({ queue: 'scoring.payments', bindings: [PAID], prefetch: 50 }, async (msg) => {
    if (msg.payload.purpose !== 'OBJECTION_FEE') return; // application fees belong to the application service
    await runOnce(db, 'scoring.objection-fee', msg.messageId, (tx) => objections.onFeePaid(tx, msg.payload.referenceId));
  });
}
