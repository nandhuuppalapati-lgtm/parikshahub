import type { ErrorRequestHandler } from 'express';
import { ZodError } from 'zod';
import { currentTraceId, logger } from '../logger';

// Every service answers errors in one shape: { error: { code, message, traceId } }
export class AppError extends Error {
  constructor(readonly status: number, readonly code: string, message: string, readonly details?: unknown) {
    super(message);
  }
}

export const badRequest = (message: string, details?: unknown) => new AppError(400, 'BAD_REQUEST', message, details);
export const unauthorized = (message = 'Login required') => new AppError(401, 'UNAUTHORIZED', message);
export const forbidden = (message = 'Not allowed') => new AppError(403, 'FORBIDDEN', message);
export const notFound = (message = 'Not found') => new AppError(404, 'NOT_FOUND', message);
export const conflict = (message: string) => new AppError(409, 'CONFLICT', message);
export const tooMany = (message: string) => new AppError(429, 'TOO_MANY_REQUESTS', message);
export const unavailable = (message: string) => new AppError(503, 'UNAVAILABLE', message);

export const errorHandler: ErrorRequestHandler = (err, _req, res, _next) => {
  const traceId = currentTraceId();
  if (err instanceof ZodError) {
    res.status(400).json({ error: { code: 'VALIDATION', message: 'Invalid input', details: err.issues, traceId } });
    return;
  }
  if (err instanceof AppError) {
    res.status(err.status).json({ error: { code: err.code, message: err.message, details: err.details, traceId } });
    return;
  }
  logger.error('unhandled error', { error: String(err?.stack ?? err) });
  res.status(500).json({ error: { code: 'INTERNAL', message: 'Something went wrong', traceId } });
};
