import path from 'node:path';
import { defineConfig } from 'prisma/config';

export default defineConfig({
  schema: path.join(__dirname, 'notification', 'schema.prisma'),
  migrations: { path: path.join(__dirname, 'notification', 'migrations') },
  datasource: { url: process.env.NOTIFICATION_DATABASE_URL ?? 'postgres://ph:ph@localhost:5432/notification' },
});
