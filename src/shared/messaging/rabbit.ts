import amqp, { type Channel, type ChannelModel, type ConfirmChannel, type ConsumeMessage } from 'amqplib';
import { config } from '../config';
import { currentTraceId, logger, withTrace } from '../logger';

// Topology
//  - "events" topic exchange carries everything: domain events ("payment.succeeded.v1") and job requests
//    ("admitcard.generate.urgent.v1"), always published from a service's outbox. The version is part of
//    the type, so old and new shapes can flow side by side. Each consumer/worker type has its own queue.
//  - Every queue Q also gets Q.retry (waits, then dead-letters back to Q) and Q.dlq (gave up, needs a human).
export const EVENTS_EXCHANGE = 'events';

export interface Message<T = unknown> {
  messageId: string; // unique per event/job; consumers use it to drop duplicates
  type: string; // e.g. "seat.allocated.v1"
  payload: T;
}

export interface EventPublisher {
  publish(msg: Message, traceId?: string): Promise<void>;
}

export interface Delivery<T = any> extends Message<T> {
  attempt: number;
}

export type Handler = (msg: Delivery) => Promise<void>;

export interface ConsumeOptions {
  queue: string;
  bindings?: string[]; // event types to receive from the events exchange
  prefetch?: number; // max unacked messages this consumer holds at once
}

export class RabbitBus implements EventPublisher {
  private conn?: ChannelModel;
  private confirmCh?: ConfirmChannel;
  private readonly declared = new Set<string>(); // queues already declared by this process

  async connect(): Promise<void> {
    if (this.conn) return;
    for (let attempt = 1; ; attempt++) {
      try {
        this.conn = await amqp.connect(config.rabbitUrl);
        break;
      } catch (err) {
        if (attempt >= 30) throw err;
        logger.warn('broker not ready, retrying', { attempt });
        await new Promise((r) => setTimeout(r, 2000));
      }
    }
    // If the broker connection drops, unacked messages go back to their queues. Exit and let
    // Docker restart us with a fresh connection instead of running half-connected.
    this.conn.on('close', () => {
      logger.error('broker connection closed, exiting');
      process.exit(1);
    });
    this.confirmCh = await this.conn.createConfirmChannel();
    await this.confirmCh.assertExchange(EVENTS_EXCHANGE, 'topic', { durable: true });
  }

  async close(): Promise<void> {
    this.conn?.removeAllListeners('close');
    await this.conn?.close();
  }

  /** Publish an event; resolves only after the broker confirms it is stored. */
  async publish(msg: Message, traceId = currentTraceId()): Promise<void> {
    const ch = this.channel();
    await new Promise<void>((resolve, reject) => {
      ch.publish(EVENTS_EXCHANGE, msg.type, Buffer.from(JSON.stringify(msg.payload)), {
        persistent: true,
        messageId: msg.messageId,
        type: msg.type,
        contentType: 'application/json',
        headers: { 'x-trace-id': traceId },
      }, (err) => (err ? reject(err) : resolve()));
    });
  }

  /**
   * Consume with three rules:
   *  1. ack only AFTER the handler finished: a crash before ack means the broker redelivers
   *  2. handlers must be idempotent, because redelivery means duplicates
   *  3. a message that keeps failing goes to Q.dlq after maxAttempts, so it never blocks the queue
   */
  async consume(opts: ConsumeOptions, handler: Handler): Promise<void> {
    if (!this.conn) throw new Error('connect() first');
    const ch = await this.conn.createConfirmChannel();
    await this.declare(ch, opts.queue);
    await Promise.all((opts.bindings ?? []).map((key) => ch.bindQueue(opts.queue, EVENTS_EXCHANGE, key)));
    await ch.prefetch(opts.prefetch ?? 10);

    await ch.consume(opts.queue, (raw: ConsumeMessage | null) => {
      if (raw) void this.handle(ch, opts.queue, raw, handler);
    }, { noAck: false });
    logger.info('consuming', { queue: opts.queue, bindings: opts.bindings, prefetch: opts.prefetch ?? 10 });
  }

  private async handle(ch: ConfirmChannel, queue: string, raw: ConsumeMessage, handler: Handler): Promise<void> {
    const headers = raw.properties.headers ?? {};
    const attempt = Number(headers['x-attempt'] ?? 1);
    const messageId = String(raw.properties.messageId ?? '');
    const type = String(raw.properties.type ?? raw.fields.routingKey);

    await withTrace(headers['x-trace-id'] as string | undefined, async () => {
      try {
        await handler({ messageId, type, payload: JSON.parse(raw.content.toString()), attempt });
        ch.ack(raw); // rule 1: work done, now the broker may forget the message
      } catch (err: any) {
        const failed = attempt >= config.messaging.maxAttempts;
        const target = failed ? `${queue}.dlq` : `${queue}.retry`;
        const error = String(err?.message ?? err).slice(0, 500);
        logger[failed ? 'error' : 'warn']('handler failed', { queue, messageId, type, attempt, to: target, error });
        // Copy to retry/DLQ and wait for the broker's confirm, THEN ack the original.
        // A crash in between redelivers the original: a duplicate, never a loss.
        await new Promise<void>((resolve, reject) => {
          ch.sendToQueue(target, raw.content, {
            ...raw.properties,
            headers: { ...headers, 'x-attempt': attempt + 1, 'x-last-error': error },
          }, (e) => (e ? reject(e) : resolve()));
        });
        ch.ack(raw);
      }
    });
  }

  private channel(): ConfirmChannel {
    if (!this.confirmCh) throw new Error('connect() first');
    return this.confirmCh;
  }

  private async declare(ch: Channel, queue: string): Promise<void> {
    if (this.declared.has(queue)) return;
    // Q.retry has no consumer. A queue-wide TTL (same for every message, so no head-of-line blocking)
    // makes messages wait there, then dead-letter back into Q for another attempt.
    await Promise.all([
      ch.assertQueue(`${queue}.retry`, {
        durable: true,
        arguments: {
          'x-message-ttl': config.messaging.retryDelayMs,
          'x-dead-letter-exchange': '',
          'x-dead-letter-routing-key': queue,
        },
      }),
      ch.assertQueue(`${queue}.dlq`, { durable: true }),
      ch.assertQueue(queue, { durable: true }),
    ]);
    this.declared.add(queue);
  }
}
