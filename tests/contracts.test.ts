import { describe, expect, it } from 'vitest';
import { readSeatAllocated, SEAT_ALLOCATED_V1, SEAT_ALLOCATED_V2, toV2, type SeatAllocatedV1 } from '../src/shared/contracts/seatAllocated';

const v1: SeatAllocatedV1 = {
  applicationId: 'a1', centreId: 'D01C02', centreCode: 'D01C02', centreName: 'Centre D01C02', district: 1,
  shift: 2, seatNo: 7, scribeSeatNo: 8, groundFloor: true, runId: 'r1',
};

describe('seat.allocated contract', () => {
  it('reads v1 as it is and v2 back into the same internal shape', () => {
    expect(readSeatAllocated(SEAT_ALLOCATED_V1, v1)).toEqual(v1);
    expect(readSeatAllocated(SEAT_ALLOCATED_V2, toV2(v1))).toEqual(v1);
  });

  it('nests the seat and centre in v2', () => {
    expect(toV2(v1).seat).toEqual({ centre: { id: 'D01C02', code: 'D01C02', name: 'Centre D01C02', district: 1 }, shift: 2, number: 7, scribeNumber: 8, groundFloor: true });
  });

  it('refuses anything that is not a seat.allocated event', () => {
    expect(() => readSeatAllocated('seat.allocated.v9', v1)).toThrow();
  });
});
