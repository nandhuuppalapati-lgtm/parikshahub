import { randomUUID } from 'node:crypto';
import { Redis } from 'ioredis';
import { Pool } from 'pg';
import { config, databaseUrl } from '../shared/config';
import { RabbitBus } from '../shared/messaging/rabbit';
import { S3Storage } from '../shared/storage/s3';

// Everything a scenario needs to drive the running system and audit it afterwards.
// Actions go through the public gateway like real users; invariant checks read the databases
// directly (read-only auditor), so a check never trusts the API it is checking.

export interface CheckResult {
  scenario: string;
  name: string;
  ok: boolean;
  detail?: string;
}

export type Db = 'application' | 'payment' | 'allocation' | 'admitcard' | 'scoring' | 'notification';

export class ScenarioContext {
  readonly results: CheckResult[] = [];
  readonly gateway = process.env.GATEWAY_URL ?? 'http://localhost:8080';
  readonly paymentSim = process.env.PAYMENT_SIM_URL ?? 'http://localhost:4100';
  readonly scoringUrl = process.env.SCORING_URL ?? 'http://localhost:4005';
  readonly resultsUrl = process.env.RESULTS_URL ?? 'http://localhost:4006';
  readonly messagingSim = process.env.MESSAGING_SIM_URL ?? 'http://localhost:4200';
  readonly departmentSim = process.env.DEPARTMENT_SIM_URL ?? 'http://localhost:4300';
  readonly rabbitMgmt = process.env.RABBIT_MGMT_URL ?? 'http://ph:ph@localhost:15672';
  readonly password = process.env.DEMO_STAFF_PASSWORD ?? 'Demo@12345';
  readonly redis = new Redis(config.redisUrl);
  private readonly pools = new Map<Db, Pool>();
  private readonly tokens = new Map<string, string>();
  private bus?: RabbitBus;
  private storage?: S3Storage;
  scenario = '';

  constructor(readonly seed: string, readonly size: number) {}

