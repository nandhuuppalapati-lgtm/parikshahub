// Composition root of the allocation service (HTTP API, event consumers, outbox relay).
// Allocation runs themselves happen in worker.ts.
import { PrismaPg } from '@prisma/adapter-pg';
import { Redis } from 'ioredis';
import { PrismaClient } from '../../generated/allocation/client';
import { SystemClock } from '../../shared/clock';
import { config, databaseUrl } from '../../shared/config';
import { createApp, finishApp, listen } from '../../shared/http/app';
import { OutboxRelay } from '../../shared/messaging/outbox';
import { RabbitBus } from '../../shared/messaging/rabbit';
import { RedisEventVersions } from './adapters/EventVersions';
import { startConsumers } from './consumers';
import { AllocationController } from './controller';
import { AllocationService } from './domain/AllocationService';
import { AllocationRepository } from './repositories';
import { allocationRoutes } from './routes';

async function main() {
  const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: databaseUrl('allocation') }) });
  const bus = new RabbitBus();
  await bus.connect();
  const clock = new SystemClock();
  const redis = new Redis(config.redisUrl);
  const service = new AllocationService(new AllocationRepository(prisma), clock, new RedisEventVersions(redis));

  if (config.testControls) await service.seedDemoCentres(Number(process.env.DEMO_SCALE ?? 0.02));

  const relay = new OutboxRelay(prisma, bus);
  relay.start();
  await startConsumers(bus, prisma, service);

  const app = createApp({ clock });
  app.use(allocationRoutes(new AllocationController(service), config.testControls));
  finishApp(app);
  listen(app, config.port, async () => {
    relay.stop();
    redis.disconnect();
    await bus.close();
    await prisma.$disconnect();
  });
}

void main();
