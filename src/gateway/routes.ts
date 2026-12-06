import { Router, type Request, type Response, type NextFunction } from 'express';
import { notFound, tooMany } from '../shared/http/errors';
import type { Caller } from '../shared/http/internalAuth';
import type { RateLimiter } from '../shared/resilience/rateLimiter';
import type { AuthController } from './authController';
import type { Authenticator } from './authenticate';
import type { UpstreamProxy } from './proxy';
import { isSafePath, matchRoute } from './routeTable';

const AUTH_LIMIT_PER_MIN = 10; // per IP: OTP requests and login attempts

export function gatewayRoutes(deps: { proxy: UpstreamProxy; auth: Authenticator; limiter: RateLimiter; authController: AuthController }): Router {
  const { proxy, auth, limiter, authController } = deps;
  const r = Router();

  const limit = async (key: string, perMin: number, res: Response) => {
    const result = await limiter.hit(key, perMin, 60);
    res.setHeader('x-ratelimit-remaining', String(result.remaining));
    if (!result.allowed) {
      res.setHeader('retry-after', String(result.retryAfterSec));
      throw tooMany('Too many requests, slow down');
    }
  };

  // Block path tricks before anything else (../, encoded dots, /internal).
  r.use((req: Request, _res: Response, next: NextFunction) => next(isSafePath(req.path) ? undefined : notFound('Route not found')));

  // Public login/OTP endpoints: strict per-IP limit against OTP spam and password guessing.
  r.use('/api/auth', async (req: Request, res: Response) => {
    await limit(`auth:${req.ip}`, AUTH_LIMIT_PER_MIN, res);
    await authController.handle(req, res);
  });

  // Everything else: look up the rule, authenticate if needed, rate limit, forward.
  r.use('/api', async (req: Request, res: Response) => {
    const fullPath = `/api${req.path}`;
    const rule = matchRoute(fullPath);
    if (!rule) throw notFound('Route not found');

    let caller: Caller | undefined;
    if (rule.access !== 'public') {
      const claims = await auth.authenticate(req.header('authorization'), rule.access);
      caller = { userId: claims.sub, role: claims.role };
    }
    await limit(caller ? `u:${caller.userId}:${rule.prefix}` : `ip:${req.ip}:${rule.prefix}`, rule.limitPerMin, res);

    const rest = `/api${req.url}`.slice(rule.prefix.length); // keeps the query string
    await proxy.forward(req, res, rule.upstream, `${rule.upstreamPrefix}${rest}`, caller);
  });

  return r;
}
