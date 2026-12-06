import type { Redis } from 'ioredis';
import { logger, maskEmail, maskPhone } from '../../../shared/logger';

export type Channel = 'sms' | 'email';

/** Sends a message to a person. A real SMS/email vendor would be another implementation. */
export interface Notifier {
  send(channel: Channel, to: string, text: string): Promise<void>;
}

/** Stand-in for the SMS/email vendors: logs that a message was sent, with the destination masked. */
export class SimulatedNotifier implements Notifier {
  async send(channel: Channel, to: string, text: string): Promise<void> {
    logger.info('message sent', { channel, to: channel === 'sms' ? maskPhone(to) : maskEmail(to), length: text.length });
  }
}

/**
 * Test-only: keeps the last OTP per destination in Redis for 10 minutes, so the scenario runner can
 * "read the SMS". Created only when test controls are on; never exists in production.
 */
export class OtpTestSink {
  constructor(private readonly redis: Redis) {}

  async record(destination: string, purpose: string, code: string): Promise<void> {
    await this.redis.set(OtpTestSink.key(destination, purpose), code, 'EX', 600);
  }

  read(destination: string, purpose: string): Promise<string | null> {
    return this.redis.get(OtpTestSink.key(destination, purpose));
  }

  private static key(destination: string, purpose: string): string {
    return `test:otp:${purpose}:${destination}`;
  }
}
