# ParikshaHub: solution document

## 1. What this is

A backend for one recruitment exam cycle (~9 lakh applicants, 450 centres, 3 shifts) whose core job is
to stay correct when things go wrong: duplicate or lying payment callbacks, killed workers, broken
and duplicated uploads, unreadable or corrupt sheets, revised answer keys. I prioritised the scenarios
the brief names for the minimum level (1, 2, 4, 7, 10), proved each with the scenario runner, and
built the rest of the flow around them only where it was needed for an honest end-to-end path.

## 2. Requirements I derived

From the "what we heard" notes and last year's failures:

| # | Requirement | Source |
|---|---|---|
| R1 | A fee is charged at most once per application, whatever the gateway does (timeouts, repeated/late callbacks, callback and status query disagreeing). An upheld objection is refunded exactly once. | Finance, last year's double charges |
| R2 | The provider is replaceable without touching the flow (simulator today, Razorpay/Stripe later). | My own requirement for the payment design |
| R3 | Seats: no centre-shift over capacity; accessibility needs (ground floor, scribe) are hard constraints; district preference first, then application time; the same input always gives the same allocation. | Controller of exams, last year's overfilled centres |
| R4 | Allocation is a batch after applications close, not first-come-first-served at payment time (otherwise someone's 2nd choice can take another person's 1st choice). Demand must be visible before seats are committed. | Derived from R3 |
| R5 | Admit cards: one current card per candidate; a replaced card is invalid everywhere including its QR code; a photo change regenerates only that card, ahead of the bulk run; candidates see "queued/ready" while generation runs. | Last year's stale photos, helpdesk |
| R6 | Uploads from hubs on poor networks resume where they stopped; the same batch twice (even from another hub) stores nothing twice; the same barcode with different content is never silently replaced. | Scanning agency |
| R7 | Unreadable sheets go to people without holding up everyone else's scoring; a corrupt image never blocks the queue. | Scanning agency, brief scenario 16 |
| R8 | Answer keys are versioned data (multiple correct answers, dropped questions). A revision re-scores every affected sheet, then normalisation is recomputed. Every mark traces to its sheet, key version and normalisation version. | Subject experts, last year's partial revision |
| R9 | A candidate can see why provisional and final marks differ, but nobody sees results before the announced minute. | Helpdesk, chairman |
| R10 | Every candidate sees only their own data. | Invariant 10 |
| R11 | One public entry point with authentication, roles, rate limits and circuit breakers; internal endpoints unreachable from outside. | My own security requirement |
| R12 | Candidate accounts are verified: phone and email OTPs at registration; a phone change needs the new number's OTP, alerts the old number and email, and logs out every session. | My own requirement (helpdesk, identity) |

### Scope assumptions (things a real application form has that the brief does not ask for)

| Not modelled | Why it matters | What I assumed |
|---|---|---|
| Category / reservation (SC, ST, BC, EWS), gender, ex-servicemen, disability percentage | Real selection fills reserved posts first; it changes who each department selects | Selection is purely by merit rank; reservations are out of scope and would be a selection step after merit |
| Post preferences (which departments a candidate wants) | Real allocation of selected candidates to departments follows preferences | Departments take consecutive merit bands in code order |
| Educational qualification, age limits, eligibility check | Ineligible applicants should be rejected before allocation | Every confirmed applicant is eligible |
| Proof for the fee waiver (caste/income certificate) | A self-declared waiver lets anyone skip the fee | The waiver is self-declared; verification would be a document check before confirmation |
| ID proof, signature, address | Identity at the exam gate | The photo and the QR-verified admit card are the identity check |

Open question for the board: which of these must be in the first release? Reservations and waiver
verification change correctness (who is selected, who pays); the rest is form content.

## 3. Conflicts, open questions and what I decided

