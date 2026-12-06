// All settings come from environment variables. Defaults work on a laptop,
// where docker-compose publishes the infrastructure ports on localhost.
const env = process.env;

function num(name: string, fallback: number): number {
  const v = env[name];
  return v === undefined ? fallback : Number(v);
}

export const config = {
  serviceName: env.SERVICE_NAME ?? 'local',
  port: num('PORT', 3000),
  isProduction: env.NODE_ENV === 'production',
  // Test-only endpoints (move the clock, flip simulator faults). Never on in production.
  testControls: env.NODE_ENV !== 'production',

  rabbitUrl: env.RABBIT_URL ?? 'amqp://ph:ph@localhost:5672',
  redisUrl: env.REDIS_URL ?? 'redis://localhost:6379',
  s3: {
    endpoint: env.S3_ENDPOINT ?? 'http://localhost:9000',
    accessKey: env.S3_ACCESS_KEY ?? 'ph-access',
    secretKey: env.S3_SECRET_KEY ?? 'ph-secret-key',
    bucket: env.S3_BUCKET ?? 'parikshahub',
  },

  // Shared by the gateway and the services: proves a request came from inside the platform.
  internalToken: env.INTERNAL_TOKEN ?? 'dev-internal-token',
  jwtSecret: env.JWT_SECRET ?? 'dev-jwt-secret',

  messaging: {
    maxAttempts: num('MAX_ATTEMPTS', 3),
    retryDelayMs: num('RETRY_DELAY_MS', 2000),
  },
};

/** Each service reads only its own database URL. */
export function databaseUrl(service: string): string {
  return env[`${service.toUpperCase()}_DATABASE_URL`] ?? `postgres://ph:ph@localhost:5432/${service}`;
}

/** Internal base URL of another service (docker network name in compose, localhost otherwise). */
export function serviceUrl(service: string, localPort: number): string {
  return env[`${service.toUpperCase()}_URL`] ?? `http://localhost:${localPort}`;
}
