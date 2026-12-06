import path from 'node:path';
import { defineConfig } from 'prisma/config';

export default defineConfig({
  schema: path.join(__dirname, 'payment', 'schema.prisma'),
  migrations: { path: path.join(__dirname, 'payment', 'migrations') },
  datasource: { url: process.env.PAYMENT_DATABASE_URL ?? 'postgres://ph:ph@localhost:5432/payment' },
});
