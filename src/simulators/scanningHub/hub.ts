import { config } from '../../shared/config';
import { encodeSheetImage } from '../../services/scoring/domain/sheetImage';
import { demoSheet, prng, sheetIdFor } from './demoExam';

// A scanning hub on a bad network: uploads answer-sheet images in batches, survives a dropped
// connection by asking the server what already arrived, and may upload a batch twice.

export interface HubOptions {
  gatewayUrl: string;
  scoringUrl: string; // internal address, for the test-only roster
  password: string;
  limit: number;
  batchSize: number;
  breakAfter: number; // first batch "drops" after this many sheets, then resumes (0 = never)
  duplicate: boolean; // upload the first batch again in full at the end
  unreadable: number; // share of sheets the machine can't read
  corrupt: number; // the first N sheets are garbage bytes
  seed: string;
}

export interface HubResult {
  sheets: number;
  batches: number;
  stored: number;
  duplicates: number;
  resumedBatches: number;
  unreadable: number;
  corrupt: number;
  duplicateBatchSize: number;
}

const PARALLEL = 8;

async function json(res: Response) {
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`${res.status} ${JSON.stringify(body)}`);
  return body;
}

/**
 * A well-behaved client: on 429 (rate limited) or 503 (dependency down) it waits as told by
 * retry-after (or backs off) and tries again, instead of failing the whole batch.
 */
async function send(url: string, init: RequestInit, attempts = 8): Promise<Response> {
  for (let i = 1; ; i++) {
    const res = await fetch(url, init);
    if ((res.status !== 429 && res.status !== 503) || i >= attempts) return res;
    const wait = Number(res.headers.get('retry-after')) * 1000 || 500 * 2 ** i;
    await res.arrayBuffer();
    await new Promise((r) => setTimeout(r, Math.min(wait, 30_000)));
  }
}

export async function runHub(o: HubOptions): Promise<HubResult> {
  const api = `${o.gatewayUrl}/api`;
  const { token } = await json(await fetch(`${api}/auth/staff/login`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: 'hub1', password: o.password }),
  }));
  const auth = { authorization: `Bearer ${token}` };

  const roster: { applicationId: string; shift: number }[] = await json(await fetch(
    `${o.scoringUrl}/__test/roster?limit=${o.limit}`, { headers: { 'x-internal-token': config.internalToken } }));

  const rand = prng(`${o.seed}:hub`);
  let unreadable = 0;
  const sheets = roster.map((c, i) => {
    if (i < o.corrupt) return { sheetId: sheetIdFor(c.applicationId), bytes: Buffer.from(`garbage-${i}-${'x'.repeat(50)}`) };
    const readable = rand() >= o.unreadable;
    if (!readable) unreadable++;
    return { sheetId: sheetIdFor(c.applicationId), bytes: encodeSheetImage(demoSheet(c.applicationId, c.shift, readable, o.seed)) };
  });

  const batches = Array.from({ length: Math.ceil(sheets.length / o.batchSize) }, (_, b) => ({
    id: `B-${o.seed}-${b + 1}`, sheets: sheets.slice(b * o.batchSize, (b + 1) * o.batchSize),
  }));
  const tally = { stored: 0, duplicates: 0, resumedBatches: 0 };

  // Sends up to `stopAfter` sheets, PARALLEL at a time (Promise.all per group).
  const upload = async (batchId: string, list: typeof sheets, stopAfter = Infinity) => {
    let sent = 0;
    for (let i = 0; i < list.length && sent < stopAfter; i += PARALLEL) {
      const group = list.slice(i, i + Math.min(PARALLEL, stopAfter - sent));
      const outcomes = await Promise.all(group.map(async (s) => (await json(await send(
        `${api}/scanning/batches/${batchId}/sheets/${s.sheetId}`,
        { method: 'PUT', headers: { ...auth, 'content-type': 'application/octet-stream' }, body: new Uint8Array(s.bytes) },
      ))).outcome as string));
      for (const o of outcomes) o === 'STORED' ? tally.stored++ : tally.duplicates++;
      sent += group.length;
    }
  };

  for (const [index, batch] of batches.entries()) {
    await json(await send(`${api}/scanning/batches`, {
      method: 'POST', headers: { ...auth, 'content-type': 'application/json' },
      body: JSON.stringify({ batchId: batch.id, expected: batch.sheets.length }),
    }));
    if (index === 0 && o.breakAfter > 0) {
      await upload(batch.id, batch.sheets, o.breakAfter); // ...then the connection drops
      tally.resumedBatches++;
    }
    // Resume: ask what the server already has, send only the rest.
    const status = await json(await send(`${api}/scanning/batches/${batch.id}`, { headers: auth }));
    const have = new Set<string>(status.received);
    await upload(batch.id, batch.sheets.filter((s) => !have.has(s.sheetId)));
  }

  const duplicateBatchSize = o.duplicate && batches[0] ? batches[0].sheets.length : 0;
  if (duplicateBatchSize) await upload(batches[0].id, batches[0].sheets);

  return { sheets: sheets.length, batches: batches.length, ...tally, unreadable, corrupt: Math.min(o.corrupt, sheets.length), duplicateBatchSize };
}