| Conflict / question | Decision |
|---|---|
| **"Everyone at once, exact minute" vs SMS at 100/s.** 9 lakh SMS at 100/s take 2.5 hours, not 30 minutes. | The website (results read model) is the channel that is live at the minute for everyone. SMS follows at the vendor's pace (about 2.8 hours at 90% of the limit); WhatsApp is used only for SMS that were not delivered. Meeting 30 minutes needs more SMS capacity or WhatsApp for all, a cost decision for the board (see operations). |
| **Callback vs status query disagree.** | The provider's status query is the source of truth. A reconciler re-checks orders still CREATED and recent FAILED ones; a success always wins over a failure; PAID never moves back. |
| **Two different orders both captured for one application.** | The second becomes REFUND_PENDING and is refunded with a fixed idempotency key (refund-<orderId>), so retries can't refund twice. |
| **"Fair" allocation vs application time.** | Preference rounds: everyone's 1st choice is tried (in application-time order) before anyone's 2nd choice, then 3rd, then any district with space. Ties in time are broken by application id. |
| **Accessibility vs "everyone gets a seat" when accessible capacity is genuinely short** (e.g. 1,000 ground-floor seats, 1,200 candidates who need one). | Both invariants can't hold. A commit run is refused with the shortfall per district; an admin adds accessible capacity, or explicitly overrides (`allowShortfall`), in which case those who don't fit are listed as unallocated with a reason and alerted. Nobody who needs the ground floor is seated upstairs. Open question for the board: who gets the scarce seats? I use application time, since severity data is not provided. |
| **"Don't wait for 3,000 unreadable sheets" vs "results never wrong".** | Scoring of readable sheets never waits. Normalisation waits until every sheet is resolved, because a shift's mean and SD depend on all its sheets; publication waits for normalisation. |
| **A key revision arrives while re-scoring for the previous one is running.** | The older run stops at its next chunk; the newer run re-scores everything. Normalisation waits until no re-scoring is running. |
| **SD of a shift is 0.** | The formula would divide by zero; every candidate of that shift gets the overall mean. |
| **Rounding.** | Marks are stored as integer quarters (+1 = 4, -0.25 = -1), so sums are exact. Normalised marks are rounded half away from zero to 2 decimals. |
| **Absent candidates in normalisation.** | Only candidates with a scored sheet are counted. |
| **Tie after wrong answers and date of birth** (open question). | Application id, so ranking is total and deterministic. |
| **Result day: one IP, many people** (colleges, cyber cafés behind one address) vs per-IP rate limits. | Public lookups are limited per IP (30/min) to stop scraping; result day needs that limit raised or keyed differently (see operations). |
| **Payment after the registration window closes.** | Allowed for forms submitted before the window closed (the window controls submission, not payment). |
| **Photo after confirmation.** | Allowed; it supersedes the current admit card and queues the new one on the urgent lane. |
| **Centre cancelled: "don't disturb others" vs district preference.** | Only that centre's candidates move. Each keeps the exam time and district if any seat allows (same district and shift, then same district other shift), then their preferred districts, then any district. Existing seats are never renumbered: new seats come after the highest number used in each room. |

## 4. Architecture

```mermaid
flowchart LR
  C[Candidate / Admin / Hub / Department] -->|HTTPS| G[API gateway<br/>JWT, roles, rate limits,<br/>circuit breakers]
  PSIM[Payment gateway simulator] -->|signed webhook| G
  G --> APP[application]
  G --> PAY[payment]
  G --> ALLOC[allocation]
  G --> CARD[admitcard]
  G --> SCORE[scoring]
  APP -->|internal HTTP| PAY
  PAY -->|orders, status, refunds| PSIM
  subgraph Broker[RabbitMQ: events exchange + one queue per consumer, retry and DLQ per queue]
  end
  APP & PAY & ALLOC & CARD & SCORE -->|outbox relay| Broker
  Broker --> APP & ALLOC & CARD & SCORE
  Broker --> AW[allocation-worker]
  Broker --> CW[admitcard-worker]
  Broker --> SW[scoring-worker]
  APP --- DB1[(application DB)]
  PAY --- DB2[(payment DB)]
  ALLOC --- DB3[(allocation DB)]
  CARD --- DB4[(admitcard DB)]
  SCORE --- DB5[(scoring DB)]
  CW --> S3[(object store:<br/>photos, PDFs, sheet images)]
  SW --> S3
  G --> NOTIF[notification]
  Broker --> NOTIF
  NW[notification-worker] --> MSIM[SMS / WhatsApp simulator]
  MSIM -->|signed receipts| G
  NOTIF --- DB6[(notification DB)]
  NW --- DB6
  G --> RES[results]
  Broker --> RES
  RES -->|copy merit pages before publication| SCORE
  RES --- R
  G --- R[(Redis: rate limits, token versions,<br/>results read model)]
```

