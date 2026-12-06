import { describe, expect, it, vi } from 'vitest';
import { AppError } from '../src/shared/http/errors';
import { CircuitBreaker } from '../src/shared/resilience/circuitBreaker';

describe('CircuitBreaker', () => {
  it('opens after consecutive failures, fails fast, and recovers after resetMs', async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date('2026-12-06T10:00:00Z'));
      const breaker = new CircuitBreaker('payment-provider', { failureThreshold: 2, resetMs: 5000, timeoutMs: 1000 });
      const fail = vi.fn().mockRejectedValue(new Error('503'));
      const ok = vi.fn().mockResolvedValue('ok');

      await expect(breaker.exec(fail)).rejects.toThrow('503');
      // A success before reaching threshold resets consecutive failure counter.
      await expect(breaker.exec(ok)).resolves.toBe('ok');

      await expect(breaker.exec(fail)).rejects.toThrow('503');
      await expect(breaker.exec(fail)).rejects.toThrow('503');

      // Circuit is now OPEN: fails fast without invoking the dependency.
      const skipped = vi.fn().mockResolvedValue('never');
      await expect(breaker.exec(skipped)).rejects.toMatchObject({ status: 503 });
      expect(skipped).not.toHaveBeenCalled();

      // Advance past resetMs -> HALF_OPEN: one trial failure re-opens immediately.
      vi.advanceTimersByTime(5001);
      await expect(breaker.exec(fail)).rejects.toThrow('503');
      await expect(breaker.exec(skipped)).rejects.toMatchObject({ status: 503 });
      expect(skipped).not.toHaveBeenCalled();

      // Advance past resetMs again -> HALF_OPEN trial success closes the circuit.
      vi.advanceTimersByTime(5001);
      await expect(breaker.exec(ok)).resolves.toBe('ok');
      await expect(breaker.exec(ok)).resolves.toBe('ok');
    } finally {
      vi.useRealTimers();
    }
  });

  it('allows only one trial request in HALF_OPEN while in flight', async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date('2026-12-06T10:00:00Z'));
      const breaker = new CircuitBreaker('upstream', { failureThreshold: 1, resetMs: 1000, timeoutMs: 5000 });
      await expect(breaker.exec(() => Promise.reject(new Error('down')))).rejects.toThrow('down');

      vi.advanceTimersByTime(1001);
      let resolveTrial!: (v: string) => void;
      const trial = breaker.exec(() => new Promise<string>((r) => { resolveTrial = r; }));

      try {
        await breaker.exec(async () => 'second');
        expect.unreachable('should reject concurrent trial');
      } catch (err) {
        expect(err).toBeInstanceOf(AppError);
        expect((err as AppError).status).toBe(503);
      }

      resolveTrial('recovered');
      await expect(trial).resolves.toBe('recovered');
    } finally {
      vi.useRealTimers();
    }
  });
});
