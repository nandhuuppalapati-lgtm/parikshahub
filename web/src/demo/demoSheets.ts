// Demo scanner: the hub console has no real OMR scanner, so it produces "scanned images" in the
// format the scoring service reads (a header line + JSON; see src/services/scoring/domain/sheetImage.ts).
// Answers are deterministic per candidate and lean towards demoKey(), so marks vary realistically.

const QUESTIONS = 150;
const OPTIONS = ['A', 'B', 'C', 'D'] as const;
const MAGIC = 'PHSHEET1\n';

/** Small seeded PRNG (mulberry32 over a string hash): same text, same sequence. */
function prng(text: string): () => number {
  let a = 0;
  for (let i = 0; i < text.length; i++) a = (Math.imul(a, 31) + text.charCodeAt(i)) | 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** The demo "true answers" of a shift's paper (the admin publishes these as the provisional key). */
export function demoKey(shift: number): string[][] {
  const rand = prng(`portal-key-${shift}`);
  return Array.from({ length: QUESTIONS }, () => [OPTIONS[Math.floor(rand() * 4)]]);
}

export interface DemoSheet {
  sheetId: string;
  bytes: Uint8Array;
}

export function demoSheet(applicationId: string, shift: number, readable: boolean): DemoSheet {
  const rand = prng(`portal-sheet-${applicationId}`);
  const key = demoKey(shift);
  const skill = 0.3 + rand() * 0.6;
  const responses = key.map(([right]) => (rand() < 0.1 ? null : rand() < skill ? right : OPTIONS[Math.floor(rand() * 4)]));
  const sheetId = `SH-${applicationId}`;
  const json = JSON.stringify({ sheetId, applicationId, shift, readable, responses });
  return { sheetId, bytes: new TextEncoder().encode(MAGIC + json) };
}
