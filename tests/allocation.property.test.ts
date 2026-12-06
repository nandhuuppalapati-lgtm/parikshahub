import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { allocate, needsGroundFloor, relocate, SHIFTS, type CandidateInput, type CentreInput } from '../src/services/allocation/domain/allocate';
import { hashResult } from '../src/services/allocation/domain/hashing';

// Property-based tests: fast-check generates hundreds of random centre layouts and candidate lists
// (including equal application times and impossible preferences) and checks the invariants on each.

const DISTRICTS = [1, 2, 3, 4];
/** true about once in n draws */
const rarely = (n: number) => fc.integer({ min: 1, max: n }).map((x) => x === 1);

const centreArb = fc.record({
  district: fc.constantFrom(...DISTRICTS),
  seatsPerShift: fc.integer({ min: 2, max: 8 }),
  groundShare: fc.double({ min: 0, max: 1, noNaN: true }),
  cancelled: rarely(6),
});

const centresArb = fc.array(centreArb, { minLength: 1, maxLength: 6 }).map((list): CentreInput[] =>
  list.map((c, i) => ({
    id: `C${i}`,
    code: `C${String(i).padStart(2, '0')}`,
    district: c.district,
    seatsPerShift: c.seatsPerShift,
    groundFloorSeats: Math.round(c.seatsPerShift * c.groundShare),
    cancelled: c.cancelled,
  })));

const candidateArb = fc.record({
  districts: fc.shuffledSubarray([...DISTRICTS, 5], { minLength: 3, maxLength: 3 }), // 5 has no centres
  needsAccessibility: rarely(5),
  needsScribe: rarely(10),
  minute: fc.integer({ min: 0, max: 20 }), // few distinct times -> plenty of ties
});

const candidatesArb = fc.array(candidateArb, { maxLength: 120 }).map((list): CandidateInput[] =>
  list.map((c, i) => ({
    applicationId: `A${String(i).padStart(4, '0')}`,
    districts: c.districts,
    needsAccessibility: c.needsAccessibility,
    needsScribe: c.needsScribe,
    submittedAt: new Date(Date.UTC(2026, 0, 1, 0, c.minute)),
  })));

