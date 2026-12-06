import { PrismaPg } from '@prisma/adapter-pg';
import { Redis } from 'ioredis';
import { PrismaClient } from '../../generated/notification/client';
import { HttpMeritSource } from '../../shared/clients/MeritClient';
import { SystemClock } from '../../shared/clock';
import { config, databaseUrl, serviceUrl } from '../../shared/config';
import { CircuitBreaker } from '../../shared/resilience/circuitBreaker';
import { HttpDepartmentWebhook } from './adapters/DepartmentWebhook';
import { SimulatedMessagingVendor } from './adapters/MessagingVendor';
import { SendRate } from './adapters/SendRate';
import { DepartmentRepository } from './departmentRepository';
import { DepartmentService } from './domain/DepartmentService';
import { NotificationService } from './domain/NotificationService';
import { NotificationRepository } from './repositories';

/** Builds the notification service's objects; shared by the API process and the worker. */
export function buildNotification() {
  const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: databaseUrl('notification') }) });
  const redis = new Redis(config.redisUrl);
  const clock = new SystemClock();
  const vendor = new SimulatedMessagingVendor(
    process.env.MESSAGING_SIM_URL ?? 'http://localhost:4200',
    process.env.MESSAGING_WEBHOOK_SECRET ?? 'messaging-demo-secret',
    new CircuitBreaker('messaging-vendor'),
  );
  const service = new NotificationService(new NotificationRepository(prisma), vendor, new SendRate(redis), clock, {
    perSecond: { SMS: Number(process.env.SMS_PER_SECOND ?? 100), WHATSAPP: Number(process.env.WHATSAPP_PER_SECOND ?? 50) },
    receiptTimeoutMs: Number(process.env.SMS_RECEIPT_TIMEOUT_MS ?? 15 * 60_000),
    claimTimeoutMs: Number(process.env.SEND_CLAIM_TIMEOUT_MS ?? 60_000),
    maxAttempts: 5,
    batch: 100,
  });
  const departments = new DepartmentService(
    new DepartmentRepository(prisma),
    new HttpMeritSource(serviceUrl('scoring', 4005), new CircuitBreaker('scoring')),
    new HttpDepartmentWebhook(),
    {
      baseRetryMs: Number(process.env.DEPT_RETRY_BASE_MS ?? 30_000),
      maxRetryMs: Number(process.env.DEPT_RETRY_MAX_MS ?? 30 * 60_000),
      alertAfterMs: Number(process.env.DEPT_ALERT_AFTER_MS ?? 6 * 3_600_000),
    },
  );
  return { prisma, redis, clock, service, departments };
}
