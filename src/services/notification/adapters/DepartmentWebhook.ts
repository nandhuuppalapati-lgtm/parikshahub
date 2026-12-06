import { createHmac } from 'node:crypto';

/** Sends one signed delivery to a department; throws unless the department answers 2xx. */
export interface DepartmentWebhook {
  deliver(url: string, secret: string, deliveryId: string, body: string): Promise<void>;
}

/**
 * Signature = hex HMAC-SHA256 of "<timestamp>.<body>" with the department's secret. The delivery id
 * lets the department drop duplicates; the timestamp lets it refuse replays of old deliveries.
 */
export class HttpDepartmentWebhook implements DepartmentWebhook {
  async deliver(url: string, secret: string, deliveryId: string, body: string): Promise<void> {
    const timestamp = String(Math.floor(Date.now() / 1000));
    const signature = createHmac('sha256', secret).update(`${timestamp}.${body}`).digest('hex');
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-ph-delivery': deliveryId, 'x-ph-timestamp': timestamp, 'x-ph-signature': signature },
      body,
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) throw new Error(`department answered ${res.status}`);
  }
}
