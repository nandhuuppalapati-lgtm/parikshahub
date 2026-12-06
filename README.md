# ParikshaHub

Backend for a state recruitment exam (Saptagiri State Recruitment Board): application and fee
payment, seat allocation, admit cards, scanned answer sheets, versioned answer keys, re-scoring and
normalisation. It is built to stay correct under failure: duplicate and lying payment callbacks, killed
workers, broken uploads, duplicate batches, corrupt images and revised answer keys.

- **Stack:** Node.js 24, TypeScript, Express 5, PostgreSQL 17 + Prisma 7, RabbitMQ 4, Redis 7,
  S3-compatible object store (RustFS), Docker Compose
- **Architecture:** API gateway + 5 services with their own databases + a results read service (Redis)
  + 3 worker types, talking
  through RabbitMQ events published from transactional outboxes. See [docs/solution.md](docs/solution.md).

## Run it (Docker only)

```bash
git clone https://github.com/manikantavarikuppala-job/parikshahub.git
cd parikshahub
docker compose up --build -d --wait      # first build takes a few minutes
```

This starts the gateway, the services, the workers, Postgres, RabbitMQ, Redis, the object store and
the payment gateway simulator. Demo exam centres (450 centres in 30 districts) are seeded on startup.

| What | Where |
|---|---|
| Web portal (home, candidate, results, QR verify, exam centre, scanning hub, Board control room) | http://localhost:8080 |
| Public API (the only public entry point) | http://localhost:8080/api |
| Payment checkout simulator | http://localhost:4100 |
| RabbitMQ management UI | http://localhost:15672 (ph / ph) |
| Object store console | http://localhost:9001 (ph-access / ph-secret-key) |

### Demo logins

| Role | How |
|---|---|
| Admin | `POST /api/auth/staff/login` `{"username":"admin","password":"Demo@12345"}` |
| Scanning hub | `hub1` / `Demo@12345` (portal: Scanning hub, with a demo scanner, connection drop and resume) |
| Department | `dept1` / `Demo@12345` |
| Exam centre (attendance) | `centre1` / `Demo@12345` (portal: Exam centre) |
| Candidate | register in the portal (or `POST /api/auth/register/start`, then `/api/auth/register/verify`). SMS and email are simulated, so in this demo environment the start response also returns the codes (`demoCodes`) and the portal fills them in. This never happens with `NODE_ENV=production`. |

Every login returns a bearer token: `Authorization: Bearer <token>`.

```bash
TOKEN=$(curl -s -X POST localhost:8080/api/auth/staff/login -H 'content-type: application/json' \
  -d '{"username":"admin","password":"Demo@12345"}' | sed -E 's/.*"token":"([^"]+)".*/\1/')
curl -s localhost:8080/api/allocation/demand -H "Authorization: Bearer $TOKEN"
```

## Tests

```bash
# Unit and property-based tests (fast-check): allocation invariants, payment state machine, scoring
docker compose run --rm tools npx vitest run

# Scenario runner: drives the running system, injects faults, audits every invariant in the databases
docker compose run --rm tools node --import tsx src/scenarios/run.ts 1 2 3 4 5 7 9 10 11 12 13 14 15 17 18 --seed demo --size 2000
```

The runner prints PASS/FAIL per check and exits non-zero on any failure. The same `--seed` gives the
same candidates, preferences, sheets and keys. **It resets exam data (candidates, seats, cards, sheets,
scores) and must only be pointed at a test environment.**

| Scenario | Faults injected | Invariants checked |
|---|---|---|
| 1 | gateway timeout, success callback twice (second one 5 s late, new event id), callback that says "failed" although money was taken | one PAID order, money taken once (simulator ledger), one confirmation event; reconciler corrects the lying callback |
| 2 | second commit while/after running | demand vs capacity, no overfilled centre-shift, one seat per candidate, accessibility on ground floor, identical result on re-run (hashes) |
| 3 | a centre is cancelled after admit cards went out | nobody left in it, everyone else's seat identical, capacity and accessibility kept, only moved candidates get new cards, old QR codes REVOKED |
| 4 | SIGKILL of the admit card worker mid-run | every seat has a READY card, one current card per candidate, nothing dead-lettered |
| 5 | a photo update arrives while the bulk card run is far from done | the reissued card is READY while bulk cards are still queued, old card superseded, nobody else regenerated |
| 7 | upload drops after 120 sheets and resumes, a batch uploaded twice, unreadable and corrupt images | one row per sheet, every batch complete, duplicates stored nothing, unreadable/corrupt sheets go to people, corrupt ones dead-lettered |
| 9 | 12,000 objections paid with duplicate callbacks; a decision sent three times; payment service crashed mid-refunds | one paid order per objection, decisions final and idempotent, provider ledger: upheld refunded exactly once, rejected kept |
| 10 | revised key: 3 answers changed, 1 question dropped | every affected sheet re-scored once, other shifts untouched, normalisation recomputed and traceable, candidate explanation adds up |
| 11 | SIGKILL of the scoring worker in the middle of re-scoring a shift | resumed from the checkpoint, every sheet processed exactly once, none skipped |
| 12 | scoring service and worker stopped before the publication minute | merit ranks 1..N in tie-break order, nothing visible before the minute, everything visible at it while scoring is down, wrong DOB looks like "not found", no double publication |
| 13 | SMS vendor at 100/s silently dropping ~2%; notification worker crashed mid-run | every candidate reached, dropped SMS reached on WhatsApp and nobody else, at most one message per phone per channel, vendor never above its limit |
| 14 | a corrected revision after publication while one department's server is down | ranks change, reason shown, 39 departments told at once, the down one retried and told when back, each received both revisions exactly once, signed |
| 15 | an offline centre syncs attendance hours late and out of order; a candidate marked absent has a sheet | older marks ignored, absent candidate's sheet flagged not scored, late "absent" pulls a scored sheet out, corrected "present" puts it back, re-sent batch changes nothing |
| 17 | seat.allocated switched v1 -> v1+v2 -> v2 at runtime, with a v1-only consumer listening | the old consumer keeps working while both shapes flow, one card reissue per move despite two shapes, admit card and scoring agree with allocation, nothing dead-lettered |
| 18 | the published merit list and its read model are deleted | rebuilt from scores, keys and dates of birth: identical to the published list, every lookup answers as before |