One candidate's path, all through events:

1. `application` registers the candidate (phone + email OTPs), takes the form and photo, and asks
   `payment` for an order (the fee is decided on the server).
2. `payment` creates the order at the provider; the provider's signed webhook comes back through the
   gateway; the order becomes PAID and `payment.succeeded.v1` is written to the outbox.
3. `application` confirms the form and emits `application.confirmed.v1`; `allocation`, `admitcard` and
   `scoring` each keep the copy they need.
4. After the window closes, an admin checks the demand report and commits an allocation run; the
   `allocation-worker` writes every seat in one transaction and emits `seat.allocated.v1` per candidate.
5. `admitcard` creates card v1 when it has both the candidate and the seat and queues a generation
   job; the `admitcard-worker` draws the PDF (photo + QR) and marks it READY.
6. After the exam, hubs upload sheet images to `scoring`; the `scoring-worker` reads and scores them
   against the shift's latest key; key revisions re-score; normalisation (with merit ranks) runs when
   everything is resolved and emits `scoring.normalised.v1`.
7. `results` copies that normalisation version into its Redis read model. An admin schedules the
   publication minute; from that second on, lookups are answered from Redis, whether or not scoring is up.

### Services and workers, and why these boundaries

| Component | Owns | Why separate |
|---|---|---|
| gateway | nothing persistent (Redis counters, token versions) | single public surface; security rules in one place |
| application | users, OTPs, application forms | identity and form data change together |
| payment | orders, provider events, refunds | money has its own consistency rules and must be swappable per provider; also serves objection fees |
| allocation (+ worker) | candidate copies, centres, runs, seats | heavy batch job; must be deterministic and isolated from form edits |
| admitcard (+ worker) | candidate/seat copies, card versions, PDFs | bursty CPU work (9 lakh PDFs) that scales on its own |
| scoring (+ worker) | sheets, keys, scores, normalisation, merit ranks | night-time ingest of ~2 lakh images, re-scoring sagas |
| results | Redis read model of published revisions | result day is ~20 lakh reads in an hour; it must scale out alone and not depend on scoring |
| notification (+ worker) | contacts (phones), campaigns, one row per message and channel | 9 lakh messages at a vendor's pace (2.5 hours of SMS); the only place besides the application service that holds phone numbers |

Workers are separate processes from their service's API, so a 9-lakh run never slows the API, and
`docker compose up --scale <worker>=N` scales them independently. Every service has its own database
and its own connection string; services never read each other's tables.

## 5. Decision records

**ADR-1 Microservices in one repository.** Independent processes, databases and containers; one repo
so a reviewer can run everything with one command and a change across services is one commit. Shared
code (`src/shared`) is infrastructure only (bus, outbox, inbox, logger, HTTP, resilience); no business
logic is shared.

**ADR-2 RabbitMQ, not Kafka.** Most of the work is task queues: per-message acks, retry with a
dead-letter queue, competing consumers that scale by adding copies, prefetch for back-pressure.
Kafka would need retries/DLQ built by hand, a poison message blocks a whole partition, and consumers
are capped by the partition count. Kafka's strength, replay, is covered by keeping history in Postgres
(outbox, versioned keys, scores, normalisation runs). At ~9 lakh candidates throughput is not the
deciding factor.

