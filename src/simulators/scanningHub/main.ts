// Scanning hub simulator (CLI). Run inside the network:
//   docker compose run --rm tools node --import tsx src/simulators/scanningHub/main.ts \
//     --limit 1000 --batch-size 200 --break-after 120 --duplicate --unreadable 0.02 --corrupt 3
import { parseArgs } from 'node:util';
import { runHub } from './hub';

const { values: a } = parseArgs({
  options: {
    limit: { type: 'string', default: '1000' },
    'batch-size': { type: 'string', default: '200' },
    'break-after': { type: 'string', default: '0' },
    duplicate: { type: 'boolean', default: false },
    unreadable: { type: 'string', default: '0' },
    corrupt: { type: 'string', default: '0' },
    seed: { type: 'string', default: 'parikshahub' },
  },
});

runHub({
  gatewayUrl: process.env.GATEWAY_URL ?? 'http://localhost:8080',
  scoringUrl: process.env.SCORING_URL ?? 'http://localhost:4005',
  password: process.env.DEMO_STAFF_PASSWORD ?? 'Demo@12345',
  limit: Number(a.limit),
  batchSize: Number(a['batch-size']),
  breakAfter: Number(a['break-after']),
  duplicate: a.duplicate,
  unreadable: Number(a.unreadable),
  corrupt: Number(a.corrupt),
  seed: a.seed,
}).then((result) => console.log(JSON.stringify(result))).catch((err) => {
  console.error(err);
  process.exit(1);
});
