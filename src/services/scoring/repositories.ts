import { randomUUID } from 'node:crypto';
import type { AnswerKey, NormalisationRun, Prisma, PrismaClient, RescoreRun, Sheet, SheetStatus } from '../../generated/scoring/client';
import { currentTraceId } from '../../shared/logger';
import type { RankedRow, RawRow } from './domain/normalise';

export type Tx = Prisma.TransactionClient;
type Db = Tx | PrismaClient;

const CHUNK = 5000;

/** Database access only, no business rules. */
export class ScoringRepository {
  constructor(readonly db: PrismaClient) {}

  transaction<T>(fn: (tx: Tx) => Promise<T>, timeoutMs = 30_000): Promise<T> {
    return this.db.$transaction(fn, { timeout: timeoutMs, maxWait: 10_000 });
  }

  // ---------- candidates (from events) ----------
  async setCandidateUser(tx: Tx, applicationId: string, userId: string, dob: Date | null): Promise<void> {
    await tx.examCandidate.upsert({ where: { applicationId }, create: { applicationId, userId, dob }, update: { userId, dob } });
  }

  /** Dates of birth (YYYY-MM-DD) for the merit tie-break. One query for all candidates. */
  async dobs(): Promise<Map<string, string>> {
    const rows = await this.db.examCandidate.findMany({ where: { dob: { not: null } }, select: { applicationId: true, dob: true } });
    return new Map(rows.map((r) => [r.applicationId, r.dob!.toISOString().slice(0, 10)]));
  }

  /** One page of a normalisation run in merit order (keyset on rank), with what result lookups need. */
  meritPage(runId: string, afterRank: number, limit: number) {
    return this.db.$queryRaw<{ application_id: string; user_id: string | null; dob: string | null; shift: number; raw: string; normalised: string; rank: number }[]>`
      SELECT n.application_id, c.user_id, to_char(c.dob, 'YYYY-MM-DD') AS dob, n.shift, n.raw::text, n.normalised::text, n.rank
      FROM normalised_scores n LEFT JOIN exam_candidates c ON c.application_id = n.application_id
      WHERE n.run_id = ${runId} AND n.rank > ${afterRank}
      ORDER BY n.rank LIMIT ${limit}`;
  }

  normalisationByVersion(version: number) {
    return this.db.normalisationRun.findUnique({ where: { version } });
  }

  async setCandidateShift(tx: Tx, applicationId: string, shift: number): Promise<void> {
    await tx.examCandidate.upsert({ where: { applicationId }, create: { applicationId, shift }, update: { shift } });
  }

  candidate(applicationId: string) {
    return this.db.examCandidate.findUnique({ where: { applicationId } });
  }

  candidateByUser(userId: string) {
    return this.db.examCandidate.findUnique({ where: { userId } });
  }

  roster(limit: number) {
    return this.db.examCandidate.findMany({ where: { shift: { not: null } }, orderBy: { applicationId: 'asc' }, take: limit });
  }

  // ---------- batches and sheets ----------
  async createBatch(id: string, hubId: string, expected: number): Promise<void> {
    await this.db.uploadBatch.upsert({ where: { id }, create: { id, hubId, expected }, update: {} });
  }

  getBatch(id: string) {
    return this.db.uploadBatch.findUnique({ where: { id } });
  }

  async receivedSheetIds(batchId: string): Promise<string[]> {
    const rows = await this.db.sheet.findMany({ where: { batchId }, select: { id: true }, orderBy: { id: 'asc' } });
    return rows.map((r) => r.id);
  }

  getSheet(id: string): Promise<Sheet | null> {
    return this.db.sheet.findUnique({ where: { id } });
  }

  /** True if this call stored the sheet; false if a sheet with this barcode already existed. */
  async insertSheet(tx: Tx, s: { id: string; batchId: string; imageKey: string; contentHash: string }): Promise<boolean> {
    const n = await tx.$executeRaw`
      INSERT INTO sheets (id, batch_id, image_key, content_hash) VALUES (${s.id}, ${s.batchId}, ${s.imageKey}, ${s.contentHash})
      ON CONFLICT (id) DO NOTHING`;
    return n === 1;
  }

