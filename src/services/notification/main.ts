// Notification service API: campaigns, delivery receipts, department status, and the event consumers
// (contacts from confirmations, department deliveries from result publications).
import { config } from '../../shared/config';
import { createApp, finishApp, listen } from '../../shared/http/app';
import { runOnce } from '../../shared/messaging/inbox';
import { RabbitBus } from '../../shared/messaging/rabbit';
import { NotificationController } from './controller';
import { RESULTS_PUBLISHED } from './domain/DepartmentService';
import { notificationRoutes } from './routes';
import { buildNotification } from './setup';

async function main() {
  const { prisma, redis, clock, service, departments } = buildNotification();
  const bus = new RabbitBus();
  await bus.connect();
  if (config.testControls) await departments.seedDemo(process.env.DEPARTMENT_SIM_URL ?? 'http://localhost:4300');

  // Phone numbers of confirmed candidates (only this service keeps them besides the application service).
  await bus.consume({ queue: 'notification.contacts', bindings: ['application.confirmed.v1'], prefetch: 50 }, (msg) =>
    runOnce(prisma, 'notification.contacts', msg.messageId, (tx) => service.onCandidateConfirmed(tx, msg.payload)).then(() => undefined));

  // A publication -> one delivery per department (merit list read first, rows written once).
  await bus.consume({ queue: 'notification.publications', bindings: [RESULTS_PUBLISHED], prefetch: 1 }, async (msg) => {
    const deliveries = await departments.prepare(msg.payload);
    await runOnce(prisma, 'notification.publications', msg.messageId, (tx) => departments.save(tx, deliveries));
  });

  const app = createApp({ clock, rawBodyPrefix: '/webhooks' });
  app.use(notificationRoutes(new NotificationController(service, departments)));
  finishApp(app);
  listen(app, config.port, async () => {
    await bus.close();
    redis.disconnect();
    await prisma.$disconnect();
  });
}

void main();
