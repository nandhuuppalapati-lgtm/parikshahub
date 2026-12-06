import { randomUUID } from 'node:crypto';
import type { SqlRunner, TransactionalDb } from '../db';
import { currentTraceId, logger } from '../logger';
import type { EventPublisher } from './rabbit';

// Transactional outbox.
// A service writes its state change AND the event row in the SAME database transaction (addToOutbox),
// so they can never disagree. The relay then copies unsent rows to the broker.
// Crash before commit -> neither exists. Crash after publish but before "sent" -> published twice,
// which consumers handle (inbox). An event is never lost.
//
// Each service's schema has this table:
//   outbox(id text pk, seq bigserial, type text, payload jsonb, trace_id text, created_at, sent_at)

export async function addToOutbox(tx: SqlRunner, type: string, payload: unknown, messageId = randomUUID()): Promise<string> {
  await tx.$executeRaw`
    INSERT INTO outbox (id, type, payload, trace_id)
    VALUES (${messageId}, ${type}, ${JSON.stringify(payload)}::jsonb, ${currentTraceId()})`;
  return messageId;
}

interface OutboxRow {
  id: string;
  type: string;
  payload: unknown;
  trace_id: string;
}

export class OutboxRelay<Tx extends SqlRunner> {
  private running = false;

  constructor(
    private readonly db: TransactionalDb<Tx>,
    private readonly publisher: EventPublisher,
    private readonly batchSize = 200,
    private readonly idleMs = 300,
  ) {}

  start(): void {
    this.running = true;
    void this.loop();
  }

  stop(): void {
    this.running = false;
  }

  /** Publish one batch. Returns how many rows were sent. */
  async drainOnce(): Promise<number> {
    return this.db.$transaction(async (tx) => {
      // SKIP LOCKED: several relay copies can run; each takes different rows, none waits.
      const rows = await tx.$queryRaw<OutboxRow[]>`
        SELECT id, type, payload, trace_id FROM outbox
        WHERE sent_at IS NULL ORDER BY seq LIMIT ${this.batchSize}
        FOR UPDATE SKIP LOCKED`;
      if (rows.length === 0) return 0;
      // Publish the batch in parallel and wait for every broker confirm: O(batch) memory,
      // one round-trip of waiting instead of batchSize round-trips. Channel order is kept.
      await Promise.all(rows.map((r) =>
        this.publisher.publish({ messageId: r.id, type: r.type, payload: r.payload }, r.trace_id)));
      const ids = rows.map((r) => r.id);
      await tx.$executeRaw`UPDATE outbox SET sent_at = now() WHERE id = ANY(${ids})`;
      return rows.length;
    }, { timeout: 30_000 });
  }

  private async loop(): Promise<void> {
    while (this.running) {
      try {
        const sent = await this.drainOnce();
        if (sent < this.batchSize) await sleep(this.idleMs); // full batch -> more waiting, go again now
      } catch (err) {
        logger.error('outbox relay failed, will retry', { error: String(err) });
        await sleep(1000);
      }
    }
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}
