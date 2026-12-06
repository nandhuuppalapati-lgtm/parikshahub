import { logger } from '../../../shared/logger';
import { addToOutbox } from '../../../shared/messaging/outbox';
import type { ScoringRepository } from '../repositories';
import { SHEET_RECEIVED } from './ScanningService';

export interface AttendanceMark {
  applicationId: string;
  shift: number;
  status: 'PRESENT' | 'ABSENT';
  recordedAt: Date; // when the centre marked it (device time), not when it reached us
}

/**
 * Exam-day attendance from the centres. Centres may be offline for hours and sync later, out of
 * order: per candidate the mark with the latest marking time wins, and re-sending a batch changes
 * nothing. A sheet must not count for a candidate marked absent:
 *  - absent before the sheet is read -> the reader flags it (see ScoringService.readAndScore)
 *  - absent arriving after the sheet was scored -> the sheet goes to review and stops counting
 *  - present arriving later for a sheet flagged as absent -> the sheet is read and scored again
 */
export class AttendanceService {
  constructor(private readonly repo: ScoringRepository) {}

  async record(centreCode: string, marks: AttendanceMark[]): Promise<{ received: number; changed: number; sheetsFlagged: number; sheetsReleased: number }> {
    const changed = await this.repo.recordAttendance(marks.map((m) => ({ ...m, centreCode })));
    const nowAbsent = changed.filter((c) => c.status === 'ABSENT').map((c) => c.application_id);
    const nowPresent = changed.filter((c) => c.status === 'PRESENT').map((c) => c.application_id);
    const [toFlag, toRelease] = await Promise.all([
      nowAbsent.length ? this.repo.sheetsOfCandidates(nowAbsent, ['READ', 'SCORED']) : [],
      nowPresent.length ? this.repo.sheetsOfCandidates(nowPresent, ['NEEDS_REVIEW']) : [],
    ]);
    const release = toRelease.filter((s) => s.reviewReason === 'MARKED_ABSENT');

    await this.repo.transaction(async (tx) => {
      for (const s of toFlag) await this.repo.updateSheet(tx, s.id, { status: 'NEEDS_REVIEW', reviewReason: 'MARKED_ABSENT' });
      for (const s of release) {
        await this.repo.updateSheet(tx, s.id, { status: 'RECEIVED', reviewReason: null });
        await addToOutbox(tx, SHEET_RECEIVED, { sheetId: s.id }); // read and score it again
      }
    });
    if (toFlag.length) logger.warn('sheets of absent candidates flagged', { centreCode, count: toFlag.length });
    return { received: marks.length, changed: changed.length, sheetsFlagged: toFlag.length, sheetsReleased: release.length };
  }

  list(shift: number) {
    return this.repo.attendanceList(shift);
  }
}