**ADR-3 Transactional outbox + idempotent inbox everywhere.** State and the event that announces it
are written in one transaction; a relay publishes unsent rows with publisher confirms
(`FOR UPDATE SKIP LOCKED`, so several relays can run). Consumers record the message id in
`processed_messages` in the same transaction as their work. Result: events can be late or duplicated
but never lost, and duplicates have no effect. Job requests (generate a card, re-score a shift) use
the same path, so a job can't be lost between "row created" and "job sent".

**ADR-4 Ack after work, retry queue, dead-letter queue.** A message is acked only after its handler
committed. Failures go to `<queue>.retry` (fixed TTL, so no head-of-line blocking), then back; after 3
attempts to `<queue>.dlq` with the last error. Where a human must act, the last failure also moves the
entity to a visible state (allocation run FAILED, sheet NEEDS_REVIEW with CORRUPT_IMAGE).

**ADR-5 Payment provider adapter; status query is the truth.** `PaymentProvider` (createOrder,
verifyWebhook, parseWebhook, fetchStatus, refund) isolates the provider. The order state machine is a
pure function; database partial unique indexes allow at most one PAID and one open order per
purpose+reference. Webhooks are verified over the raw bytes (HMAC-SHA256), deduplicated by event id,
and applied with the order row locked.

**ADR-6 Batch, deterministic allocation with a pure core.** `allocate()` has no I/O, randomness or
clock: fixed sort order, fixed tie-breakers, per-district pools with forward-only pointers (amortised
O(1) per seat, O(N log N) overall). The commit transaction checks for overfilled centre-shifts before
committing; a verify run recomputes and compares input/result hashes. One active run at a time
(partial unique index) and an advisory lock around seat writes.

**ADR-7 Versioned admit cards on two lanes.** Each change creates a new card version and supersedes the
old one in the same transaction (a partial unique index keeps one current card per candidate). Bulk
and urgent generation are separate queues consumed in parallel, so a reissue never waits behind the
bulk run. PDFs are stored under a fixed key per version, so a retried job overwrites the same file.

**ADR-8 Keys and scores as versioned data; re-scoring as a checkpointed saga.** A key revision is a new
row. Re-scoring runs in chunks of 500 by sheet id; each chunk's scores and the checkpoint commit
together, and `(sheet, key)` is unique, so a crash resumes without double scoring. Normalisation is a
separate, versioned step that records the exact key ids it used.

**ADR-8b Results from a read model, published by clock.** Each normalisation version is copied
(paged by rank) into Redis as soon as it exists, so on result day nothing is computed or read from
Postgres. A small publication schedule (revision, minute, reason) decides per request which revision
is live, so the switch happens at the exact second. Corrections are new revisions with a mandatory
reason; candidates see every revision they were shown. The read model can always be rebuilt from
scoring's versioned history.

**ADR-8c Objections reuse the payment service.** The scoring service owns objections and asks the
payment service for an `OBJECTION_FEE` order through the same internal client as application fees.
The experts' per-question decision is a final row; upheld objections emit `objection.upheld.v1`
(outbox) and the payment service creates at most one refund per order, performed by the reconciler with
a fixed idempotency key. The money truth is checked against the provider's ledger, not our tables.

**ADR-8d Notifications as a database queue with a shared rate.** One row per candidate, topic and
channel (unique), claimed with `SKIP LOCKED`; a Redis counter per clock second keeps all workers under
the vendor's 100/s; our row id is the vendor's idempotency key. Silent drops are detected by missing
delivery receipts and only those candidates get a WhatsApp message (the cost lever). A broker queue was
not used here because the state per message (sent, receipt, fallback) has to be queried anyway.