  check(name: string, ok: boolean, detail?: unknown): void {
    this.results.push({ scenario: this.scenario, name, ok, detail: detail === undefined ? undefined : typeof detail === 'string' ? detail : JSON.stringify(detail) });
    console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${name}${detail === undefined ? '' : `  (${typeof detail === 'string' ? detail : JSON.stringify(detail)})`}`);
  }

  /** Calls the public API. Returns status and parsed body; never throws on 4xx/5xx. */
  async api(method: string, path: string, opts: { token?: string; body?: unknown; raw?: Buffer; contentType?: string } = {}) {
    const headers: Record<string, string> = {};
    if (opts.token) headers.authorization = `Bearer ${opts.token}`;
    if (opts.body !== undefined) headers['content-type'] = 'application/json';
    if (opts.raw) headers['content-type'] = opts.contentType ?? 'application/octet-stream';
    const res = await fetch(`${this.gateway}/api${path}`, {
      method, headers, body: opts.raw ? new Uint8Array(opts.raw) : opts.body === undefined ? undefined : JSON.stringify(opts.body),
    });
    const text = await res.text();
    let body: any = text;
    try { body = JSON.parse(text); } catch { /* not JSON (e.g. a PDF) */ }
    return { status: res.status, body };
  }

  async staffToken(username: 'admin' | 'hub1' | 'centre1'): Promise<string> {
    const cached = this.tokens.get(username);
    if (cached) return cached;
    const r = await this.api('POST', '/auth/staff/login', { body: { username, password: this.password } });
    if (r.status !== 200) throw new Error(`login ${username} failed: ${r.status}`);
    this.tokens.set(username, r.body.token);
    return r.body.token;
  }

  async admin(method: string, path: string, body?: unknown) {
    return this.api(method, path, { token: await this.staffToken('admin'), body });
  }

  /** A simulator's test controls (fault switches, ledger). */
  async sim(method: string, path: string, body?: unknown) {
    const res = await fetch(`${this.paymentSim}${path}`, {
      method, headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body),
    });
    return res.json();
  }

  /** Read-only audit query against a service's database. */
  async sql<T = any>(db: Db, query: string, params: unknown[] = []): Promise<T[]> {
    let pool = this.pools.get(db);
    if (!pool) this.pools.set(db, (pool = new Pool({ connectionString: databaseUrl(db), max: 2 })));
    return (await pool.query(query, params)).rows as T[];
  }

  async one<T = any>(db: Db, query: string, params: unknown[] = []): Promise<T> {
    return (await this.sql<T>(db, query, params))[0];
  }

  /** The OTP the (simulated) SMS/email carried, from the application service's test sink. */
  async otp(destination: string, purpose: string): Promise<string> {
    const code = await this.redis.get(`test:otp:${purpose}:${destination}`);
    if (!code) throw new Error(`no OTP for ${destination}`);
    return code;
  }

  /** Messages waiting in every queue (or only those matching `filter`), from the RabbitMQ management API. */
  async queueDepths(filter?: RegExp): Promise<Record<string, number>> {
    const queues = await (await this.mgmt('GET', '/api/queues')).json() as { name: string; messages: number }[];
    return Object.fromEntries(queues.filter((q) => !filter || filter.test(q.name)).map((q) => [q.name, q.messages ?? 0]));
  }

  async purgeQueue(name: string): Promise<void> {
    await this.mgmt('DELETE', `/api/queues/%2F/${encodeURIComponent(name)}/contents`);
  }

  /** Publishes an event as a service's outbox relay would (for data the runner seeded directly). */
  async publish(type: string, payload: unknown): Promise<void> {
    await (await this.busReady()).publish({ messageId: randomUUID(), type, payload });
  }

  /** A stand-in consumer (e.g. an old service that only understands v1): counts what it receives. */
  async listen(queue: string, bindings: string[]): Promise<{ received: () => number }> {
    let n = 0;
    await (await this.busReady()).consume({ queue, bindings, prefetch: 100 }, async () => { n++; });
    return { received: () => n };
  }

  private async busReady(): Promise<RabbitBus> {
    if (!this.bus) {
      this.bus = new RabbitBus();
      await this.bus.connect();
    }
    return this.bus;
  }

  /** RabbitMQ management API call (credentials taken from RABBIT_MGMT_URL). */
  private mgmt(method: string, path: string): Promise<Response> {
    const base = new URL(this.rabbitMgmt);
    const auth = Buffer.from(`${decodeURIComponent(base.username)}:${decodeURIComponent(base.password)}`).toString('base64');
    return fetch(`${base.protocol}//${base.host}${path}`, { method, headers: { authorization: `Basic ${auth}` } });
  }

  /** Removes a queue the runner created (and its retry/dead-letter companions). */
  async deleteQueues(queue: string): Promise<void> {
    await Promise.all([queue, `${queue}.retry`, `${queue}.dlq`].map((q) => this.mgmt('DELETE', `/api/queues/%2F/${encodeURIComponent(q)}`)));
  }

  async putObject(key: string, body: Buffer, contentType: string): Promise<void> {
    if (!this.storage) {
      this.storage = new S3Storage();
      await this.storage.init();
    }
    await this.storage.put(key, body, contentType);
  }

  /** Polls until `done()` is true. Throws with the label after the timeout. */
  async waitFor(label: string, done: () => Promise<boolean>, timeoutMs = 120_000, everyMs = 500): Promise<void> {
    const end = Date.now() + timeoutMs;
    while (Date.now() < end) {
      if (await done()) return;
      await new Promise((r) => setTimeout(r, everyMs));
    }
    throw new Error(`timed out waiting for: ${label}`);
  }

  async close(): Promise<void> {
    await this.bus?.close();
    this.redis.disconnect();
    await Promise.all([...this.pools.values()].map((p) => p.end()));
  }
}