describe('allocate() invariants', () => {
  it('never overfills a centre-shift and never reuses a seat number', () => {
    fc.assert(fc.property(centresArb, candidatesArb, (centres, candidates) => {
      const { seats } = allocate(candidates, centres);
      const capacity = new Map(centres.map((c) => [c.id, c]));
      const used = new Map<string, Set<number>>();
      for (const s of seats) {
        const centre = capacity.get(s.centreId)!;
        expect(centre.cancelled).toBe(false);
        expect(SHIFTS).toContain(s.shift);
        const key = `${s.centreId}|${s.shift}`;
        const taken = used.get(key) ?? new Set<number>();
        for (const n of [s.seatNo, s.scribeSeatNo].filter((x): x is number => x !== null)) {
          expect(n).toBeGreaterThanOrEqual(1);
          expect(n).toBeLessThanOrEqual(centre.seatsPerShift);
          expect(taken.has(n)).toBe(false);
          taken.add(n);
        }
        used.set(key, taken);
      }
    }), { numRuns: 300 });
  });

  it('places every candidate exactly once (seated or listed as unplaced)', () => {
    fc.assert(fc.property(centresArb, candidatesArb, (centres, candidates) => {
      const { seats, unplaced } = allocate(candidates, centres);
      const ids = [...seats.map((s) => s.applicationId), ...unplaced.map((u) => u.applicationId)];
      expect(new Set(ids).size).toBe(ids.length);
      expect(ids.length).toBe(candidates.length);
    }), { numRuns: 300 });
  });

  it('seats accessibility candidates only on the ground floor, with the scribe in the same room', () => {
    fc.assert(fc.property(centresArb, candidatesArb, (centres, candidates) => {
      const byId = new Map(candidates.map((c) => [c.applicationId, c]));
      for (const s of allocate(candidates, centres).seats) {
        const c = byId.get(s.applicationId)!;
        if (needsGroundFloor(c)) expect(s.groundFloor).toBe(true);
        expect(s.scribeSeatNo === null).toBe(!c.needsScribe);
      }
    }), { numRuns: 300 });
  });

  it('is deterministic: the same input in any order gives the same result', () => {
    fc.assert(fc.property(centresArb, candidatesArb, fc.integer(), (centres, candidates, seed) => {
      const shuffled = fc.sample(fc.shuffledSubarray(candidates, { minLength: candidates.length, maxLength: candidates.length }), { numRuns: 1, seed })[0];
      const reversedCentres = [...centres].reverse();
      expect(hashResult(allocate(shuffled, reversedCentres))).toBe(hashResult(allocate(candidates, centres)));
    }), { numRuns: 200 });
  });

  it('re-seats a cancelled centre without exceeding capacity, reusing a seat, or breaking accessibility', () => {
    fc.assert(fc.property(centresArb, candidatesArb, (centres, candidates) => {
      const open = centres.filter((c) => !c.cancelled);
      if (open.length < 2) return;
      const { seats } = allocate(candidates, open);
      const victim = open[0];
      const displacedIds = new Set(seats.filter((s) => s.centreId === victim.id).map((s) => s.applicationId));
      const stay = seats.filter((s) => s.centreId !== victim.id);
      const usage = new Map<string, number>();
      for (const s of stay) {
        const k = `${s.centreId}|${s.shift}|${s.groundFloor}`;
        usage.set(k, Math.max(usage.get(k) ?? 0, s.scribeSeatNo ?? s.seatNo));
      }
      const after = open.map((c) => (c.id === victim.id ? { ...c, cancelled: true } : c));
      const byId = new Map(candidates.map((c) => [c.applicationId, c]));
      const districtOf = new Map(open.map((c) => [c.id, c.district]));
      const displaced = seats.filter((s) => displacedIds.has(s.applicationId))
        .map((s) => ({ ...byId.get(s.applicationId)!, district: districtOf.get(s.centreId)!, shift: s.shift }));
      const { moves, unplaced } = relocate(displaced, after, [...usage].map(([k, maxSeatNo]) => {
        const [centreId, shift, ground] = k.split('|');
        return { centreId, shift: Number(shift), groundFloor: ground === 'true', maxSeatNo };
      }));

      expect(moves.length + unplaced.length).toBe(displaced.length);
      expect(moves.every((m) => m.centreId !== victim.id)).toBe(true);
      const taken = new Map<string, Set<number>>();
      for (const s of [...stay, ...moves]) {
        const k = `${s.centreId}|${s.shift}`;
        const set = taken.get(k) ?? new Set<number>();
        for (const n of [s.seatNo, s.scribeSeatNo].filter((x): x is number => x !== null)) {
          expect(set.has(n)).toBe(false);
          expect(n).toBeLessThanOrEqual(open.find((c) => c.id === s.centreId)!.seatsPerShift);
          set.add(n);
        }
        taken.set(k, set);
      }
      for (const m of moves) if (needsGroundFloor(byId.get(m.applicationId)!)) expect(m.groundFloor).toBe(true);
    }), { numRuns: 300 });
  });

  it('respects preference first: nobody sits in their 1st-choice district ahead of an earlier applicant who wanted it first', () => {
    fc.assert(fc.property(centresArb, candidatesArb, (centres, candidates) => {
      // Only general candidates compete for the same pool, so check fairness among them.
      const general = candidates.filter((c) => !needsGroundFloor(c));
      const { seats } = allocate(general, centres);
      const districtOf = new Map(centres.map((c) => [c.id, c.district]));
      const seatedIn = new Map(seats.map((s) => [s.applicationId, districtOf.get(s.centreId)!]));
      for (const a of general) {
        if (seatedIn.get(a.applicationId) === a.districts[0]) continue; // got 1st choice
        // a did not get its 1st choice: nobody who applied later may hold a 1st-choice seat there
        for (const b of general) {
          const later = b.submittedAt > a.submittedAt || (+b.submittedAt === +a.submittedAt && b.applicationId > a.applicationId);
          if (later && b.districts[0] === a.districts[0]) expect(seatedIn.get(b.applicationId)).not.toBe(a.districts[0]);
        }
      }
    }), { numRuns: 300 });
  });
});
