// Composition root of the application service: creates every object and wires them together.
import { PrismaPg } from '@prisma/adapter-pg';
import { Redis } from 'ioredis';
import { PrismaClient } from '../../generated/application/client';
import { SystemClock } from '../../shared/clock';
import { config, databaseUrl, serviceUrl } from '../../shared/config';
import { createApp, finishApp, listen } from '../../shared/http/app';
import { OutboxRelay } from '../../shared/messaging/outbox';
import { RabbitBus } from '../../shared/messaging/rabbit';
import { CircuitBreaker } from '../../shared/resilience/circuitBreaker';
import { S3Storage } from '../../shared/storage/s3';
import { OtpTestSink, SimulatedNotifier } from './adapters/Notifier';
import { HttpPaymentClient } from '../../shared/clients/PaymentClient';
import { RedisTokenVersionStore } from './adapters/TokenVersionStore';
import { startConsumers } from './consumers';
import { ApplicationController } from './controllers/ApplicationController';
import { AuthController } from './controllers/AuthController';
import { ApplicationService } from './domain/ApplicationService';
import { AuthService } from './domain/AuthService';
import { OtpService } from './domain/OtpService';
import { ApplicationRepository, OtpRepository, UserRepository } from './repositories';
import { applicationRoutes } from './routes';

async function main() {
  const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: databaseUrl('application') }) });
  const redis = new Redis(config.redisUrl);
  const bus = new RabbitBus();
  const storage = new S3Storage();
  await Promise.all([bus.connect(), storage.init()]);
  const clock = new SystemClock();

  const window = {
    opensAt: new Date(process.env.REG_OPENS_AT ?? '2026-01-01T00:00:00+05:30'),
    closesAt: new Date(process.env.REG_CLOSES_AT ?? '2027-12-31T23:59:59+05:30'),
  };
  const notifier = new SimulatedNotifier();
  const testSink = config.testControls ? new OtpTestSink(redis) : undefined;
  const otp = new OtpService(new OtpRepository(prisma), notifier, clock, process.env.OTP_PEPPER ?? 'dev-otp-pepper', testSink);
  const appRepo = new ApplicationRepository(prisma);
  const payments = new HttpPaymentClient(serviceUrl('payment', 4002), new CircuitBreaker('payment-service'));

  const auth = new AuthService(new UserRepository(prisma), appRepo, otp, notifier, new RedisTokenVersionStore(redis), clock, window);
  const apps = new ApplicationService(appRepo, payments, storage, clock, window);
  if (config.testControls || process.env.SEED_DEMO_STAFF === 'true') {
    await auth.ensureDemoStaff(process.env.DEMO_STAFF_PASSWORD ?? 'Demo@12345');
  }

  const relay = new OutboxRelay(prisma, bus);
  relay.start();
  await startConsumers(bus, prisma, apps);

  const app = createApp({ clock });
  app.use(applicationRoutes(new AuthController(auth, testSink), new ApplicationController(apps, auth), config.testControls));
  finishApp(app);
  listen(app, config.port, async () => {
    relay.stop();
    await bus.close();
    redis.disconnect();
    await prisma.$disconnect();
  });
}

void main();
