# Operations

Numbers marked **measured** come from runs on one laptop (16 vCPU, 10 GB for Docker), with the load
generator on the same machine, so they understate a real server. Numbers marked **estimate** are
extrapolations and say so.

## Deployed setup

- Today: everything runs from `docker compose` on one host (a cloud VM for the public demo; URL in the
  README). Only the gateway (8080) and the checkout simulator (4100) are published.
- Production shape (not built): the same containers on a container platform; Postgres, RabbitMQ and
  Redis as managed services; S3 for files behind a CDN; secrets from the platform's secret store; the
  stateless parts (gateway, services, results, workers) scaled horizontally.

## What scales, and how

| Component | State | How it scales |
|---|---|---|
| gateway | none (rate limits and token versions in Redis) | add copies behind a load balancer |
| services (application, payment, allocation, admitcard, scoring) | own Postgres database | add copies; outbox relays share work with `SKIP LOCKED` |
| results | none (Redis read model) | add copies (`--scale results=N`); the main result-day lever |
| allocation-worker | none | one run at a time by design (a run is a single transaction) |
| admitcard-worker | none | add copies; work is split by RabbitMQ prefetch |
| scoring-worker | none | add copies for ingest; re-scoring of a shift is sequential by design (checkpointed) |

## Admit card release

- **Measured:** 5,001 cards in 39 s with 3 workers (one killed and restarted mid-run), about 130 cards/s.
  2,000 cards in ~60 s with 1 worker including a kill and restart.
- **Estimate:** 9 lakh cards take about 2 hours with 3 workers, about 1 hour with 6. Run it the day
  before the release; the release is then just making downloads available.
- Reissues (photo or seat changes) use the urgent queue and are drawn within seconds during the bulk run.
- Downloads: about 9 lakh in 48 hours is ~5/s on average, with peaks much higher. Today a download goes
  through the admit card service, which reads the PDF from the object store. **What breaks first:** that
  service's CPU and network on a peak. The fix (not built) is to return short-lived pre-signed URLs and
  let the object store/CDN serve the files.

## Result day

- Target from the brief: about 20 lakh lookups in the first hour, i.e. ~560/s on average. Expect several
  times that in the first minutes.
- **Measured (one results container):** 118,614 lookups in 30 s, **~3,950 per second, 0 errors,
  p50 24 ms, p95 36 ms, p99 47 ms**, at 100 concurrent clients.
- **Measured (scenario 12):** results were live at the announced minute for everyone while the scoring
  service and its worker were stopped; nothing was visible a second earlier.
- How it works: each normalisation version is copied into Redis before publication; a lookup is one
  Redis HGET; whether a revision is live is decided per request against the clock.
- Plan: 3+ results copies and 2+ gateway copies; Redis alone handles far more than this load.
- **What breaks first:** the per-IP rate limit (30 lookups/min) for many people behind one shared IP
  (colleges, cyber cafés). Measured: from one IP the gateway answered 429 within the first second, as
  designed. On result day raise the lookup limit or key it on IP + application id. After that, Redis
  memory: about 200 bytes per candidate per revision, ~180 MB for 9 lakh (estimate).

## Allocation

- **Measured:** 15,000 candidates in 6 s; 2,000-3,000 in under 5 s, including writing seats and events.
- **Estimate:** 9 lakh candidates in a few minutes: the algorithm is O(N log N) in memory; the time goes
  into writing 9 lakh seat rows and 9 lakh outbox rows in chunks of 5,000 within one transaction.

## Scanning and scoring

- Brief: ~2 lakh images per night from 30 hubs, about 6 per second over 10 hours.
- **Measured:** 2,000 sheets uploaded (8 in parallel through the gateway), read and scored in about 25 s.
- Re-scoring after a key revision is chunked (500 sheets per transaction); 844 sheets of a shift in under
  a few seconds (measured).

## Notifications

- **Measured:** 3,000 candidates notified in 54 s with the SMS vendor at 100/s and ~2.5% silent drops:
  every candidate reached, dropped ones on WhatsApp only, never more than one message per phone per
  channel, zero rate-limit rejections, the sending worker crashed mid-run.
- We send at 90% of the vendor's limit in 100 ms slots, so 9 lakh SMS take about **2.8 hours**. The
  brief's "9 lakh notifications within 30 minutes" is not possible through one 100/s vendor; the website
  is live for everyone at the minute, and SMS follows (see the conflict in solution.md). Reaching 30
  minutes would need about six SMS vendor accounts in parallel, or WhatsApp for everyone (cost).
- **What breaks first:** the vendor limit itself. Watch "awaiting receipt" counts; a rising WhatsApp
  share means the SMS vendor is dropping more than usual.

## How queues drain, and what to do with dead letters

- Every queue has a `.retry` queue (2 s) and a `.dlq`. Watch queue depth and DLQ depth in the RabbitMQ UI
  (http://host:15672) or its API.
- A message lands in a DLQ after 3 failed attempts. The entity it concerns is also made visible:
  allocation run FAILED with the error, sheet NEEDS_REVIEW (CORRUPT_IMAGE).
- After fixing the cause, move DLQ messages back with the RabbitMQ UI ("move messages") or a shovel.
  Every handler is idempotent, so replaying is safe.

## How marks and money stay correct

- Money: one PAID order per application is enforced by the database; webhooks are signed and
  deduplicated; a reconciler asks the provider about every order still open or recently failed; refunds
  use a fixed idempotency key. The scenario runner checks the provider's own ledger, not ours.
- Marks: scores are unique per sheet and key; keys and normalisations are versioned rows; normalisation
  waits until every sheet is resolved; every published mark traces to its sheet, key and normalisation.

## Monitoring and alerts

What exists: JSON logs with a trace id on every line (one id follows a request through every service);
log lines starting with `ALERT` (amount mismatch, corrupt sheet, candidates left without a seat, webhook
given up, same sheet with different content); RabbitMQ queue and DLQ depths; `/health` on every service.

Alerts to configure (not built: there is no metrics stack yet):

| Alert | Why |
|---|---|
| any DLQ depth > 0 | a message needs a person |
| oldest unsent outbox row > 1 minute | relay or broker is stuck |
| queue depth growing for 10 minutes | workers too few or failing |
| refund pending > 1 hour | provider problem; money owed |
| `ALERT` log lines | each one needs a person |
| circuit breaker opened | a dependency is down |
| p95 latency of result lookups > 200 ms | scale the read side |

## Rough monthly cost (estimate, India region, list prices)

| Item | Estimate |
|---|---|
| Demo: one 4 vCPU / 16 GB VM running everything | ~Rs 6,000-8,000 |
| Production base: managed Postgres, RabbitMQ, Redis, 3-6 app VMs | ~Rs 60,000-1,20,000 |
| Object storage: ~45 GB of admit cards + ~180 GB of sheet images | ~Rs 1,500-3,000 |
| SMS: one notification round to 9 lakh at ~Rs 0.15-0.25 each | ~Rs 1.4-2.3 lakh per round |
| WhatsApp fallback for the ~2% SMS drops (~18,000 messages) | ~Rs 15,000 per round |

The notification rounds dominate; that is why SMS is the main channel and WhatsApp only the fallback
(notifications themselves are not built yet).