**ADR-8h Departments get every revision, signed and retried for days.** A publication is announced
with a fixed message id; the notification service turns it into one delivery row per department
(unique per revision) holding the selected list and what changed. Deliveries wait for the publication
minute, are signed with a timestamp (replay protection) and a delivery id (de-duplication), and are
retried with capped exponential back-off under a short lease, so a department that is down for a day
gets the correction when it comes back. Selection itself is simplified: departments take consecutive
merit bands in code order (reservations and preferences are out of scope).

**ADR-8g Attendance is ordered by when it was marked.** Centres may be offline, so marks carry the
device time they were made; per candidate the latest marking time wins (`ON CONFLICT ... WHERE newer`),
which makes late, out-of-order and repeated syncs safe. Attendance lives with the sheets in the scoring
service, because its only job is to decide whether a sheet may count; a person decides flagged sheets
(score after checking, or void).

**ADR-8e Changing an event's shape.** Event contracts live in `src/shared/contracts`, with a tolerant
reader that turns every version into one internal shape. The producer's versions are a runtime switch
(Redis flag): v1 → v1 and v2 side by side → v2. Consumers are upgraded to read both before the
producer changes; old v1-only consumers keep working while both are published; publishing both is
harmless because handlers are idempotent on content (the same seat twice changes nothing).

**ADR-8f History is enough to rebuild.** Scores per sheet and key, versioned keys, dates of birth and
each normalisation's exact key ids are kept forever. A merit list can be recomputed from them and
compared by hash; scores are summed in a fixed order so floating-point results are identical.

**ADR-9 Only the gateway knows JWTs.** Services trust identity headers only with the internal token,
and they are not published outside the Docker network. A token version in Redis lets a phone change
revoke all older tokens with one lookup per request.

**ADR-10 Injectable clock and trace ids.** Business code asks a `Clock`; a test-only endpoint moves it.
Every request, outbox row and message carries one trace id (AsyncLocalStorage), printed in JSON logs.

**ADR-11 Pragmatic infrastructure choices.** RustFS as the S3-compatible store (MinIO no longer
publishes free images); TypeScript runs through tsx (no build step to keep in sync); one image for
every service with a different entry command.

## 6. Invariants and where they are enforced

| Invariant | Enforced by |
|---|---|
| 1 Fee charged once; refund once | order state machine (`payment/stateMachine.ts`), partial unique indexes, webhook event dedup, row lock, fixed refund idempotency key, reconciler |
| 2 No centre-shift over capacity | pure allocator pools + overfill query inside the commit transaction (rollback on violation) |
| 3 Exactly one seat, same result on re-run | `seat_allocations` primary key on application id; deterministic allocator; verify runs |
| 4 No sheet lost or scored twice | sheet barcode primary key; content hash; `(sheet, key)` primary key on scores |
| 5 Every mark traceable | scores reference sheet + key; normalised scores reference run + key + sheet |
| 6 All sheets scored with final key before publish; no early results | normalisation waits for zero pending sheets and no running re-score; only normalised versions reach the read model; lookups refuse before the scheduled minute (Clock) |
| 7 No silent changes to published results | a published revision is never edited: a correction is a new revision with a mandatory reason; lookups return the full revision history; every department receives every revision with what changed |
| 8 Replaced card invalid everywhere | SUPERSEDED in the same transaction as the new version; QR verify answers REVOKED |
| 9 Notify at least once, no duplicate per channel | unique (candidate, topic, channel) rows; row id as the vendor's idempotency key; receipt timeout triggers the WhatsApp fallback |
| 10 Own data only | gateway roles + services use the caller id from the gateway, never an id from the URL |

## 7. Scenario status

