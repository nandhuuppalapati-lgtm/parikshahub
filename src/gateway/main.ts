// API gateway: the only service reachable from the internet.
import express from 'express';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { Redis } from 'ioredis';
import { SystemClock } from '../shared/clock';
import { config, serviceUrl } from '../shared/config';
import { createApp, finishApp, listen } from '../shared/http/app';
import { RateLimiter } from '../shared/resilience/rateLimiter';
import { AuthController } from './authController';
import { Authenticator } from './authenticate';
import { UpstreamProxy } from './proxy';
import { gatewayRoutes } from './routes';

const clock = new SystemClock();
const redis = new Redis(config.redisUrl);
const proxy = new UpstreamProxy({
  application: serviceUrl('application', 4001),
  payment: serviceUrl('payment', 4002),
  allocation: serviceUrl('allocation', 4003),
  admitcard: serviceUrl('admitcard', 4004),
  scoring: serviceUrl('scoring', 4005),
  results: serviceUrl('results', 4006),
  notification: serviceUrl('notification', 4007),
});

// Bodies stay raw bytes (rawBodyPrefix '/api'), so signed webhooks reach services unchanged.
// No clock passed: the public gateway must never expose the test clock endpoint.
const app = createApp({ rawBodyPrefix: '/api', rawBodyLimit: '5mb' }); // photos and sheet images pass through
app.use(gatewayRoutes({
  proxy,
  auth: new Authenticator(redis, clock, config.jwtSecret),
  limiter: new RateLimiter(redis),
  authController: new AuthController(proxy, clock, config.jwtSecret),
}));
// The web portal (built React app), when present: static files, and index.html for any other page.
const webDist = path.join(__dirname, '..', '..', 'web', 'dist');
if (existsSync(webDist)) {
  app.use(express.static(webDist));
  app.get(/^\/(?!api\/).*/, (_req, res) => res.sendFile(path.join(webDist, 'index.html')));
}
finishApp(app);
listen(app, config.port, async () => {
  redis.disconnect();
});
