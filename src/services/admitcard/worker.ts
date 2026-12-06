// admitcard-worker: draws admit card PDFs. Run as many copies as needed (docker compose --scale).
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../../generated/admitcard/client';
import { SystemClock } from '../../shared/clock';
import { databaseUrl } from '../../shared/config';
import { logger } from '../../shared/logger';
import { RabbitBus } from '../../shared/messaging/rabbit';
import { S3Storage } from '../../shared/storage/s3';
import { PdfKitRenderer } from './domain/CardRenderer';
import { AdmitCardService, GENERATE_BULK, GENERATE_URGENT } from './domain/AdmitCardService';
import { AdmitCardRepository } from './repositories';

async function main() {
  const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: databaseUrl('admitcard') }) });
  const bus = new RabbitBus();
  const storage = new S3Storage();
  await Promise.all([bus.connect(), storage.init()]);
  const service = new AdmitCardService(
    new AdmitCardRepository(prisma), storage, new PdfKitRenderer(), new SystemClock(),
    process.env.PUBLIC_BASE_URL ?? 'http://localhost:8080',
  );

  // Two lanes consumed in parallel: urgent reissues never queue behind the bulk run.
  // Ack happens only after the PDF is stored and the card marked READY (see RabbitBus.consume),
  // so killing this worker mid-card just hands that card to the next worker.
  const generate = async (msg: { payload: { cardId: string } }) => service.generate(msg.payload.cardId);
  await bus.consume({ queue: 'admitcard.urgent', bindings: [GENERATE_URGENT], prefetch: 2 }, generate);
  await bus.consume({ queue: 'admitcard.bulk', bindings: [GENERATE_BULK], prefetch: 8 }, generate);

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
