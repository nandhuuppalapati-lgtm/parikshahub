import { timingSafeEqual } from 'node:crypto';
import type { RequestHandler, Response } from 'express';
import { config } from '../config';
import { forbidden, unauthorized } from './errors';

export type Role = 'candidate' | 'admin' | 'department' | 'hub' | 'centre' | 'service';

export interface Caller {
  userId: string;
  role: Role;
}

/** Constant-time compare, so the token can't be guessed byte by byte from response times. */
export function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

/**
 * Services are never exposed to the internet: only the gateway and other services can reach them,
 * and every call must carry the internal token. Only then do we trust the identity headers
 * that the gateway added after verifying the user's JWT.
 */
export const requireInternal: RequestHandler = (req, res, next) => {
  if (!safeEqual(req.header('x-internal-token') ?? '', config.internalToken)) {
    return next(unauthorized('Internal endpoint'));
  }
  const userId = req.header('x-user-id');
  const role = req.header('x-user-role') as Role | undefined;
  const caller: Caller = userId && role ? { userId, role } : { userId: 'system', role: 'service' };
  res.locals.caller = caller;
  next();
};

export function callerOf(res: Response): Caller {
  const caller = res.locals.caller as Caller | undefined;
  if (!caller) throw unauthorized();
  return caller;
}

/** Route guard: only these roles may call. */
export function allowRoles(...roles: Role[]): RequestHandler {
  return (_req, res, next) => next(roles.includes(callerOf(res).role) ? undefined : forbidden());
}
