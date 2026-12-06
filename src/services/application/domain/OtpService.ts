import { createHmac, randomInt } from 'node:crypto';
import type { OtpPurpose } from '../../../generated/application/enums';
import type { Clock } from '../../../shared/clock';
import { badRequest, tooMany } from '../../../shared/http/errors';
import { safeEqual } from '../../../shared/http/internalAuth';
import type { Channel, Notifier, OtpTestSink } from '../adapters/Notifier';
import type { OtpRepository, Tx } from '../repositories';

export interface OtpPolicy {
  ttlMs: number;
  maxAttempts: number;
  cooldownMs: number;
  maxPerHour: number;
}

const DEFAULT_POLICY: OtpPolicy = { ttlMs: 5 * 60_000, maxAttempts: 5, cooldownMs: 60_000, maxPerHour: 5 };

/**
 * One-time codes for phone and email.
 * - 6 digits from a CSPRNG; only an HMAC of (purpose, destination, code) is stored, keyed with a
 *   server secret, so a leaked table can't be brute-forced offline
 * - bound to a purpose: a LOGIN code can't be used to REGISTER or CHANGE_PHONE
 * - expires after 5 min, dies after 5 wrong tries, single use
 * - 60s between sends and 5 per hour per destination (stops SMS bombing)
 */
export class OtpService {
  constructor(
    private readonly repo: OtpRepository,
    private readonly notifier: Notifier,
    private readonly clock: Clock,
    private readonly pepper: string,
    private readonly testSink?: OtpTestSink,
    private readonly policy: OtpPolicy = DEFAULT_POLICY,
  ) {}

  async send(destination: string, channel: Channel, purpose: OtpPurpose): Promise<void> {
    const now = this.clock.now();
    const [latest, sentLastHour] = await Promise.all([
      this.repo.latest(destination, purpose),
      this.repo.countSince(destination, purpose, new Date(now.getTime() - 3_600_000)),
    ]);
    if (latest && now.getTime() - latest.createdAt.getTime() < this.policy.cooldownMs) {
      throw tooMany('Please wait a minute before asking for a new code');
    }
    if (sentLastHour >= this.policy.maxPerHour) throw tooMany('Too many codes requested, try again later');

    const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
    await this.repo.create({
      purpose,
      destination,
      codeHash: this.hash(purpose, destination, code),
      createdAt: now,
      expiresAt: new Date(now.getTime() + this.policy.ttlMs),
    });
    await Promise.all([
      this.notifier.send(channel, destination, `Your ParikshaHub code is ${code}. It expires in 5 minutes.`),
      this.testSink?.record(destination, purpose, code),
    ]);
  }

  /** Validates the code WITHOUT using it up; returns the challenge id to consume() in a transaction. */
  async check(destination: string, purpose: OtpPurpose, code: string): Promise<string> {
    const challenge = await this.repo.latest(destination, purpose);
    const now = this.clock.now();
    if (!challenge || challenge.consumedAt || challenge.expiresAt <= now || challenge.attempts >= this.policy.maxAttempts) {
      throw badRequest('Code expired or not requested, ask for a new one');
    }
    if (!safeEqual(challenge.codeHash, this.hash(purpose, destination, code))) {
      await this.repo.addAttempt(challenge.id);
      throw badRequest('Wrong code', { attemptsLeft: Math.max(0, this.policy.maxAttempts - challenge.attempts - 1) });
    }
    return challenge.id;
  }

  /** Uses the code up. Fails if a parallel request already used it. */
  async consume(tx: Tx, challengeId: string): Promise<void> {
    if (!(await this.repo.consume(tx, challengeId, this.clock.now()))) throw badRequest('Code already used');
  }

  private hash(purpose: OtpPurpose, destination: string, code: string): string {
    return createHmac('sha256', this.pepper).update(`${purpose}:${destination}:${code}`).digest('hex');
  }
}