  async updateSheet(db: Db, id: string, data: Prisma.SheetUpdateInput): Promise<void> {
    await db.sheet.update({ where: { id }, data });
  }

  async markScored(tx: Tx, ids: string[]): Promise<void> {
    await tx.sheet.updateMany({ where: { id: { in: ids } }, data: { status: 'SCORED' } });
  }

  /** Keyset pagination by id: each chunk is an index range scan, no OFFSET. */
  sheetsForScoring(shift: number, afterId: string, limit: number) {
    return this.db.sheet.findMany({
      where: { shift, status: { in: ['READ', 'SCORED'] }, id: { gt: afterId } },
      orderBy: { id: 'asc' },
      take: limit,
      select: { id: true, applicationId: true, shift: true, responses: true },
    });
  }

  countByStatus(statuses: SheetStatus[]): Promise<number> {
    return this.db.sheet.count({ where: { status: { in: statuses } } });
  }

  reviewQueue(limit: number) {
    return this.db.sheet.findMany({ where: { status: 'NEEDS_REVIEW' }, orderBy: { receivedAt: 'asc' }, take: limit, select: { id: true, batchId: true, reviewReason: true, receivedAt: true } });
  }

  latestSheetOf(applicationId: string) {
    return this.db.sheet.findFirst({ where: { applicationId, status: 'SCORED' }, orderBy: { receivedAt: 'desc' } });
  }

  // ---------- answer keys ----------
  latestKey(db: Db, shift: number): Promise<AnswerKey | null> {
    return db.answerKey.findFirst({ where: { shift }, orderBy: { version: 'desc' } });
  }

  keyById(id: string): Promise<AnswerKey | null> {
    return this.db.answerKey.findUnique({ where: { id } });
  }

  async createKey(tx: Tx, shift: number, answers: string[][], dropped: number[], note: string): Promise<AnswerKey> {
    const latest = await this.latestKey(tx, shift);
    return tx.answerKey.create({ data: { shift, version: (latest?.version ?? 0) + 1, answers, dropped, note } });
  }

  // ---------- scores ----------
  /** skipDuplicates = ON CONFLICT DO NOTHING on (sheet, key): re-running a chunk never double-scores. */
  async insertScores(tx: Tx, rows: Prisma.ScoreCreateManyInput[]): Promise<void> {
    if (rows.length) await tx.score.createMany({ data: rows, skipDuplicates: true });
  }

  scoreHistory(sheetId: string) {
    return this.db.score.findMany({ where: { sheetId }, orderBy: { createdAt: 'asc' } });
  }

  keysByIds(ids: string[]) {
    return this.db.answerKey.findMany({ where: { id: { in: ids } }, orderBy: { version: 'asc' } });
  }

  /** Sheets that are SCORED but have no score for the given key (missed by a race): to catch up. */
  sheetsMissingScore(shift: number, keyId: string, limit: number) {
    return this.db.$queryRaw<{ id: string; application_id: string; responses: unknown }[]>`
      SELECT s.id, s.application_id, s.responses FROM sheets s
      WHERE s.shift = ${shift} AND s.status = 'SCORED'
        AND NOT EXISTS (SELECT 1 FROM scores sc WHERE sc.sheet_id = s.id AND sc.key_id = ${keyId})
      ORDER BY s.id LIMIT ${limit}`;
  }

  /**
   * Scores of the given keys in a FIXED order (application id): floating-point sums depend on order,
   * so a rebuild from history must add them up exactly as the original run did.
   */
  scoresForKeys(keyIds: string[]): Promise<RawRow[]> {
    // Only sheets that currently count (SCORED): a voided or flagged sheet's old scores stay as history.
    return this.db.$queryRaw<RawRow[]>`
      SELECT sc.application_id AS "applicationId", sc.sheet_id AS "sheetId", sc.key_id AS "keyId", sc.shift,
             sc.raw_quarters AS "rawQuarters", sc.wrong
      FROM scores sc JOIN sheets s ON s.id = sc.sheet_id
      WHERE sc.key_id = ANY(${keyIds}) AND s.status = 'SCORED'
      ORDER BY sc.application_id`;
  }

