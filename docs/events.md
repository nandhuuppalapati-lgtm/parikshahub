# Events and queues

## How messages flow

- Every message is written to the producing service's **outbox** table in the same transaction as
  the state change, then published by the outbox relay to the topic exchange **`events`** with
  publisher confirms. The routing key is the message type, e.g. `seat.allocated.v1`.
- Every consumer (or worker type) has **its own durable queue** bound to the types it needs. Two
  services interested in the same event each get their own copy.
- Message properties: `messageId` (unique, the outbox row id), `type`, `contentType: application/json`,
  header `x-trace-id` (the trace id of the request that caused it), `persistent: true`.

## Delivery guarantees and retry rules

| Rule | Detail |
|---|---|
| At least once | a message is acked only after the handler's transaction committed; a crash before the ack means redelivery |
| Idempotent consumers | handlers record `messageId` in `processed_messages` in the same transaction as their work (inbox); duplicates are skipped. Workers are idempotent by state (a card only goes QUEUED -> READY once, scores are unique per sheet and key) |
| Retry | on failure the message is copied to `<queue>.retry` (TTL 2 s, then dead-lettered back to `<queue>`), with header `x-attempt` |
| Dead letter | after 3 attempts it goes to `<queue>.dlq` with `x-last-error`; nothing behind it is blocked |
| Back-pressure | each consumer has a `prefetch` limit (unacked messages it may hold) |
| Ordering | not relied on. Consumers use versions (photo version, card version) or "whichever arrives second does the work" |
| Versioning | the version is part of the type (`*.v1`). A changed shape is published as `*.v2` alongside `*.v1` until every consumer has moved; consumers bind only to versions they understand |

## Catalogue

### Domain events

| Type | Producer | Consumers (queue) | Payload |
|---|---|---|---|
| `payment.succeeded.v1` | payment | application (`application.payment-events`) | `orderId`, `purpose` (APPLICATION_FEE / OBJECTION_FEE), `referenceId`, `payerId`, `amountPaise` |
| `payment.refunded.v1` | payment | none (audit trail) | `orderId`, `purpose`, `referenceId`, `amountPaise`, `reason` |
| `application.confirmed.v1` | application | allocation (`allocation.candidates`), admitcard (`admitcard.events`), scoring (`scoring.candidates`), notification (`notification.contacts`) | `applicationId`, `userId`, `phone`, `name`, `dob`, `districts[3]`, `needsAccessibility`, `needsScribe`, `submittedAt`, `photoKey`, `photoVersion`. Only the notification service keeps `phone` |
| `objection.upheld.v1` | scoring | payment (`payment.refund-requests`) | `purpose` (OBJECTION_FEE), `referenceId` (objection id), `reason`. The payment service creates at most one refund per order and performs it with a fixed idempotency key |
| `application.photo_updated.v1` | application | admitcard (`admitcard.events`) | `applicationId`, `photoKey`, `photoVersion` (consumers ignore a version not newer than what they have) |
| `seat.allocated.v1` | allocation | admitcard (`admitcard.events`), scoring (`scoring.candidates`) | `applicationId`, `centreId`, `centreCode`, `centreName`, `district`, `shift`, `seatNo`, `scribeSeatNo`, `groundFloor`, `runId` |
| `seat.allocated.v2` | allocation (when switched on) | admitcard, scoring (same queues; both versions are read) | `applicationId`, `runId`, `seat: { centre: { id, code, name, district }, shift, number, scribeNumber, groundFloor }` |

**Changing a shape (seat.allocated v1 → v2):** contracts and the tolerant reader are in
`src/shared/contracts/seatAllocated.ts`. Which versions allocation publishes is a runtime switch, the
Redis key `flags:seat.allocated.versions` (`v1`, `v1,v2` or `v2`; default from `SEAT_EVENT_VERSIONS`).
Order: upgrade consumers to read both → publish both → retire v1-only consumers → publish v2 only.
| `scoring.normalised.v1` | scoring | results (`results.normalised`) | `runId`, `version`, `keyIds[]`. The results service then pages through `GET /internal/merit/{version}` and fills its read model before anyone can see it |

