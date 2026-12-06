// allocation-worker: runs allocation jobs, separately from the HTTP service, so a heavy run never
// slows down the API and the worker can be scaled or killed on its own.
import { PrismaPg } from '@prisma/adapter-pg';
import { Redis } from 'ioredis';
import { PrismaClient } from '../../generated/allocation/client';
import { SystemClock } from '../../shared/clock';
import { config, databaseUrl } from '../../shared/config';
import { logger } from '../../shared/logger';
import { RabbitBus } from '../../shared/messaging/rabbit';
import { AllocationService, RUN_REQUESTED } from './domain/AllocationService';
import { RedisEventVersions } from './adapters/EventVersions';
import { AllocationRepository } from './repositories';

async function main() {
  const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: databaseUrl('allocation') }) });
  const bus = new RabbitBus();
  await bus.connect();
  const service = new AllocationService(new AllocationRepository(prisma), new SystemClock(), new RedisEventVersions(new Redis(config.redisUrl)));

  // prefetch 1: a run is heavy, take one at a time. The message is acked only after the run's
  // transaction committed, so killing the worker mid-run means the broker hands the run to the
  // next worker, which recomputes the same result (deterministic) from scratch.
  await bus.consume({ queue: 'allocation.runs', bindings: [RUN_REQUESTED], prefetch: 1 }, async (msg) => {
    try {
      await service.executeRun(msg.payload.runId);
    } catch (err) {
      if (msg.attempt >= config.messaging.maxAttempts) await service.markRunFailed(msg.payload.runId, String(err));
      throw err;
    }
  });

  const stop = async () => {
    logger.info('worker stopping');
    await bus.close();
    await prisma.$disconnect();
    process.exit(0);
  };
  process.once('SIGTERM', stop);
  process.once('SIGINT', stop);
}

void main();
