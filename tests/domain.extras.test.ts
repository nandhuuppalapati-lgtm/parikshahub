import { describe, expect, it } from 'vitest';
import { demandReport, type CandidateInput, type CentreInput } from '../src/services/allocation/domain/allocate';
import { hashInput } from '../src/services/allocation/domain/hashing';
import { meritHash } from '../src/services/scoring/domain/normalise';
import { decodeSheetImage, encodeSheetImage, QUESTIONS } from '../src/services/scoring/domain/sheetImage';

describe('demandReport and input hashing', () => {
  const centres: CentreInput[] = [
    { id: 'c1', code: 'D01C01', district: 1, seatsPerShift: 10, groundFloorSeats: 2, cancelled: false },
    { id: 'c2', code: 'D02C01', district: 2, seatsPerShift: 10, groundFloorSeats: 2, cancelled: true },
  ];

  const candidate = (id: string, opts: Partial<CandidateInput> = {}): CandidateInput => ({
    applicationId: id,
    districts: [1, 2, 3],
    needsAccessibility: false,
    needsScribe: false,
    submittedAt: new Date('2026-11-01T00:00:00Z'),
    ...opts,
  });

  it('excludes cancelled centres, counts scribes as 2 seats, and reports shortfalls', () => {
    const candidates = [
      candidate('a1', { needsAccessibility: true, needsScribe: true }), // 2 accessible seats
      candidate('a2', { needsAccessibility: true }), // 1 accessible seat
      candidate('a3', { needsScribe: true }), // 2 accessible seats (scribe needs ground floor)
      candidate('a4', { needsAccessibility: true }), // 1 accessible seat
      candidate('a5', { needsAccessibility: true }), // 1 accessible seat -> 7 accessible needed vs 6 available
    ];
    const report = demandReport(candidates, centres);
    expect(report.totalSeats).toBe(30); // c1 only (10 * 3 shifts)
    expect(report.accessibleSeats).toBe(6); // c1 only (2 * 3 shifts)
    expect(report.seatsNeeded).toBe(7);
    expect(report.accessibleSeatsNeeded).toBe(7);
    expect(report.shortfall).toEqual({ seats: 0, accessibleSeats: 1 });
  });

  it('produces identical inputHash regardless of candidate/centre order', () => {
    const cands = [candidate('b'), candidate('a')];
    expect(hashInput(cands, centres)).toBe(hashInput([...cands].reverse(), [...centres].reverse()));
  });
});

describe('sheetImage codec', () => {
  const validSheet = {
    sheetId: 'SH-1',
    applicationId: 'app-1',
    shift: 2,
    readable: true,
    responses: Array.from({ length: QUESTIONS }, (_, i) => (i % 5 === 0 ? null : (['A', 'B', 'C', 'D'] as const)[i % 4])),
  };

  it('round-trips a valid 150-question sheet image', () => {
    const bytes = encodeSheetImage(validSheet);
    expect(decodeSheetImage(bytes)).toEqual(validSheet);
  });

  it('rejects corrupt headers, truncated payloads, invalid shifts, and wrong question counts', () => {
    expect(() => decodeSheetImage(Buffer.from('garbage'))).toThrow(/bad header/);
    expect(() => decodeSheetImage(Buffer.from('PHSHEET1\n{truncated'))).toThrow();
    expect(() => decodeSheetImage(encodeSheetImage({ ...validSheet, shift: 4 }))).toThrow();
    expect(() => decodeSheetImage(encodeSheetImage({ ...validSheet, responses: ['A', 'B'] }))).toThrow();
  });
});

describe('meritHash', () => {
  it('is invariant to row order and sensitive to rank, id, or marks', () => {
    const rows = [
      { applicationId: 'a1', normalised: 100.5, rank: 1 },
      { applicationId: 'a2', normalised: 99.25, rank: 2 },
    ];
    expect(meritHash(rows)).toBe(meritHash([...rows].reverse()));
    expect(meritHash(rows)).not.toBe(meritHash([{ applicationId: 'a1', normalised: 100.51, rank: 1 }, rows[1]]));
  });
});
