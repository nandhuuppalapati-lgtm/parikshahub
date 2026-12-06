import type { PrismaClient } from '../../generated/admitcard/client';
import { readSeatAllocated, SEAT_ALLOCATED_V1, SEAT_ALLOCATED_V2 } from '../../shared/contracts/seatAllocated';
import { runOnce } from '../../shared/messaging/inbox';
import type { RabbitBus } from '../../shared/messaging/rabbit';
import type { AdmitCardService } from './domain/AdmitCardService';

const CONFIRMED = 'application.confirmed.v1';
const PHOTO = 'application.photo_updated.v1';

/**
 * Candidate details, photo changes and seats. Each message is applied once (inbox). Both shapes of
 * seat.allocated are read; when both are published side by side the second one finds the same seat
 * and changes nothing.
 */
export async function startConsumers(bus: RabbitBus, db: PrismaClient, service: AdmitCardService): Promise<void> {
  await bus.consume({ queue: 'admitcard.events', bindings: [CONFIRMED, PHOTO, SEAT_ALLOCATED_V1, SEAT_ALLOCATED_V2], prefetch: 20 }, async (msg) => {
    await runOnce(db, 'admitcard.events', msg.messageId, (tx) => {
      switch (msg.type) {
        case CONFIRMED: return service.onCandidateConfirmed(tx, msg.payload);
        case PHOTO: return service.onPhotoUpdated(tx, msg.payload);
        case SEAT_ALLOCATED_V1:
        case SEAT_ALLOCATED_V2: return service.onSeatAllocated(tx, readSeatAllocated(msg.type, msg.payload));
        default: throw new Error(`unexpected event type ${msg.type}`);
      }
    });
  });
}
