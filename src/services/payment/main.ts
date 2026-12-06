// Composition root: builds every object of the payment service and wires them together.
// Nothing else creates dependencies, so swapping the provider (e.g. Razorpay) happens only here.
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../../generated/payment/client';
import { SystemClock } from '../../shared/clock';
import { config, databaseUrl } from '../../shared/config';
import { createApp, finishApp, listen } from '../../shared/http/app';
import { OutboxRelay } from '../../shared/messaging/outbox';
import { RabbitBus } from '../../shared/messaging/rabbit';
import { CircuitBreaker } from '../../shared/resilience/circuitBreaker';
import { startConsumers } from './consumers';
import { PaymentController } from './controller';
import { SimulatorProvider } from './providers/SimulatorProvider';
import { Reconciler } from './reconciler';
import { PaymentRepository } from './repository';
import { paymentRoutes } from './routes';
import { PaymentService } from './service';

async function main() {
  const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: databaseUrl('payment') }) });
  const bus = new RabbitBus();
  await bus.connect();
  const clock = new SystemClock();

  const provider = new SimulatorProvider(
    process.env.GATEWAY_SIM_URL ?? 'http://localhost:4100',
    process.env.GATEWAY_SIM_PUBLIC_URL ?? 'http://localhost:4100',
    process.env.PROVIDER_WEBHOOK_SECRET ?? 'sim-webhook-secret',
    new CircuitBreaker('payment-provider'),
  );
  const repo = new PaymentRepository(prisma);
  // The provider calls the public gateway, which forwards to this service's webhook route.
  const callbackUrl = `${process.env.PUBLIC_API_URL ?? 'http://localhost:8080'}/api/payments/webhooks/${provider.name}`;
  const service = new PaymentService(repo, provider, callbackUrl);

  const relay = new OutboxRelay(prisma, bus);
  const reconciler = new Reconciler(service, repo, clock);
  relay.start();
  reconciler.start();
  await startConsumers(bus, prisma, service);

  const app = createApp({ clock, rawBodyPrefix: '/webhooks' });
  app.use(paymentRoutes(new PaymentController(service)));
  finishApp(app);
  listen(app, config.port, async () => {
    relay.stop();
    reconciler.stop();
    await bus.close();
    await prisma.$disconnect();
  });
}

void main();
