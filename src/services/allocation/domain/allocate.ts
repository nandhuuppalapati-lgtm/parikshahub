// Seat allocation as one pure, deterministic function: same input -> same output, always.
// No database, no clock, no randomness; easy to test with thousands of generated inputs.
//
// Rules (from the brief, our interpretation documented in docs/solution.md):
//  - Preference first, then application time: round 1 tries EVERY candidate's 1st district (in
//    application-time order), round 2 their 2nd, round 3 their 3rd, so nobody's 2nd choice can take
//    a seat before everyone's 1st choice was tried. Leftovers go to any district with space.
//  - Accessibility is a hard constraint: those candidates are placed first (Phase A), only on
//    ground-floor seats. Everyone else (Phase B) uses normal seats, then whatever ground-floor seats
//    are left after Phase A. A scribe needs a second seat in the same room.
//  - Ties in application time are broken by application id.
//
// Complexity: sort O(N log N); each placement is amortised O(1) (a per-pool pointer only moves
// forward, because seats are only ever taken during a run); fallback is O(P * D) for P leftovers and
// D = 30 districts. Memory O(N + C) for N candidates and C centre-shift slots.

export const SHIFTS = [1, 2, 3] as const;

export interface CandidateInput {
  applicationId: string;
  districts: number[]; // preferences in order
  needsAccessibility: boolean;
  needsScribe: boolean;
  submittedAt: Date;
}

export interface CentreInput {
  id: string;
  code: string;
  district: number;
  seatsPerShift: number;
  groundFloorSeats: number; // per shift, included in seatsPerShift
  cancelled: boolean;
}

export interface Seat {
  applicationId: string;
  centreId: string;
  shift: number;
  seatNo: number;
  scribeSeatNo: number | null;
  groundFloor: boolean;
}

export interface Unplaced {
  applicationId: string;
  reason: 'NO_ACCESSIBLE_SEAT' | 'NO_SEAT';
}

export interface AllocationResult {
  seats: Seat[];
  unplaced: Unplaced[];
}

interface Slot {
  centreId: string;
  shift: number;
  groundFloor: boolean;
  nextSeatNo: number;
  free: number;
}

/** Ordered slots plus a pointer to the first slot that may still have a free seat. */
class Pool {
  private first = 0;

  constructor(private readonly slots: Slot[]) {}

  /** First slot (in fixed order) with at least `n` free seats in the same room. */
  find(n: number): Slot | undefined {
    while (this.first < this.slots.length && this.slots[this.first].free === 0) this.first++;
    for (let i = this.first; i < this.slots.length; i++) {
      if (this.slots[i].free >= n) return this.slots[i]; // for n = 1 this returns on the first check
    }
    return undefined;
  }
}

export const needsGroundFloor = (c: CandidateInput) => c.needsAccessibility || c.needsScribe;
export const seatsNeeded = (c: CandidateInput) => (c.needsScribe ? 2 : 1);

/** Fixed processing order: application time, then application id. */
export function byApplicationTime(a: CandidateInput, b: CandidateInput): number {
  const t = a.submittedAt.getTime() - b.submittedAt.getTime();
  if (t !== 0) return t;
  return a.applicationId < b.applicationId ? -1 : a.applicationId > b.applicationId ? 1 : 0;
}