  /** Batches with how many sheets arrived, newest first (the hub console's list). */
  listBatches(limit: number) {
    return this.db.$queryRaw<{ id: string; hub_id: string; expected: number; received: number; created_at: Date }[]>`
      SELECT b.id, b.hub_id, b.expected, COUNT(s.id)::int AS received, b.created_at
      FROM upload_batches b LEFT JOIN sheets s ON s.batch_id = b.id
      GROUP BY b.id ORDER BY b.created_at DESC LIMIT ${limit}`;
  }

  /** Objections per question with their state, for the experts' decision screen. */
  objectionQuestions() {
    return this.db.$queryRaw<{ shift: number; question: number; paid: number; awaiting: number; outcome: string | null }[]>`
      SELECT o.shift, o.question,
             COUNT(*) FILTER (WHERE o.status = 'PAID')::int AS paid,
             COUNT(*) FILTER (WHERE o.status = 'AWAITING_PAYMENT')::int AS awaiting,
             d.outcome
      FROM objections o LEFT JOIN objection_decisions d ON d.shift = o.shift AND d.question = o.question
      GROUP BY o.shift, o.question, d.outcome ORDER BY o.shift, o.question`;
  }

  async meritRows(runId: string): Promise<{ applicationId: string; normalised: number; rank: number }[]> {
    const rows = await this.db.normalisedScore.findMany({ where: { runId }, select: { applicationId: true, normalised: true, rank: true } });
    return rows.map((r) => ({ applicationId: r.applicationId, normalised: Number(r.normalised), rank: r.rank }));
  }

  /** Puts back a deleted merit list under its original run (same id, version and keys). */
  async restoreMerit(tx: Tx, runId: string, rows: RankedRow[]): Promise<void> {
    for (let i = 0; i < rows.length; i += CHUNK) {
      await tx.normalisedScore.createMany({
        data: rows.slice(i, i + CHUNK).map((r) => ({
          runId, applicationId: r.applicationId, sheetId: r.sheetId, keyId: r.keyId,
          shift: r.shift, raw: r.raw, normalised: r.normalised, wrong: r.wrong, rank: r.rank,
        })),
      });
    }
  }

  // ---------- re-score runs ----------
  async startRescore(keyId: string, shift: number): Promise<RescoreRun> {
    return this.db.rescoreRun.upsert({ where: { keyId }, create: { keyId, shift }, update: {} });
  }

  async advanceRescore(tx: Tx, keyId: string, cursor: string, processed: number): Promise<void> {
    await tx.rescoreRun.update({ where: { keyId }, data: { cursor, done: { increment: processed } } });
  }

  async finishRescore(db: Db, keyId: string, at: Date): Promise<void> {
    await db.rescoreRun.update({ where: { keyId }, data: { finishedAt: at } });
  }

  unfinishedRescores(): Promise<number> {
    return this.db.rescoreRun.count({ where: { finishedAt: null } });
  }

  // ---------- attendance ----------
  /**
   * Applies attendance marks; per candidate the latest MARKING time wins, whatever the arrival order.
   * Returns the candidates whose recorded status actually changed. One statement per batch.
   */
  async recordAttendance(rows: { applicationId: string; shift: number; status: 'PRESENT' | 'ABSENT'; centreCode: string; recordedAt: Date }[]) {
    if (rows.length === 0) return [];
    return this.db.$queryRaw<{ application_id: string; status: 'PRESENT' | 'ABSENT' }[]>`
      INSERT INTO attendance (application_id, shift, status, centre_code, recorded_at)
      SELECT * FROM unnest(${rows.map((r) => r.applicationId)}::text[], ${rows.map((r) => r.shift)}::int[],
        ${rows.map((r) => r.status)}::"AttendanceStatus"[], ${rows.map((r) => r.centreCode)}::text[], ${rows.map((r) => r.recordedAt)}::timestamp[])
      ON CONFLICT (application_id) DO UPDATE
        SET status = EXCLUDED.status, centre_code = EXCLUDED.centre_code, recorded_at = EXCLUDED.recorded_at, received_at = now()
        WHERE EXCLUDED.recorded_at > attendance.recorded_at
      RETURNING application_id, status`;
  }