| # | Scenario | Status | How it was verified |
|---|---|---|---|
| 1 | Duplicate/late payment callbacks | **Pass** | scenario runner (+ lying "failed" callback variant) |
| 2 | Allocate everyone, deterministic | **Pass** | scenario runner, property tests |
| 3 | Centre cancelled | **Pass** (notification part not built) | scenario runner: only that centre's candidates move (same district and shift first), everyone else's seat identical, cards reissued, old QR REVOKED; property test for the re-seating |
| 4 | Card worker killed mid-run | **Pass** | scenario runner (SIGKILL) |
| 5 | Photo updated after card | **Pass** | scenario runner: the reissued card was READY while 3,657 bulk cards were still queued; only that candidate regenerated |
| 6 | Downloads during generation | Partial | status endpoint (QUEUED/READY); no load test yet |
| 7 | Upload breaks, duplicate batch | **Pass** | scenario runner |
| 8 | Unreadable sheets to people | **Works** | runner scenarios 7 and 10 (review queue, manual resolution, normalisation waits) |
| 9 | Objections and refunds | **Pass** | scenario runner: 12,000 objections paid (with duplicate callbacks), a decision submitted three times, payment service crashed mid-refunds; the provider's ledger shows every upheld objection refunded exactly once and no rejected one refunded |
| 10 | Revised key | **Pass** | scenario runner |
| 11 | Scoring worker crashes mid re-score | **Pass** | scenario runner: worker killed after 500 of 2,181 sheets; resumed from the checkpoint, every sheet processed exactly once |
| 12 | Results at the exact minute, survive scoring outage | **Pass** | scenario runner (scoring + worker stopped before the minute) and load test (~3,950 lookups/s on one container, p99 47 ms) |
| 13 | 9 lakh SMS with drops, fallback channel | **Pass** (scaled to 3,000) | scenario runner: every candidate reached, the 51 silently dropped SMS reached on WhatsApp and nobody else, at most one message per phone per channel, vendor never above 100/s, worker crashed mid-run |
| 14 | Corrected revision to departments | **Pass** | scenario runner: a corrected revision (reason given) changed 1,887 ranks; 39 departments told at once, the one that was down retried and told when back; every department received both revisions exactly once, correctly signed; candidates see the history and reason |
| 15 | Late, out-of-order attendance | **Pass** | scenario runner: an older mark arriving later is ignored; a sheet of a candidate marked absent is flagged, not scored; a late "absent" pulls an already scored sheet out of the merit list; a corrected "present" puts it back; re-sending a batch changes nothing |
| 16 | Corrupt image | **Pass** | runner scenario 7 (dead-lettered, moved to review, rest unaffected) |
| 17 | Event shape change | **Pass** | scenario runner: seat.allocated moved v1 → v1+v2 → v2 with a runtime switch; a v1-only consumer kept working while both were published; one reissue per candidate despite two shapes; admit card and scoring agree with allocation for everyone |
| 18 | Rebuild merit list from history | **Pass** | scenario runner: the published merit list and its read model were deleted; the rebuild from scores, keys and dates of birth was byte-for-byte identical, and every lookup answered as before |

## 8. Tests

- **Unit and property-based** (`tests/`, vitest + fast-check): the allocator against hundreds of random
  centre layouts and candidate lists (no overfill, exactly once, accessibility, determinism under
  shuffled input, preference fairness); payment state machine; scoring, change explanation and
  normalisation, including the SD = 0 and rounding cases.
- **Scenario runner** (`src/scenarios/`): drives the running system through the gateway, injects
  faults (simulator switches, SIGKILL or stop through the Docker socket, broken/duplicate uploads,
  corrupt images, offline centres syncing late) and audits invariants directly in each service's
  database. 15 scenarios, 107 checks (1, 2, 3, 4, 5, 7, 9, 10, 11, 12, 13, 14, 15, 17, 18; 8 and 16 are
  covered inside 7, 10 and 15): **all 107 passed in one run on a freshly created stack** with
  `--seed demo --size 2000`. Earlier full runs found the issues listed under "Use of AI", which were
  fixed before this run.
- **Load test** (`src/loadtest/results.ts`): closed-loop virtual users against result lookups; reports
  throughput, status counts and p50/p95/p99 latency. Numbers are in [operations.md](operations.md).

