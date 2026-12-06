import { Router } from 'express';
import { z } from 'zod';
import { config } from '../../shared/config';
import { createApp, finishApp, listen } from '../../shared/http/app';
import { tooMany } from '../../shared/http/errors';
import { MessagingSim, type Channel } from './vendor';

const publicApi = process.env.PUBLIC_API_URL ?? 'http://localhost:8080';
const sim = new MessagingSim(
  (channel) => `${publicApi}/api/notifications/webhooks/${channel === 'SMS' ? 'sms' : 'whatsapp'}`,
  process.env.MESSAGING_WEBHOOK_SECRET ?? 'messaging-demo-secret',
);

const sendSchema = z.object({ to: z.string().min(5), text: z.string().min(1).max(1000), clientRef: z.string().min(1).max(100) });

const r = Router();
for (const [path, channel] of [['/sms/send', 'SMS'], ['/whatsapp/send', 'WHATSAPP']] as [string, Channel][]) {
  r.post(path, (req, res) => {
    const { to, clientRef } = sendSchema.parse(req.body);
    const messageId = sim.send(channel, to, clientRef);
    if (!messageId) {
      res.setHeader('retry-after', '1');
      throw tooMany('Rate limit: 100 SMS per second');
    }
    res.json({ messageId });
  });
}
r.get('/__summary', (_req, res) => res.json(sim.summary()));
r.post('/__config', (req, res) => {
  sim.config = { ...sim.config, ...req.body };
  res.json(sim.config);
});
r.post('/__reset', (_req, res) => {
  sim.reset();
  res.json({ ok: true });
});

const app = createApp();
app.use(r);
finishApp(app);
listen(app, config.port);
