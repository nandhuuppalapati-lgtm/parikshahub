import path from 'node:path';
import { defineConfig } from 'prisma/config';

export default defineConfig({
  schema: path.join(__dirname, 'admitcard', 'schema.prisma'),
  migrations: { path: path.join(__dirname, 'admitcard', 'migrations') },
  datasource: { url: process.env.ADMITCARD_DATABASE_URL ?? 'postgres://ph:ph@localhost:5432/admitcard' },
});
