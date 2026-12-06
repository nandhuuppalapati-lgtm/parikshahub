// Composition root of the admit card service (HTTP API, event consumers, outbox relay).
// PDFs are drawn by worker.ts.
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../../generated/admitcard/client';
import { SystemClock } from '../../shared/clock';
import { config, databaseUrl } from '../../shared/config';
import { createApp, finishApp, listen } from '../../shared/http/app';
import { OutboxRelay } from '../../shared/messaging/outbox';
import { RabbitBus } from '../../shared/messaging/rabbit';
import { S3Storage } from '../../shared/storage/s3';
import { startConsumers } from './consumers';
import { AdmitCardController } from './controller';
import { PdfKitRenderer } from './domain/CardRenderer';
import { AdmitCardService } from './domain/AdmitCardService';
import { AdmitCardRepository } from './repositories';
import { admitCardRoutes } from './routes';

async function main() {
  const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: databaseUrl('admitcard') }) });
  const bus = new RabbitBus();
  const storage = new S3Storage();
  await Promise.all([bus.connect(), storage.init()]);
  const clock = new SystemClock();
  const service = new AdmitCardService(
    new AdmitCardRepository(prisma), storage, new PdfKitRenderer(), clock,
    process.env.PUBLIC_BASE_URL ?? 'http://localhost:8080',
  );

  const relay = new OutboxRelay(prisma, bus);
  relay.start();
  await startConsumers(bus, prisma, service);

  const app = createApp({ clock });
  app.use(admitCardRoutes(new AdmitCardController(service)));
  finishApp(app);
  listen(app, config.port, async () => {
    relay.stop();
    await bus.close();
    await prisma.$disconnect();
  });
}

void main();