  attendanceOf(applicationId: string) {
    return this.db.attendance.findUnique({ where: { applicationId } });
  }

  attendanceList(shift: number) {
    return this.db.attendance.findMany({ where: { shift }, orderBy: { recordedAt: 'desc' }, take: 500 });
  }

  /** Sheets of these candidates in the given statuses (to flag or release after an attendance change). */
  sheetsOfCandidates(applicationIds: string[], statuses: SheetStatus[]) {
    return this.db.sheet.findMany({ where: { applicationId: { in: applicationIds }, status: { in: statuses } }, select: { id: true, applicationId: true, status: true, reviewReason: true } });
  }

  // ---------- objections ----------
  findObjection(applicationId: string, shift: number, question: number) {
    return this.db.objection.findUnique({ where: { applicationId_shift_question: { applicationId, shift, question } } });
  }

  createObjection(data: { applicationId: string; userId: string; shift: number; question: number; claimedAnswer: string | null; reason: string }) {
    return this.db.objection.create({ data });
  }

  /** AWAITING_PAYMENT -> PAID; null if it already moved (duplicate payment event). */
  async markObjectionPaid(tx: Tx, id: string) {
    const { count } = await tx.objection.updateMany({ where: { id, status: 'AWAITING_PAYMENT' }, data: { status: 'PAID' } });
    return count === 1 ? tx.objection.findUnique({ where: { id } }) : null;
  }

  decision(db: Db, shift: number, question: number) {
    return db.objectionDecision.findUnique({ where: { shift_question: { shift, question } } });
  }

  createDecision(tx: Tx, shift: number, question: number, outcome: string, note: string) {
    return tx.objectionDecision.create({ data: { shift, question, outcome, note } });
  }

  /** Every PAID objection on the question takes the outcome; returns the ids that changed (one statement). */
  async applyOutcome(tx: Tx, shift: number, question: number, outcome: 'UPHELD' | 'REJECTED', at: Date): Promise<string[]> {
    const rows = await tx.$queryRaw<{ id: string }[]>`
      UPDATE objections SET status = ${outcome}::"ObjectionStatus", decided_at = ${at}
      WHERE shift = ${shift} AND question = ${question} AND status = 'PAID'
      RETURNING id`;
    return rows.map((r) => r.id);
  }

  objectionsOfUser(userId: string) {
    return this.db.objection.findMany({ where: { userId }, orderBy: [{ shift: 'asc' }, { question: 'asc' }] });
  }

  async objectionStats(): Promise<Record<string, number>> {
    const groups = await this.db.objection.groupBy({ by: ['status'], _count: { _all: true } });
    return Object.fromEntries(groups.map((g) => [g.status, g._count._all]));
  }

  async addOutboxBatch(tx: Tx, type: string, payloads: object[]): Promise<void> {
    const traceId = currentTraceId();
    for (let i = 0; i < payloads.length; i += CHUNK) {
      await tx.outbox.createMany({ data: payloads.slice(i, i + CHUNK).map((payload) => ({ id: randomUUID(), type, payload, traceId })) });
    }
  }

  // ---------- normalisation ----------
  latestNormalisation(): Promise<NormalisationRun | null> {
    return this.db.normalisationRun.findFirst({ orderBy: { version: 'desc' } });
  }

  async saveNormalisation(tx: Tx, version: number, keyIds: string[], stats: object, rows: RankedRow[]): Promise<NormalisationRun> {
    const run = await tx.normalisationRun.create({ data: { version, keyIds, stats } });
    for (let i = 0; i < rows.length; i += CHUNK) {
      await tx.normalisedScore.createMany({
        data: rows.slice(i, i + CHUNK).map((r) => ({
          runId: run.id, applicationId: r.applicationId, sheetId: r.sheetId, keyId: r.keyId,
          shift: r.shift, raw: r.raw, normalised: r.normalised, wrong: r.wrong, rank: r.rank,
        })),
      });
    }
    return run;
  }

  normalisedFor(runId: string, applicationId: string) {
    return this.db.normalisedScore.findUnique({ where: { runId_applicationId: { runId, applicationId } } });
  }
}