### Job requests (also through the outbox)

| Type | Producer | Worker (queue) | Payload | Notes |
|---|---|---|---|---|
| `allocation.run_requested.v1` | allocation | allocation-worker (`allocation.runs`, prefetch 1) | `runId` | final failure marks the run FAILED |
| `admitcard.generate.bulk.v1` | admitcard | admitcard-worker (`admitcard.bulk`, prefetch 8) | `cardId`, `applicationId`, `version` | first cards after allocation |
| `admitcard.generate.urgent.v1` | admitcard | admitcard-worker (`admitcard.urgent`, prefetch 2) | same | reissues (photo/seat change); separate lane, never waits behind bulk |
| `scoring.sheet_received.v1` | scoring | scoring-worker (`scoring.sheets`, prefetch 10) | `sheetId` | final failure moves the sheet to review (CORRUPT_IMAGE) |
| `scoring.rescore_requested.v1` | scoring | scoring-worker (`scoring.rescore`, prefetch 1) | `keyId`, `shift`, `version` | checkpointed; resumes after a crash |
| `scoring.normalise_requested.v1` | scoring | scoring-worker (`scoring.normalise`, prefetch 1) | `reason` | waits (no-op) until all sheets are resolved |

Also consumed: `payment.succeeded.v1` by scoring (`scoring.payments`) for `OBJECTION_FEE` payments.

## Notifications (database queue, not the broker)

Messages to candidates are rows in the notification service's database (one per candidate, topic and
channel, unique), claimed by `notification-worker` copies with `FOR UPDATE SKIP LOCKED`. The send
rate is shared through Redis (one counter per channel per clock second, SMS 100/s), and our row id is
the vendor's idempotency key. A SENDING row older than the claim timeout belongs to a dead worker and is
claimed again; re-sending it to the vendor returns the same message id, so nothing is delivered twice.
An SMS without a delivery receipt after the receipt timeout (or failed) gets one WhatsApp row.

Vendor delivery receipts: `POST /api/notifications/webhooks/{sms|whatsapp}`, `x-sim-signature` = hex
HMAC-SHA256 of the raw body, body `{ messageId, status: "delivered" }`. An unknown message id answers
404 so the vendor retries (the receipt can arrive before we stored the id).

## Payment provider webhooks

- `POST /api/payments/webhooks/simulator` (public at the gateway, no user login).
- Header `x-sim-signature`: hex HMAC-SHA256 of the **raw request body** with the shared webhook
  secret. The gateway forwards the raw bytes unchanged; the payment service verifies them with a
  constant-time compare. Anything else is rejected with 401.
- Body: `eventId`, `orderId` (provider order), `paymentId`, `status` (`captured` / `failed`), `amountPaise`.
- The provider retries failed deliveries (5 attempts, exponential back-off). Duplicates are expected:
  the event id is recorded, and the order state machine ignores anything that does not move it forward.

## Department notifications

- `results.published.v1` (producer: results; consumer: notification, queue `notification.publications`),
  payload `{ revision, publishAt, reason }`. Its message id is fixed per revision
  (`results-published-<revision>`), so repeating a publication re-announces it without duplicates.
- The notification service reads the merit list of that revision, gives each department (in code order)
  its next `posts` ranks, and writes one delivery per department and revision (unique), with the list
  and what changed since the department's previous delivery. Deliveries are not attempted before
  `publishAt`.
- Delivery: `POST <department webhook>` with headers `x-ph-delivery` (id, for de-duplication),
  `x-ph-timestamp` (unix seconds) and `x-ph-signature` = hex HMAC-SHA256 of `"<timestamp>.<raw body>"`
  with the department's secret. Body: `{ department, revision, publishedAt, reason, selected: [{ applicationId, rank }], changes: { added, removed } | null }`.
- Anything but 2xx is retried with exponential back-off, capped at 30 minutes in production (seconds in
  the demo), for as long as it takes; an `ALERT` log line is written once a delivery is 6 hours late.
  Claims use a 60-second lease, so a crashed worker's deliveries are picked up by another.
- Not built: a pull endpoint where a department could list everything it missed.
