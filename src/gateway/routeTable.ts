import type { Role } from '../shared/http/internalAuth';

// The gateway's whole public surface in one table. Anything not listed is a 404,
// and /internal/* paths are never reachable from outside.
export type Upstream = 'application' | 'payment' | 'allocation' | 'admitcard' | 'scoring' | 'results' | 'notification';

export interface RouteRule {
  prefix: string; // public path prefix, e.g. /api/applications
  upstream: Upstream;
  upstreamPrefix: string; // what the prefix becomes at the service, e.g. /applications
  access: 'public' | Role[]; // public = no login; otherwise the roles allowed in
  limitPerMin: number; // per IP for public routes, per user for logged-in routes
}

export const ROUTES: RouteRule[] = [
  // Provider callbacks come in bursts from a few provider IPs: a low per-IP limit would drop them
  // (the reconciler would still fix every order, but later). Trust comes from the signature.
  { prefix: '/api/payments/webhooks', upstream: 'payment', upstreamPrefix: '/webhooks', access: 'public', limitPerMin: 60_000 },
  { prefix: '/api/verify', upstream: 'admitcard', upstreamPrefix: '/verify', access: 'public', limitPerMin: 60 },
  { prefix: '/api/applications', upstream: 'application', upstreamPrefix: '/applications', access: ['candidate', 'admin'], limitPerMin: 120 },
  { prefix: '/api/admit-cards', upstream: 'admitcard', upstreamPrefix: '/admit-cards', access: ['candidate', 'admin'], limitPerMin: 120 },
  { prefix: '/api/allocation', upstream: 'allocation', upstreamPrefix: '/allocation', access: ['admin'], limitPerMin: 120 },
  { prefix: '/api/scanning', upstream: 'scoring', upstreamPrefix: '/scanning', access: ['hub', 'admin'], limitPerMin: 6000 },
  { prefix: '/api/keys', upstream: 'scoring', upstreamPrefix: '/keys', access: ['admin'], limitPerMin: 120 },
  // Exam centres sync attendance in batches (possibly hours late after being offline).
  { prefix: '/api/attendance', upstream: 'scoring', upstreamPrefix: '/attendance', access: ['centre', 'admin'], limitPerMin: 600 },
  { prefix: '/api/scores', upstream: 'scoring', upstreamPrefix: '/scores', access: ['candidate', 'admin'], limitPerMin: 120 },
  // Vendors' delivery receipts (signed; high volume from a few vendor IPs) and admin campaigns.
  { prefix: '/api/notifications/webhooks', upstream: 'notification', upstreamPrefix: '/webhooks', access: 'public', limitPerMin: 60_000 },
  { prefix: '/api/notifications', upstream: 'notification', upstreamPrefix: '/notifications', access: ['admin'], limitPerMin: 600 },
  { prefix: '/api/objections', upstream: 'scoring', upstreamPrefix: '/objections', access: ['candidate', 'admin'], limitPerMin: 120 },
  // Result day: public lookup by application id + date of birth, served from the results read model.
  { prefix: '/api/results/lookup', upstream: 'results', upstreamPrefix: '/results/lookup', access: 'public', limitPerMin: 30 },
  { prefix: '/api/results', upstream: 'results', upstreamPrefix: '/results', access: ['candidate', 'admin'], limitPerMin: 120 },
];

/** Longest matching prefix wins. Linear scan over a handful of rules: O(rules) per request. */
export function matchRoute(path: string): RouteRule | undefined {
  let best: RouteRule | undefined;
  for (const rule of ROUTES) {
    const hit = path === rule.prefix || path.startsWith(`${rule.prefix}/`);
    if (hit && (!best || rule.prefix.length > best.prefix.length)) best = rule;
  }
  return best;
}

/** Rejects path tricks that could reach routes we never meant to expose. */
export function isSafePath(rawPath: string): boolean {
  let decoded: string;
  try {
    decoded = decodeURIComponent(rawPath).toLowerCase();
  } catch {
    return false;
  }
  return !decoded.includes('..') && !decoded.includes('\\') && !decoded.includes('/internal') && !decoded.includes('/__test');
}
