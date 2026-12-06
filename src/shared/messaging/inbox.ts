import type { SqlRunner, TransactionalDb } from '../db';
import { logger } from '../logger';

// Idempotent consumer ("inbox").
// The message ID is recorded in processed_messages in the SAME transaction as the work.
// Duplicate delivery -> the insert hits the primary key, nothing happens, we return false.
// Crash mid-work -> the transaction rolls back, the ID is not recorded, redelivery does the work.
//
// Each service's schema has: processed_messages(message_id, consumer, processed_at), pk(message_id, consumer)

export async function runOnce<Tx extends SqlRunner>(
  db: TransactionalDb<Tx>,
  consumer: string,
  messageId: string,
  work: (tx: Tx) => Promise<void>,
): Promise<boolean> {
  return db.$transaction(async (tx) => {
    const inserted = await tx.$executeRaw`
      INSERT INTO processed_messages (message_id, consumer) VALUES (${messageId}, ${consumer})
      ON CONFLICT DO NOTHING`;
    if (inserted === 0) {
      logger.info('duplicate message skipped', { consumer, messageId });
      return false;
    }
    await work(tx);
    return true;
  }, { timeout: 60_000 });
}
