import { createHash } from 'node:crypto';
import type { AllocationResult, CandidateInput, CentreInput } from './allocate';

// Fingerprints that prove determinism: the same input must always produce the same result hash.
// Inputs are sorted first, so the order rows come back from the database doesn't matter.
// Streaming into the hash: O(N log N) for the sort, O(1) extra memory for hashing.

export function hashInput(candidates: CandidateInput[], centres: CentreInput[]): string {
  const h = createHash('sha256');
  for (const c of [...candidates].sort((a, b) => (a.applicationId < b.applicationId ? -1 : 1))) {
    h.update(`${c.applicationId}|${c.districts.join(',')}|${+c.needsAccessibility}|${+c.needsScribe}|${c.submittedAt.toISOString()}\n`);
  }
  for (const c of [...centres].sort((a, b) => (a.id < b.id ? -1 : 1))) {
    h.update(`${c.id}|${c.district}|${c.seatsPerShift}|${c.groundFloorSeats}|${+c.cancelled}\n`);
  }
  return h.digest('hex');
}

export function hashResult(result: AllocationResult): string {
  const h = createHash('sha256');
  for (const s of [...result.seats].sort((a, b) => (a.applicationId < b.applicationId ? -1 : 1))) {
    h.update(`${s.applicationId}|${s.centreId}|${s.shift}|${s.seatNo}|${s.scribeSeatNo ?? ''}\n`);
  }
  for (const u of [...result.unplaced].sort((a, b) => (a.applicationId < b.applicationId ? -1 : 1))) {
    h.update(`U|${u.applicationId}|${u.reason}\n`);
  }
  return h.digest('hex');
}
