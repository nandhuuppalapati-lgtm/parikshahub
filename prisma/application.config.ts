import path from 'node:path';
import { defineConfig } from 'prisma/config';

export default defineConfig({
  schema: path.join(__dirname, 'application', 'schema.prisma'),
  migrations: { path: path.join(__dirname, 'application', 'migrations') },
  datasource: { url: process.env.APPLICATION_DATABASE_URL ?? 'postgres://ph:ph@localhost:5432/application' },
});
