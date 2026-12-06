import express, { type Express } from 'express';
import type { Server } from 'node:http';
import { config } from '../config';
import type { SystemClock } from '../clock';
import { currentTraceId, logger, withTrace } from '../logger';
import { errorHandler, notFound } from './errors';

/** Express app with the pieces every service needs: JSON body, trace ID, health check. */
export function createApp(opts: { clock?: SystemClock; jsonLimit?: string; rawBodyPrefix?: string; rawBodyLimit?: string } = {}): Express {
  const app = express();
  app.disable('x-powered-by');
  // Signed webhooks are verified against the exact bytes received, so those paths keep the raw body
  // (re-serialising parsed JSON can change key order and break the signature).
  if (opts.rawBodyPrefix) app.use(opts.rawBodyPrefix, express.raw({ type: '*/*', limit: opts.rawBodyLimit ?? '100kb' }));
  app.use(express.json({ limit: opts.jsonLimit ?? '100kb' }));

  // Continue the caller's trace, or start a new one; echo it back so clients can report it.
  app.use((req, res, next) => {
    withTrace(req.header('x-trace-id'), () => {
      res.setHeader('x-trace-id', currentTraceId());
      next();
    });
  });

  app.get('/health', (_req, res) => {
    res.json({ ok: true, service: config.serviceName });
  });

  // Test-only: lets the scenario runner move this service's clock (e.g. to publication minute).
  if (config.testControls && opts.clock) {
    const clock = opts.clock;
    app.post('/__test/clock', (req, res) => {
      if (req.body?.reset) clock.reset();
      else clock.setNow(new Date(req.body.now));
      res.json({ now: clock.now().toISOString() });
    });
  }
  return app;
}

/** Call after all routes are mounted: unknown routes -> 404, errors -> one JSON shape. */
export function finishApp(app: Express): void {
  app.use((_req, _res, next) => next(notFound('Route not found')));
  app.use(errorHandler);
}

/**
 * Start listening and shut down cleanly on SIGTERM/SIGINT (docker stop):
 * stop taking requests, run the service's cleanup (close DB, broker), then exit.
 */
export function listen(app: Express, port: number, onShutdown: () => Promise<void> = async () => {}): Server {
  const server = app.listen(port, () => logger.info('listening', { port }));
  const shutdown = (signal: string) => {
    logger.info('shutting down', { signal });
    server.close(() => {
      onShutdown().finally(() => process.exit(0));
    });
    setTimeout(() => process.exit(1), 10_000).unref(); // don't hang forever
  };
  process.once('SIGTERM', () => shutdown('SIGTERM'));
  process.once('SIGINT', () => shutdown('SIGINT'));
  return server;
}
