import { createHash } from 'node:crypto';
import { QUESTIONS, type SheetImage } from '../../services/scoring/domain/sheetImage';

// Deterministic demo exam content: the same seed always gives the same answer keys and the same
// filled-in sheets, so scenario runs are repeatable.

const OPTIONS = ['A', 'B', 'C', 'D'] as const;
type Option = (typeof OPTIONS)[number];

export function prng(seedText: string): () => number {
  let a = createHash('sha256').update(seedText).digest().readUInt32LE(0);
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** The "true" answers of a shift's paper: one option per question. */
export function demoKey(shift: number, seed = 'parikshahub'): Option[][] {
  const rand = prng(`${seed}:key:${shift}`);
  return Array.from({ length: QUESTIONS }, () => [OPTIONS[Math.floor(rand() * 4)]]);
}

/** A filled sheet: each candidate has a "skill" level; ~10% blanks; otherwise right with p = skill. */
export function demoSheet(applicationId: string, shift: number, readable: boolean, seed = 'parikshahub'): SheetImage {
  const rand = prng(`${seed}:sheet:${applicationId}`);
  const key = demoKey(shift, seed);
  const skill = 0.3 + rand() * 0.6;
  const responses = key.map(([right]) => {
    if (rand() < 0.1) return null;
    return rand() < skill ? right : OPTIONS[Math.floor(rand() * 4)];
  });
  return { sheetId: sheetIdFor(applicationId), applicationId, shift, readable, responses };
}

export const sheetIdFor = (applicationId: string) => `SH-${applicationId}`;
