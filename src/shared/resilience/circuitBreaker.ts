import { logger } from '../logger';
import { unavailable } from '../http/errors';

// Circuit breaker around a dependency (a downstream service or a payment provider).
//  CLOSED    normal; count consecutive failures
//  OPEN      too many failures: fail fast for resetMs, without calling the dependency at all,
//            so a dead dependency doesn't tie up our requests and threads
//  HALF_OPEN after resetMs let ONE trial call through: success -> CLOSED, failure -> OPEN again
// It measures infrastructure health, so it uses the real wall clock, not the business Clock.
type State = 'CLOSED' | 'OPEN' | 'HALF_OPEN';

export interface BreakerOptions {
  failureThreshold: number;
  resetMs: number;
  timeoutMs: number;
}

export class CircuitBreaker {
  private state: State = 'CLOSED';
  private failures = 0;
  private openedAt = 0;
  private trialInFlight = false;

  constructor(
    readonly name: string,
    private readonly opts: BreakerOptions = { failureThreshold: 5, resetMs: 10_000, timeoutMs: 5_000 },
  ) {}

  /** Runs fn with a timeout signal. fn should throw only for failures of the dependency (timeouts, 5xx). */
  async exec<T>(fn: (signal: AbortSignal) => Promise<T>): Promise<T> {
    if (this.state === 'OPEN') {
      if (Date.now() - this.openedAt < this.opts.resetMs) throw unavailable(`${this.name} is unavailable, try again shortly`);
      this.state = 'HALF_OPEN';
    }
    if (this.state === 'HALF_OPEN') {
      if (this.trialInFlight) throw unavailable(`${this.name} is recovering, try again shortly`);
      this.trialInFlight = true;
    }
    try {
      const result = await fn(AbortSignal.timeout(this.opts.timeoutMs));
      this.onSuccess();
      return result;
    } catch (err) {
      this.onFailure();
      throw err;
    } finally {
      this.trialInFlight = false;
    }
  }

  private onSuccess(): void {
    if (this.state !== 'CLOSED') logger.info('circuit closed', { breaker: this.name });
    this.state = 'CLOSED';
    this.failures = 0;
  }

  private onFailure(): void {
    this.failures++;
    if (this.state === 'HALF_OPEN' || this.failures >= this.opts.failureThreshold) {
      if (this.state !== 'OPEN') logger.warn('circuit opened', { breaker: this.name, failures: this.failures });
      this.state = 'OPEN';
      this.openedAt = Date.now();
    }
  }
}
