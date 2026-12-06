// Scaled-down load test for result lookups (result day: ~20 lakh lookups in the first hour).
//
//   docker compose run --rm tools node --import tsx src/loadtest/results.ts --concurrency 100 --duration 30
//
// --target service  calls the results service directly (capacity of the read model; default)
// --target gateway  goes through the public gateway (adds auth/rate limiting; from one machine the
//                   per-IP limit answers 429 quickly, which is the limiter doing its job)
// Results must be published first (e.g. run scenario 12).
import { parseArgs } from 'node:util';
import { config } from '../shared/config';

const { values: a } = parseArgs({
  options: {
    concurrency: { type: 'string', default: '100' },
    duration: { type: 'string', default: '30' },
    target: { type: 'string', default: 'service' },
    revision: { type: 'string' },
  },
});

const resultsUrl = process.env.RESULTS_URL ?? 'http://localhost:4006';
const gatewayUrl = process.env.GATEWAY_URL ?? 'http://localhost:8080';
const internal = { 'x-internal-token': config.internalToken };

/** p-th percentile of an ascending array (nearest rank). */
const percentile = (sorted: number[], p: number) => sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)] ?? 0;

async function main() {
  const status = await (await fetch(`${resultsUrl}/results/status`, { headers: internal })).json() as { liveRevision: number | null };
  const revision = Number(a.revision ?? status.liveRevision);
  if (!revision) throw new Error('No live revision: publish results first (scenario 12)');
  const ids = await (await fetch(`${resultsUrl}/__test/sample?revision=${revision}&n=5000`, { headers: internal })).json() as { applicationId: string; dob: string }[];

  const base = a.target === 'gateway' ? `${gatewayUrl}/api/results/lookup` : `${resultsUrl}/results/lookup`;
  const headers = a.target === 'gateway' ? {} : internal;
  const deadline = Date.now() + Number(a.duration) * 1000;
  const latencies: number[] = [];
  const statuses: Record<number, number> = {};

  // Each virtual user sends one request after another until the deadline (closed-loop load).
  const user = async () => {
    while (Date.now() < deadline) {
      const s = ids[Math.floor(Math.random() * ids.length)];
      const t0 = performance.now();
      try {
        const res = await fetch(`${base}?applicationId=${s.applicationId}&dob=${s.dob}`, { headers });
        await res.arrayBuffer();
        statuses[res.status] = (statuses[res.status] ?? 0) + 1;
      } catch {
        statuses[0] = (statuses[0] ?? 0) + 1; // network error
      }
      latencies.push(performance.now() - t0);
    }
  };
  const started = Date.now();
  await Promise.all(Array.from({ length: Number(a.concurrency) }, user));
  const seconds = (Date.now() - started) / 1000;

  latencies.sort((x, y) => x - y); // O(n log n) once at the end
  const ok = statuses[200] ?? 0;
  console.log(JSON.stringify({
    target: a.target, revision, concurrency: Number(a.concurrency), seconds: Math.round(seconds),
    requests: latencies.length, okPerSecond: Math.round(ok / seconds), statuses,
    latencyMs: {
      p50: +percentile(latencies, 50).toFixed(1), p95: +percentile(latencies, 95).toFixed(1),
      p99: +percentile(latencies, 99).toFixed(1), max: +latencies[latencies.length - 1].toFixed(1),
    },
  }, null, 2));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
