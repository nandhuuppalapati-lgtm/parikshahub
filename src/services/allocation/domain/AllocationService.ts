import type { AllocationRun } from '../../../generated/allocation/client';
import type { Clock } from '../../../shared/clock';
import { conflict, notFound } from '../../../shared/http/errors';
import { logger } from '../../../shared/logger';
import type { AllocationRepository, Tx } from '../repositories';
import { SEAT_ALLOCATED_V1, SEAT_ALLOCATED_V2, toV2, type SeatAllocatedV1 } from '../../../shared/contracts/seatAllocated';
import type { EventVersions, SeatEventVersion } from '../adapters/EventVersions';
import { allocate, demandReport, relocate, type CentreInput, type Demand, type Seat } from './allocate';
import { demoCentres } from './demoCentres';
import { hashInput, hashResult } from './hashing';

export const RUN_REQUESTED = 'allocation.run_requested.v1';
export type RunMode = 'commit' | 'verify';

export class AllocationService {
  constructor(
    private readonly repo: AllocationRepository,
    private readonly clock: Clock,
    private readonly versions: EventVersions,
  ) {}

  /** application.confirmed.v1 -> keep our own copy of what allocation needs. */
  async onCandidateConfirmed(tx: Tx, e: { applicationId: string; districts: number[]; needsAccessibility: boolean; needsScribe: boolean; submittedAt: string }): Promise<void> {
    await this.repo.upsertCandidate(tx, {
      applicationId: e.applicationId,
      districts: e.districts,
      needsAccessibility: e.needsAccessibility,
      needsScribe: e.needsScribe,
      submittedAt: new Date(e.submittedAt),
    });
  }

  async demand(): Promise<Demand> {
    const [candidates, centres] = await Promise.all([this.repo.loadCandidates(), this.repo.loadCentres()]);
    return demandReport(candidates, centres);
  }

  /**
   * Admin asks for a run. The run row and its "requested" event are written in one transaction
   * (outbox), so a run can't be stuck QUEUED without a job. Only one run can be active at a time.
   * Seats are committed once; afterwards only "verify" runs are allowed.
   */
  async requestRun(mode: RunMode, allowShortfall: boolean): Promise<AllocationRun> {
    const committed = await this.repo.latestCommitted();
    if (mode === 'commit' && committed) throw conflict('Seats are already allocated; use mode "verify" to re-check the result');
    if (mode === 'verify' && !committed) throw conflict('Nothing has been committed yet');
    try {
      return await this.repo.createRunWithEvent(mode, allowShortfall, RUN_REQUESTED);
    } catch (err: any) {
      if (err?.code === 'P2002') throw conflict('Another allocation run is already in progress');
      throw err;
    }
  }

  async getRun(id: string): Promise<AllocationRun> {
    const run = await this.repo.getRun(id);
    if (!run) throw notFound('Run not found');
    return run;
  }

  async seatOf(applicationId: string) {
    const seat = await this.repo.seatOf(applicationId);
    if (!seat) throw notFound('No seat allocated');
    return seat;
  }

  /**
   * Worker entry point. Safe to run again after a crash: nothing is written until the final
   * transaction commits, and the algorithm is deterministic, so a retry produces the same seats.
   */
  async executeRun(runId: string): Promise<void> {
    const run = await this.repo.getRun(runId);
    if (!run || run.status === 'DONE' || run.status === 'FAILED') return; // duplicate job
    await this.repo.markRunning(runId);

    const [candidates, centres] = await Promise.all([this.repo.loadCandidates(), this.repo.loadCentres()]);
    const demand = demandReport(candidates, centres);
    const { seats: seatShort, accessibleSeats: accessibleShort } = demand.shortfall;
    if ((seatShort > 0 || accessibleShort > 0) && !run.allowShortfall) {
      await this.repo.failRun(runId, `Capacity shortfall: ${seatShort} seats and ${accessibleShort} accessible seats short. `
        + 'Add capacity, or rerun with allowShortfall to seat everyone who fits and list the rest.', this.clock.now());
      logger.warn('allocation refused: shortfall', { runId, seatShort, accessibleShort });
      return;
    }

    const result = allocate(candidates, centres);
    const inputHash = hashInput(candidates, centres);
    const resultHash = hashResult(result);
    const stats = { candidates: candidates.length, allocated: result.seats.length, unallocated: result.unplaced.length, inputHash, resultHash, finishedAt: this.clock.now() };

    if (run.mode === 'verify') {
      const committed = await this.repo.latestCommitted();
      const matches = committed?.inputHash === inputHash && committed?.resultHash === resultHash;
      await this.repo.finishRun(this.repo.db, runId, { ...stats, matches });
      logger.info('allocation verified', { runId, matches });
      return;
    }

    const versions = await this.versions.seatAllocated();
    await this.repo.transaction(async (tx) => {
      await this.repo.lockSeats(tx);
      await this.repo.replaceSeats(tx, runId, result);
      const overfilled = await this.repo.overfilled(tx);
      if (overfilled.length) throw new Error(`Invariant violated, rolling back: ${JSON.stringify(overfilled)}`);
      await this.emitSeats(tx, result.seats, centres, runId, versions);
      await this.repo.finishRun(tx, runId, stats);
    }, 10 * 60_000);
    if (result.unplaced.length) logger.error('ALERT candidates without a seat', { runId, count: result.unplaced.length });
    logger.info('allocation committed', { runId, allocated: result.seats.length, unallocated: result.unplaced.length });
  }