## 9. Known bugs, gaps and trade-offs

- Centre cancellations and result publications don't start candidate notification campaigns
  automatically yet: an admin starts one per topic. Departments are told automatically.
- Department selection is simplified to consecutive merit bands per department; there is no pull
  endpoint for departments to list what they missed (they get every revision pushed until it lands).
- Attendance and a sheet being scored at the same instant for a candidate with no earlier mark could
  race; the reader re-checks attendance inside the scoring transaction and a later "absent" flags the
  sheet anyway, so the window is small, but it is not closed with a lock.
- A phone number changed after confirmation is not yet propagated to the notification service.
- The web portal (React + Vite) covers every flow (candidate journey, result lookup, QR verification,
  admin control room) but has had no accessibility audit, translations or end-to-end UI tests.
- Demo mode returns OTPs in the API response because SMS/email are simulated; production builds
  (`NODE_ENV=production`) have no test sink, so the codes never leave the server.
- Admit card downloads go through the service; production should hand out pre-signed URLs (see
  operations).
- An allocation can be committed once; incremental allocation for late confirmations is designed
  (same algorithm over remaining capacity) but not built.
- Simulators keep state in memory; restarting one forgets its orders and ledger.
- Outbox and processed-message tables are never pruned; production needs a retention job.
- Rate limiting is a fixed window (a burst at a window boundary can reach twice the limit).
- Circuit breakers are per process, not shared between gateway copies.
- The scenario runner resets exam data and mounts the Docker socket: test environments only.
- `application.confirmed.v1` carries the candidate's name (admit cards), date of birth (merit
  tie-break, result lookup) and phone (notifications only). Every consumer keeps only the fields it
  needs; email never leaves the application service. Production would encrypt PII in transit on the
  broker and at rest.
- Demo secrets (internal token, JWT secret, OTP pepper, store keys) are development defaults in
  `docker-compose.yml`; production values must come from the environment.

## 10. Use of AI

I built this with Claude Code (Anthropic) as a pair programmer. Before any code I set the rules:
microservices with a gateway, routes/controller/service/repository layering and SOLID, no dead code,
complexity checked on every loop, `Promise.all` for independent work, authentication, rate limiting
and circuit breakers at the gateway, public and internal endpoints separated. Design choices I made or
changed during the build: Prisma instead of Drizzle, payment as a separate service with a pluggable
provider, phone and email OTP verification with phone-change revocation, batch allocation after the
window instead of allocating at payment time, refusing to seat accessibility candidates upstairs when
ground-floor capacity is short.

The AI wrote most of the code. I reviewed each service's plan (tables, flows, edge cases) before it
was written and had the reasoning explained. Verification did not rely on reading code alone:
strict TypeScript, unit and property tests, end-to-end scripts through the gateway, and the scenario
runner, which audits the databases directly. The runner found real bugs that were then fixed:

- a payment callback that wrongly said "failed" was never corrected, because the reconciler only
  looked at CREATED orders;
- a repeated seat event returned early without making sure the candidate had an admit card;
- `pg_advisory_xact_lock` returns void, which Prisma could not read, failing every allocation commit
  (caught on the first live run; the run correctly went to FAILED after 3 attempts with nothing written);
- corrupt sheet images reached the dead-letter queue but stayed invisible to reviewers;
- provider callbacks were rate limited at the gateway (600 per minute per IP) during 12,000 objection
  payments: every order still ended PAID through the reconciler, but late, so the webhook limit was
  raised (the signature is what makes those calls trustworthy);
- the refund reconciler handled 100 refunds per 5 s tick, too slow for thousands of upheld objections;
  a full batch now triggers the next tick immediately;
- SMS rate limiting counted per clock second, so requests taken at the end of a second landed at the
  vendor in the next one and 100 were refused (they were retried and delivered); sending is now spread
  over 100 ms slots with 10% headroom.
