import type { Request, Response } from 'express';
import { signToken } from '../shared/auth/jwt';
import type { Clock } from '../shared/clock';
import type { Role } from '../shared/http/internalAuth';
import type { UpstreamProxy } from './proxy';

interface Identity {
  userId: string;
  role: Role;
  tokenVersion: number;
}

/**
 * Login steps are checked by the application service (OTPs, staff passwords), which answers with
 * { identity } on success. Only the gateway holds the JWT secret, so it turns that identity into a token.
 * Every other auth step (requesting an OTP...) is passed through unchanged.
 */
export class AuthController {
  constructor(
    private readonly proxy: UpstreamProxy,
    private readonly clock: Clock,
    private readonly jwtSecret: string,
    private readonly ttlSec = 8 * 3600,
  ) {}

  handle = async (req: Request, res: Response) => {
    const path = `/auth${req.url}`; // /api/auth/login/verify -> /auth/login/verify
    const upstream = await this.proxy.request('application', path, {
      method: req.method,
      headers: { 'content-type': 'application/json' },
      body: Buffer.isBuffer(req.body) && req.body.length ? req.body : undefined,
    });
    const body = (await upstream.json().catch(() => ({}))) as { identity?: Identity };

    if (upstream.ok && body.identity) {
      const { userId, role, tokenVersion } = body.identity;
      const token = signToken({ sub: userId, role, ver: tokenVersion }, this.ttlSec, this.clock.now().getTime(), this.jwtSecret);
      res.json({ token, user: { userId, role }, expiresInSec: this.ttlSec });
      return;
    }
    res.status(upstream.status).json(body);
  };
}
