import path from 'node:path';
import { defineConfig } from 'prisma/config';

export default defineConfig({
  schema: path.join(__dirname, 'allocation', 'schema.prisma'),
  migrations: { path: path.join(__dirname, 'allocation', 'migrations') },
  datasource: { url: process.env.ALLOCATION_DATABASE_URL ?? 'postgres://ph:ph@localhost:5432/allocation' },
});
