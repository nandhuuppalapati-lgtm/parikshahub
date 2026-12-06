import type { Request, Response } from 'express';
import { config } from '../shared/config';
import { unavailable } from '../shared/http/errors';
import type { Caller } from '../shared/http/internalAuth';
import { currentTraceId } from '../shared/logger';
import { CircuitBreaker } from '../shared/resilience/circuitBreaker';
import type { Upstream } from './routeTable';

// Headers copied from the client to the service. Everything else (cookies, spoofed x-user-* or
// x-internal-token headers) is dropped: identity headers are only ever set by the gateway.
const FORWARD_REQUEST_HEADERS = ['content-type', 'accept', 'x-sim-signature', 'idempotency-key'];
const FORWARD_RESPONSE_HEADERS = ['content-type', 'content-disposition', 'retry-after', 'location'];

type FailedCall = Error & { response?: globalThis.Response };

export class UpstreamProxy {
  private readonly breakers = new Map<Upstream, CircuitBreaker>();

  constructor(private readonly urls: Record<Upstream, string>) {
    for (const name of Object.keys(urls) as Upstream[]) {
      this.breakers.set(name, new CircuitBreaker(`upstream:${name}`, { failureThreshold: 5, resetMs: 10_000, timeoutMs: 15_000 }));
    }
  }

  /**
   * Calls a service with the internal token, trace ID and (optionally) the caller's identity.
   * Runs through that service's circuit breaker: 5xx and timeouts count as failures,
   * but a 5xx response is still handed back so the client sees the service's error.
   */
  async request(upstream: Upstream, path: string, init: { method: string; body?: Buffer; headers?: Record<string, string> }, caller?: Caller): Promise<globalThis.Response> {
    const headers: Record<string, string> = {
      ...init.headers,
      'x-internal-token': config.internalToken,
      'x-trace-id': currentTraceId(),
    };
    if (caller) {
      headers['x-user-id'] = caller.userId;
      headers['x-user-role'] = caller.role;
    }
    // A view over the same bytes (no copy), typed the way fetch expects.
    const body = init.body ? (new Uint8Array(init.body.buffer, init.body.byteOffset, init.body.byteLength) as Uint8Array<ArrayBuffer>) : undefined;
    return this.breakers.get(upstream)!.exec(async (signal) => {
      const r = await fetch(`${this.urls[upstream]}${path}`, { method: init.method, headers, body, signal });
      if (r.status >= 500) {
        const failure: FailedCall = new Error(`upstream ${upstream} returned ${r.status}`);
        failure.response = r;
        throw failure;
      }
      return r;
    }).catch((err: FailedCall) => {
      if (err.response) return err.response;
      throw err.name === 'TimeoutError' || err.name === 'TypeError' ? unavailable(`${upstream} service is unavailable`) : err;
    });
  }

  /** Forwards the client's request (raw body bytes, allowed headers) and sends the answer back. */
  async forward(req: Request, res: Response, upstream: Upstream, path: string, caller?: Caller): Promise<void> {
    const headers: Record<string, string> = {};
    for (const h of FORWARD_REQUEST_HEADERS) {
      const v = req.header(h);
      if (v) headers[h] = v;
    }
    const hasBody = Buffer.isBuffer(req.body) && req.body.length > 0 && req.method !== 'GET' && req.method !== 'HEAD';
    const upstreamRes = await this.request(upstream, path, { method: req.method, headers, body: hasBody ? req.body : undefined }, caller);

    res.status(upstreamRes.status);
    for (const h of FORWARD_RESPONSE_HEADERS) {
      const v = upstreamRes.headers.get(h);
      if (v) res.setHeader(h, v);
    }
    res.send(Buffer.from(await upstreamRes.arrayBuffer()));
  }
}
