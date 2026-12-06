import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import { config } from './config';

// One trace ID follows a piece of work through every service:
// HTTP header -> outbox row -> message header -> next service's logs.
// AsyncLocalStorage keeps it available without passing it through every function.
const traceStore = new AsyncLocalStorage<string>();

export function currentTraceId(): string {
  return traceStore.getStore() ?? 'none';
}

export function withTrace<T>(traceId: string | undefined, fn: () => T): T {
  return traceStore.run(traceId || randomUUID(), fn);
}

// Personal data never reaches the logs: phone 98******21, email a***@x.com
export function maskPhone(phone: string): string {
  return phone.length < 4 ? '****' : `${phone.slice(0, 2)}******${phone.slice(-2)}`;
}

export function maskEmail(email: string): string {
  const [user, domain] = email.split('@');
  return `${user.slice(0, 1)}***@${domain ?? ''}`;
}

type Level = 'info' | 'warn' | 'error';

function write(level: Level, msg: string, extra?: Record<string, unknown>): void {
  console.log(JSON.stringify({
    t: new Date().toISOString(),
    level,
    svc: config.serviceName,
    trace: currentTraceId(),
    msg,
    ...extra,
  }));
}

export const logger = {
  info: (msg: string, extra?: Record<string, unknown>) => write('info', msg, extra),
  warn: (msg: string, extra?: Record<string, unknown>) => write('warn', msg, extra),
  error: (msg: string, extra?: Record<string, unknown>) => write('error', msg, extra),
};
