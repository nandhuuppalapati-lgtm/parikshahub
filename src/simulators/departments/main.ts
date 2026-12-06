// Recruiting departments' servers: receive signed result deliveries, verify the signature, drop
// duplicates by delivery id, and can be switched "down" (503) to play a department that is offline.
import { createHmac } from 'node:crypto';
import { Router, type Request } from 'express';
import { config } from '../../shared/config';
import { createApp, finishApp, listen } from '../../shared/http/app';
import { safeEqual } from '../../shared/http/internalAuth';

interface Inbox {
  revisions: number[];
  deliveries: Set<string>;
  duplicates: number;
  badSignatures: number;
}

const down = new Set<string>();
const inboxes = new Map<string, Inbox>();
const inbox = (code: string) => {
  let i = inboxes.get(code);
  if (!i) inboxes.set(code, (i = { revisions: [], deliveries: new Set(), duplicates: 0, badSignatures: 0 }));
  return i;
};

/** The same check a real department would do: HMAC of "<timestamp>.<raw body>" with its secret. */
function signed(req: Request, code: string): boolean {
  const body = Buffer.isBuffer(req.body) ? req.body.toString('utf8') : '';
  const expected = createHmac('sha256', `demo-secret-${code}`).update(`${req.header('x-ph-timestamp')}.${body}`).digest('hex');
  return safeEqual(req.header('x-ph-signature') ?? '', expected);
}

const r = Router();
r.post('/departments/:code/webhook', (req, res) => {
  const code = req.params.code;
  if (down.has(code)) {
    res.status(503).json({ error: 'department server down (simulated)' });
    return;
  }
  const box = inbox(code);
  if (!signed(req, code)) {
    box.badSignatures++;
    res.status(401).json({ error: 'bad signature' });
    return;
  }
  const id = req.header('x-ph-delivery') ?? '';
  if (box.deliveries.has(id)) box.duplicates++;
  else {
    box.deliveries.add(id);
    box.revisions.push((JSON.parse((req.body as Buffer).toString('utf8')) as { revision: number }).revision);
  }
  res.json({ received: true });
});
r.get('/__received', (_req, res) => {
  res.json(Object.fromEntries([...inboxes].map(([code, b]) => [code, { revisions: b.revisions, duplicates: b.duplicates, badSignatures: b.badSignatures }])));
});
r.post('/__config', (req, res) => {
  down.clear();
  for (const code of (req.body?.down as string[] | undefined) ?? []) down.add(code);
  res.json({ down: [...down] });
});
r.post('/__reset', (_req, res) => {
  down.clear();
  inboxes.clear();
  res.json({ ok: true });
});

const app = createApp({ rawBodyPrefix: '/departments' });
app.use(r);
finishApp(app);
listen(app, config.port);