  /**
   * A centre is cancelled after admit cards went out: only its candidates move, everyone else keeps
   * their seat. One transaction under the seat lock: cancel, re-seat, check capacity, emit the new seats
   * (the admit card service then reissues those cards and revokes the old ones).
   */
  async cancelCentre(centreId: string) {
    if (!(await this.repo.latestCommitted())) throw conflict('Nothing is allocated yet');
    const runId = `cancel:${centreId}`;
    const versions = await this.versions.seatAllocated();
    const result = await this.repo.transaction(async (tx) => {
      await this.repo.lockSeats(tx);
      if (!(await this.repo.cancelCentre(tx, centreId))) throw conflict('Centre not found or already cancelled');
      const displaced = await this.repo.seatedIn(tx, centreId);
      const centres = await this.repo.centres(tx);
      const usage = await this.repo.slotUsage(tx);
      const { moves, unplaced } = relocate(displaced, centres, usage);

      await this.repo.applyMoves(tx, moves, runId);
      await this.repo.unseat(tx, unplaced, runId);
      const overfilled = await this.repo.overfilled(tx);
      if (overfilled.length) throw new Error(`Invariant violated, rolling back: ${JSON.stringify(overfilled)}`);

      await this.emitSeats(tx, moves.map(({ kind: _kind, ...s }) => s), centres, runId, versions);
      const byKind: Record<string, number> = {};
      for (const m of moves) byKind[m.kind] = (byKind[m.kind] ?? 0) + 1;
      return { centreId, displaced: displaced.length, moved: moves.length, unplaced: unplaced.length, byKind };
    }, 120_000);
    if (result.unplaced) logger.error('ALERT candidates of a cancelled centre without a seat', result);
    logger.info('centre cancelled', result);
    return result;
  }

  /**
   * One seat.allocated event per seat, in every version currently switched on (outbox, same
   * transaction as the seats). During a shape change both versions are published side by side.
   */
  private async emitSeats(tx: Tx, seats: Seat[], centres: (CentreInput & { name: string })[], runId: string, versions: SeatEventVersion[]): Promise<void> {
    const centreById = new Map(centres.map((c) => [c.id, c]));
    const v1: SeatAllocatedV1[] = seats.map((s) => {
      const centre = centreById.get(s.centreId)!;
      return { ...s, centreCode: centre.code, centreName: centre.name, district: centre.district, runId };
    });
    if (versions.includes('v1')) await this.repo.addOutboxBatch(tx, SEAT_ALLOCATED_V1, v1);
    if (versions.includes('v2')) await this.repo.addOutboxBatch(tx, SEAT_ALLOCATED_V2, v1.map(toV2));
  }

  /** Called when the worker gives up on a run (it went to the dead-letter queue). */
  async markRunFailed(runId: string, error: string): Promise<void> {
    await this.repo.failRun(runId, error, this.clock.now());
  }

  /** Demo data, only if there are no centres yet. */
  async seedDemoCentres(scale: number): Promise<number> {
    if ((await this.repo.centreCount()) > 0) return 0;
    const centres = demoCentres(scale);
    await this.repo.createCentres(centres);
    return centres.length;
  }
}
