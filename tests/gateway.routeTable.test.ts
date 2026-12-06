import { describe, expect, it } from 'vitest';
import { isSafePath, matchRoute } from '../src/gateway/routeTable';

describe('gateway routeTable', () => {
  it('picks the longest matching prefix so public subpaths override protected prefixes', () => {
    const lookup = matchRoute('/api/results/lookup');
    expect(lookup?.prefix).toBe('/api/results/lookup');
    expect(lookup?.access).toBe('public');

    const myResult = matchRoute('/api/results/me');
    expect(myResult?.prefix).toBe('/api/results');
    expect(myResult?.access).toEqual(['candidate', 'admin']);

    const notifWebhook = matchRoute('/api/notifications/webhooks/sms');
    expect(notifWebhook?.prefix).toBe('/api/notifications/webhooks');
    expect(notifWebhook?.access).toBe('public');
  });

  it('matches exact prefixes and slash-delimited children only', () => {
    expect(matchRoute('/api/applications')?.upstream).toBe('application');
    expect(matchRoute('/api/applications/me/photo')?.upstream).toBe('application');
    expect(matchRoute('/api/results2')).toBeUndefined();
    expect(matchRoute('/api/unknown')).toBeUndefined();
  });

  it('allows normal paths and blocks traversal, internal, and test endpoints', () => {
    expect(isSafePath('/api/applications/me')).toBe(true);
    expect(isSafePath('/api/verify/abc_123-xyz')).toBe(true);

    expect(isSafePath('/api/applications/../internal/secret')).toBe(false);
    expect(isSafePath('/api/applications/%2e%2e/secret')).toBe(false);
    expect(isSafePath('/api/applications\\me')).toBe(false);
    expect(isSafePath('/api/applications%5cme')).toBe(false);
    expect(isSafePath('/api/internal/orders')).toBe(false);
    expect(isSafePath('/api/%2F__test/clock')).toBe(false);
    expect(isSafePath('/api/__TEST/otp')).toBe(false);
    expect(isSafePath('/api/%E0%A4%A')).toBe(false);
  });
});
