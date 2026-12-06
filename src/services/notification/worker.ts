// notification-worker: sends SMS and WhatsApp messages, queues WhatsApp fallbacks, and delivers
// result lists to departments. Run several copies: claims use SKIP LOCKED / leases and the send rate
// is shared through Redis.
import { logger } from '../../shared/logger';
import type { Channel } from './adapters/MessagingVendor';
import { buildNotification } from './setup';

const { prisma, redis, service, departments } = buildNotification();
let running = true;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Keep sending while there is work; nap briefly when the channel is empty. */
async function sendLoop(channel: Channel): Promise<void> {
  while (running) {
    try {
      if ((await service.dispatch(channel)) === 0) await sleep(500);
    } catch (err) {
      logger.error('dispatch failed', { channel, error: String(err) });
      await sleep(2000);
    }
  }
}

async function fallbackLoop(): Promise<void> {
  while (running) {
    try {
      await service.queueFallbacks();
    } catch (err) {
      logger.error('fallback check failed', { error: String(err) });
    }
    await sleep(3000);
  }
}

async function departmentLoop(): Promise<void> {
  while (running) {
    try {
      if ((await departments.deliverDue()) === 0) await sleep(1000);
    } catch (err) {
      logger.error('department delivery loop failed', { error: String(err) });
      await sleep(2000);
    }
  }
}

void Promise.all([sendLoop('SMS'), sendLoop('WHATSAPP'), fallbackLoop(), departmentLoop()]);
logger.info('notification worker started');

const stop = async () => {
  running = false;
  redis.disconnect();
  await prisma.$disconnect();
  process.exit(0);
};
process.once('SIGTERM', stop);
process.once('SIGINT', stop);