Load test for result lookups (after scenario 12 has published results):

```bash
docker compose run --rm tools node --import tsx src/loadtest/results.ts --concurrency 100 --duration 30
docker compose up -d --scale results=3     # result day: scale the read side out
```

Local development without Docker for the app itself: `npm install`, then `npm test` and `npm run typecheck`.

## Simulators

```bash
# Scanning hub: uploads sheets for candidates who have seats, with faults
docker compose run --rm tools node --import tsx src/simulators/scanningHub/main.ts \
  --limit 1000 --batch-size 200 --break-after 120 --duplicate --unreadable 0.02 --corrupt 3

# Payment gateway: flip faults at any time
curl -X POST localhost:4100/__faults -H 'content-type: application/json' \
  -d '{"payTimeout":true,"duplicateCallback":true,"duplicateDelayMs":5000}'
curl localhost:4100/v1/ledger/<applicationId>      # how much money was really taken
```

## Scale, kill, recover

```bash
docker compose up -d --scale admitcard-worker=3 --scale scoring-worker=2   # more workers
docker compose kill admitcard-worker        # crash it (SIGKILL); unacked work goes back to the queue
docker compose up -d admitcard-worker       # bring it back; it carries on where the queue is
docker compose logs -f admitcard-worker     # JSON logs with a trace id per request/event
```

Services restart on their own after a process crash (`restart: unless-stopped`); a container stopped
with `docker compose kill` counts as stopped on purpose, so start it again with `up -d`.

## Project layout

```
web/                  React + Vite portal (built into the image, served by the gateway)
src/
  gateway/            public entry point: auth, roles, rate limits, circuit breakers, routing
  services/
    application/      registration, OTP login, application form, photo
    payment/          payment orders, provider adapter, webhooks, reconciler, refunds
    allocation/       demand report, deterministic seat allocation (+ worker)
    admitcard/        versioned admit cards, QR verification (+ worker)
    scoring/          sheets, attendance, answer keys, objections, (re-)scoring, normalisation, merit (+ worker)
    results/          result lookups from a Redis read model, publication embargo and revisions
    notification/     SMS/WhatsApp campaigns and department deliveries (+ worker)
  shared/             infrastructure only: RabbitMQ bus, outbox, inbox, contracts, clients, logger, clock, HTTP, resilience
  simulators/         payment gateway, scanning hub, SMS/WhatsApp vendors, department servers
  scenarios/          scenario runner
  loadtest/           result lookup load test
prisma/<service>/     one schema and migration history per service database
tests/                unit and property-based tests
docs/                 solution, events, OpenAPI, operations
```

## Documents

- [docs/solution.md](docs/solution.md): derived requirements, conflicts and decisions, architecture,
  decision records, scenario status, known gaps, use of AI
- [docs/events.md](docs/events.md): every event and queue, shapes, producers, consumers, retry rules
- [docs/openapi.yaml](docs/openapi.yaml): public API
- [docs/operations.md](docs/operations.md): deployment, admit card release and result day, numbers

## Deploy (one server)

```bash
# On a fresh Ubuntu / Oracle Linux VM (4 vCPU, 8+ GB RAM), ports 80 and 4100 open:
curl -fsSL https://raw.githubusercontent.com/manikantavarikuppala-job/parikshahub/main/deploy/setup-vm.sh | bash
```

The script installs Docker, clones the repo, writes `.env` with the server's address and fresh random
secrets (never committed), and starts `docker-compose.yml` + `docker-compose.deploy.yml`. The override
publishes only the portal/API (port 80) and the checkout simulator (4100); databases, broker, cache and
object store stay on the internal network.

Demo data (once, on a fresh deployment; works locally too):

```bash
docker compose run --rm tools node --import tsx src/scenarios/demo.ts
```

It registers a demo candidate (phone `9000000001`; log in with the OTP shown on screen) who has a
confirmed application, an admit card and a published result, takes 2,000 more candidates through the
whole cycle, and leaves 30 paid objections on one question for the Board to decide. Departments
(`dept1`) have no screen: they receive signed deliveries (see docs/events.md).

## Live deployment and video

- Live URL: _to be added_
- Walkthrough video: _to be added_
