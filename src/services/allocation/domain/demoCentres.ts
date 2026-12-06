import type { CentreInput } from './allocate';

// Demo data: 450 centres over 30 districts (15 each), 200-1,200 seats per shift, about 10% on the
// ground floor, multiplied by `scale` so a laptop can run it. A seeded PRNG makes it identical
// on every machine, which keeps allocation results reproducible.

function mulberry32(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export const DISTRICTS = 30;
const CENTRES_PER_DISTRICT = 15;

export function demoCentres(scale: number, seed = 42): CentreInput[] {
  const rand = mulberry32(seed);
  const centres: CentreInput[] = [];
  for (let d = 1; d <= DISTRICTS; d++) {
    for (let i = 1; i <= CENTRES_PER_DISTRICT; i++) {
      const seats = Math.max(2, Math.round((200 + Math.floor(rand() * 11) * 100) * scale));
      const code = `D${String(d).padStart(2, '0')}C${String(i).padStart(2, '0')}`;
      centres.push({
        id: code,
        code,
        district: d,
        seatsPerShift: seats,
        groundFloorSeats: Math.max(2, Math.ceil(seats * 0.1)),
        cancelled: false,
      });
    }
  }
  return centres;
}
