// Results service: serves result lookups from a Redis read model. It has no database of its own and
// does not need the scoring service while serving, so it can be scaled out for result day and keeps
// answering when scoring is down.
import { Redis } from 'ioredis';
import { SystemClock } from '../../shared/clock';
import { config, serviceUrl } from '../../shared/config';
import { createApp, finishApp, listen } from '../../shared/http/app';
import { logger } from '../../shared/logger';
import { RabbitBus } from '../../shared/messaging/rabbit';
import { CircuitBreaker } from '../../shared/resilience/circuitBreaker';
import { HttpMeritSource } from '../../shared/clients/MeritClient';
import { ResultsController } from './controller';
import { ResultStore } from './domain/ResultStore';
import { ResultsService } from './domain/ResultsService';
import { resultsRoutes } from './routes';

async function main() {
  const redis = new Redis(config.redisUrl);
  const bus = new RabbitBus();
  await bus.connect();
  const clock = new SystemClock();
  const service = new ResultsService(new ResultStore(redis), new HttpMeritSource(serviceUrl('scoring', 4005), new CircuitBreaker('scoring')), clock, bus);

  // Keep the small publication schedule in memory; whether a revision is live is decided per request.
  await service.refresh();
  const refresher = setInterval(() => service.refresh().catch((err) => logger.warn('refresh failed', { error: String(err) })), 2000);

  // Each normalisation version is copied into the read model as soon as it exists (well before publication).
  // Prepare is idempotent, so redelivery or several copies of this service are harmless.
  await bus.consume({ queue: 'results.normalised', bindings: ['scoring.normalised.v1'], prefetch: 1 }, (m) => service.prepare(m.payload.version));

  const app = createApp({ clock });
  app.use(resultsRoutes(new ResultsController(service), config.testControls));
  finishApp(app);
  listen(app, config.port, async () => {
    clearInterval(refresher);
    await bus.close();
    redis.disconnect();
  });
}

void main();
