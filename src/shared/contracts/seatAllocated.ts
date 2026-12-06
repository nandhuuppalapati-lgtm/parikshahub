// Contract of the seat.allocated event, in both of its versions, plus the reader consumers use.
//
// v1 (flat) was the first shape. v2 nests the seat and its centre. Changing the shape safely:
//   1. deploy consumers that read BOTH versions (readSeatAllocated)
//   2. switch the producer to publish v1 and v2 side by side (old v1-only consumers keep working)
//   3. once no v1-only consumer is left, publish v2 only
// The version is in the routing key, so a consumer only ever receives shapes it has bound to.

export const SEAT_ALLOCATED_V1 = 'seat.allocated.v1';
export const SEAT_ALLOCATED_V2 = 'seat.allocated.v2';

export interface SeatAllocatedV1 {
  applicationId: string;
  centreId: string;
  centreCode: string;
  centreName: string;
  district: number;
  shift: number;
  seatNo: number;
  scribeSeatNo: number | null;
  groundFloor: boolean;
  runId: string;
}

export interface SeatAllocatedV2 {
  applicationId: string;
  runId: string;
  seat: {
    centre: { id: string; code: string; name: string; district: number };
    shift: number;
    number: number;
    scribeNumber: number | null;
    groundFloor: boolean;
  };
}

export function toV2(v1: SeatAllocatedV1): SeatAllocatedV2 {
  return {
    applicationId: v1.applicationId,
    runId: v1.runId,
    seat: {
      centre: { id: v1.centreId, code: v1.centreCode, name: v1.centreName, district: v1.district },
      shift: v1.shift,
      number: v1.seatNo,
      scribeNumber: v1.scribeSeatNo,
      groundFloor: v1.groundFloor,
    },
  };
}

/** Tolerant reader: whichever version arrives, consumers work with one internal shape (v1's). */
export function readSeatAllocated(type: string, payload: unknown): SeatAllocatedV1 {
  if (type === SEAT_ALLOCATED_V1) return payload as SeatAllocatedV1;
  if (type === SEAT_ALLOCATED_V2) {
    const p = payload as SeatAllocatedV2;
    return {
      applicationId: p.applicationId,
      centreId: p.seat.centre.id,
      centreCode: p.seat.centre.code,
      centreName: p.seat.centre.name,
      district: p.seat.centre.district,
      shift: p.seat.shift,
      seatNo: p.seat.number,
      scribeSeatNo: p.seat.scribeNumber,
      groundFloor: p.seat.groundFloor,
      runId: p.runId,
    };
  }
  throw new Error(`not a seat.allocated event: ${type}`);
}