export function allocate(candidates: CandidateInput[], centres: CentreInput[]): AllocationResult {
  // Build slots in a fixed order: district, centre code, shift. Ground seats are numbered 1..G,
  // normal seats G+1..S in each centre-shift, so seat numbers never collide.
  const open = centres.filter((c) => !c.cancelled).sort((a, b) => a.district - b.district || (a.code < b.code ? -1 : 1));
  const accessible = new Map<number, Slot[]>();
  const normal = new Map<number, Slot[]>();
  for (const c of open) {
    for (const shift of SHIFTS) {
      const ground: Slot = { centreId: c.id, shift, groundFloor: true, nextSeatNo: 1, free: c.groundFloorSeats };
      const upper: Slot = { centreId: c.id, shift, groundFloor: false, nextSeatNo: c.groundFloorSeats + 1, free: c.seatsPerShift - c.groundFloorSeats };
      push(accessible, c.district, ground);
      push(normal, c.district, upper);
    }
  }
  const districts = [...new Set(open.map((c) => c.district))].sort((a, b) => a - b);
  // General pool = normal slots, then the SAME ground slot objects (only what Phase A left over).
  const groundPools = new Map(districts.map((d) => [d, new Pool(accessible.get(d) ?? [])]));
  const generalPools = new Map(districts.map((d) => [d, new Pool([...(normal.get(d) ?? []), ...(accessible.get(d) ?? [])])]));

  const ordered = [...candidates].sort(byApplicationTime);
  const seats: Seat[] = [];
  const unplaced: Unplaced[] = [];

  const place = (list: CandidateInput[], pools: Map<number, Pool>, reason: Unplaced['reason']) => {
    let pending = list;
    for (let round = 0; round < 3; round++) {
      const next: CandidateInput[] = [];
      for (const c of pending) {
        const pool = pools.get(c.districts[round]);
        if (!pool || !take(c, pool)) next.push(c);
      }
      pending = next;
    }
    for (const c of pending) {
      if (!districts.some((d) => take(c, pools.get(d)!))) unplaced.push({ applicationId: c.applicationId, reason });
    }
  };

  const take = (c: CandidateInput, pool: Pool): boolean => {
    const n = seatsNeeded(c);
    const slot = pool.find(n);
    if (!slot) return false;
    seats.push({
      applicationId: c.applicationId,
      centreId: slot.centreId,
      shift: slot.shift,
      seatNo: slot.nextSeatNo,
      scribeSeatNo: n === 2 ? slot.nextSeatNo + 1 : null,
      groundFloor: slot.groundFloor,
    });
    slot.nextSeatNo += n;
    slot.free -= n;
    return true;
  };

  place(ordered.filter(needsGroundFloor), groundPools, 'NO_ACCESSIBLE_SEAT'); // Phase A
  place(ordered.filter((c) => !needsGroundFloor(c)), generalPools, 'NO_SEAT'); // Phase B
  return { seats, unplaced };
}

function push<K, V>(map: Map<K, V[]>, key: K, value: V): void {
  const list = map.get(key);
  if (list) list.push(value);
  else map.set(key, [value]);
}

// ---------------------------------------------------------------------------------------------
// Centre cancelled: move ONLY its candidates, without touching anyone else's seat.

/** Highest seat number already used in a centre-shift, separately for ground-floor and upper seats. */
export interface SlotUsage {
  centreId: string;
  shift: number;
  groundFloor: boolean;
  maxSeatNo: number;
}

export type MoveKind = 'SAME_DISTRICT_SAME_SHIFT' | 'SAME_DISTRICT_OTHER_SHIFT' | 'PREFERRED_DISTRICT' | 'ANY_DISTRICT';

export interface Move extends Seat {
  kind: MoveKind;
}

/**
 * Re-seats the candidates of a cancelled centre. Existing seats are never moved: new seats are taken
 * after the highest number already used in each slot (allocation numbers seats consecutively).
 * Order of preference for each candidate (in application-time order): same district and shift,
 * same district other shift, their preferred districts, any district. Accessibility needs stay hard.
 * O(P * S) for P displaced candidates and S open slots: P is one centre's worth (at most ~3,600).
 */
