// scoring-worker: reads and scores sheets, re-scores after key revisions, normalises.
// Scale with docker compose --scale scoring-worker=N.
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../../generated/scoring/client';
import { SystemClock } from '../../shared/clock';
import { config, databaseUrl } from '../../shared/config';
import { logger } from '../../shared/logger';
import { RabbitBus } from '../../shared/messaging/rabbit';
import { S3Storage } from '../../shared/storage/s3';
import { SHEET_RECEIVED } from './domain/ScanningService';
import { NORMALISE_REQUESTED, RESCORE_REQUESTED, ScoringService } from './domain/ScoringService';
import { ScoringRepository } from './repositories';

async function main() {
  const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: databaseUrl('scoring') }) });
  const bus = new RabbitBus();
  const storage = new S3Storage();
  await Promise.all([bus.connect(), storage.init()]);
  const service = new ScoringService(new ScoringRepository(prisma), storage, new SystemClock(), new Date(process.env.RESULTS_PUBLISH_AT ?? '2027-12-31T10:00:00+05:30'));

  // Every handler is safe to repeat; acks happen only after it finishes (RabbitBus.consume).
  await bus.consume({ queue: 'scoring.sheets', bindings: [SHEET_RECEIVED], prefetch: 10 }, async (m) => {
    try {
      await service.readAndScore(m.payload.sheetId);
    } catch (err) {
      // Last attempt: the message goes to the DLQ, and the sheet to the human review queue.
      if (m.attempt >= config.messaging.maxAttempts) await service.markCorrupt(m.payload.sheetId, String(err));
      throw err;
    }
  });
  await bus.consume({ queue: 'scoring.rescore', bindings: [RESCORE_REQUESTED], prefetch: 1 }, (m) => service.rescore(m.payload.keyId));
  await bus.consume({ queue: 'scoring.normalise', bindings: [NORMALISE_REQUESTED], prefetch: 1 }, async () => {
    const result = await service.normaliseAll();
    logger.info('normalise request handled', result);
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