export function relocate(
  displaced: (CandidateInput & { district: number; shift: number })[],
  centres: CentreInput[],
  usage: SlotUsage[],
): { moves: Move[]; unplaced: Unplaced[] } {
  const used = new Map(usage.map((u) => [`${u.centreId}|${u.shift}|${u.groundFloor}`, u.maxSeatNo]));
  const open = centres.filter((c) => !c.cancelled).sort((a, b) => a.district - b.district || (a.code < b.code ? -1 : 1));
  const slots: (Slot & { district: number })[] = [];
  for (const c of open) {
    for (const shift of SHIFTS) {
      const groundUsed = used.get(`${c.id}|${shift}|true`) ?? 0;
      const upperUsed = used.get(`${c.id}|${shift}|false`) ?? c.groundFloorSeats;
      slots.push({ centreId: c.id, shift, groundFloor: true, district: c.district, nextSeatNo: groundUsed + 1, free: c.groundFloorSeats - groundUsed });
      slots.push({ centreId: c.id, shift, groundFloor: false, district: c.district, nextSeatNo: upperUsed + 1, free: c.seatsPerShift - upperUsed });
    }
  }
  const districts = [...new Set(open.map((c) => c.district))];

  const moves: Move[] = [];
  const unplaced: Unplaced[] = [];
  for (const c of [...displaced].sort(byApplicationTime)) {
    const n = seatsNeeded(c);
    const ground = needsGroundFloor(c);
    // Accessibility candidates only on the ground floor; others prefer upper seats, then leftover ground.
    const fits = (s: (typeof slots)[number]) => s.free >= n && (!ground || s.groundFloor);
    const pick = (pred: (s: (typeof slots)[number]) => boolean) =>
      slots.find((s) => pred(s) && fits(s) && !s.groundFloor) ?? slots.find((s) => pred(s) && fits(s));
    const tries: [MoveKind, (s: (typeof slots)[number]) => boolean][] = [
      ['SAME_DISTRICT_SAME_SHIFT', (s) => s.district === c.district && s.shift === c.shift],
      ['SAME_DISTRICT_OTHER_SHIFT', (s) => s.district === c.district],
      ...c.districts.map((d): [MoveKind, (s: (typeof slots)[number]) => boolean] => ['PREFERRED_DISTRICT', (s) => s.district === d]),
      ['ANY_DISTRICT', (s) => districts.includes(s.district)],
    ];
    let placed = false;
    for (const [kind, pred] of tries) {
      const slot = pick(pred);
      if (!slot) continue;
      moves.push({
        applicationId: c.applicationId, centreId: slot.centreId, shift: slot.shift, seatNo: slot.nextSeatNo,
        scribeSeatNo: n === 2 ? slot.nextSeatNo + 1 : null, groundFloor: slot.groundFloor, kind,
      });
      slot.nextSeatNo += n;
      slot.free -= n;
      placed = true;
      break;
    }
    if (!placed) unplaced.push({ applicationId: c.applicationId, reason: ground ? 'NO_ACCESSIBLE_SEAT' : 'NO_SEAT' });
  }
  return { moves, unplaced };
}

export interface Demand {
  candidates: number;
  seatsNeeded: number;
  totalSeats: number;
  accessibleSeatsNeeded: number;
  accessibleSeats: number;
  shortfall: { seats: number; accessibleSeats: number };
  byDistrict: { district: number; firstChoiceSeatsNeeded: number; seats: number; accessibleSeatsNeeded: number; accessibleSeats: number }[];
}

/**
 * Demand vs capacity, before committing anything. Shortfall > 0 means some invariant cannot hold
 * (every candidate seated / every accessibility need met), so a commit run is refused by default.
 * O(N + C).
 */
export function demandReport(candidates: CandidateInput[], centres: CentreInput[]): Demand {
  const rows = new Map<number, Demand['byDistrict'][number]>();
  const row = (d: number) => {
    let r = rows.get(d);
    if (!r) rows.set(d, (r = { district: d, firstChoiceSeatsNeeded: 0, seats: 0, accessibleSeatsNeeded: 0, accessibleSeats: 0 }));
    return r;
  };
  let seatsNeededTotal = 0;
  let accessibleNeeded = 0;
  for (const c of candidates) {
    const n = seatsNeeded(c);
    seatsNeededTotal += n;
    const r = row(c.districts[0]);
    r.firstChoiceSeatsNeeded += n;
    if (needsGroundFloor(c)) {
      accessibleNeeded += n;
      r.accessibleSeatsNeeded += n;
    }
  }
  let totalSeats = 0;
  let accessibleSeats = 0;
  for (const c of centres) {
    if (c.cancelled) continue;
    const r = row(c.district);
    r.seats += c.seatsPerShift * SHIFTS.length;
    r.accessibleSeats += c.groundFloorSeats * SHIFTS.length;
    totalSeats += c.seatsPerShift * SHIFTS.length;
    accessibleSeats += c.groundFloorSeats * SHIFTS.length;
  }
  return {
    candidates: candidates.length,
    seatsNeeded: seatsNeededTotal,
    totalSeats,
    accessibleSeatsNeeded: accessibleNeeded,
    accessibleSeats,
    shortfall: {
      seats: Math.max(0, seatsNeededTotal - totalSeats),
      accessibleSeats: Math.max(0, accessibleNeeded - accessibleSeats),
    },
    byDistrict: [...rows.values()].sort((a, b) => a.district - b.district),
  };
}
