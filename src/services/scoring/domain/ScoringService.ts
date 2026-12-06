import type { AnswerKey } from '../../../generated/scoring/client';
import type { Clock } from '../../../shared/clock';
import { badRequest, forbidden, notFound } from '../../../shared/http/errors';
import { logger } from '../../../shared/logger';
import { addToOutbox } from '../../../shared/messaging/outbox';
import type { FileStorage } from '../../../shared/storage/s3';
import type { ScoringRepository, Tx } from '../repositories';
import { meritHash, normalise, rankMerit } from './normalise';
import { explainChange, scoreSheet, type KeyData, type Responses } from './scoreSheet';
import { decodeSheetImage, QUESTIONS } from './sheetImage';

export const RESCORE_REQUESTED = 'scoring.rescore_requested.v1';
export const NORMALISE_REQUESTED = 'scoring.normalise_requested.v1';
export const SCORES_NORMALISED = 'scoring.normalised.v1';

const CHUNK = 500; // sheets per re-scoring step (one transaction, one checkpoint)
const SHIFTS = [1, 2, 3];

const keyData = (k: AnswerKey): KeyData => ({ answers: k.answers as string[][], dropped: k.dropped });

export class ScoringService {
  constructor(
    private readonly repo: ScoringRepository,
    private readonly files: FileStorage,
    private readonly clock: Clock,
    private readonly resultsPublishAt: Date,
  ) {}

  // ---------- events ----------
  async onCandidateConfirmed(tx: Tx, e: { applicationId: string; userId: string; dob?: string | null }) {
    await this.repo.setCandidateUser(tx, e.applicationId, e.userId, e.dob ? new Date(`${e.dob}T00:00:00Z`) : null);
  }

  async onSeatAllocated(tx: Tx, e: { applicationId: string; shift: number }) {
    await this.repo.setCandidateShift(tx, e.applicationId, e.shift);
  }

  // ---------- reading and scoring one sheet (worker) ----------

  /**
   * Reads a stored image and scores it. A corrupt image throws: the job is retried, then parked in the
   * dead-letter queue, and the sheets behind it carry on. An unreadable sheet goes to people
   * (NEEDS_REVIEW) and does not hold up anyone else's scoring.
   */
  async readAndScore(sheetId: string): Promise<void> {
    const sheet = await this.repo.getSheet(sheetId);
    if (!sheet || sheet.status !== 'RECEIVED') return; // already handled (duplicate job)
    const bytes = await this.files.get(sheet.imageKey);
    if (!bytes) throw new Error(`image missing for sheet ${sheetId}`);
    const image = decodeSheetImage(bytes);

    const review = async (reason: string) => {
      await this.repo.updateSheet(this.repo.db, sheetId, { status: 'NEEDS_REVIEW', reviewReason: reason, applicationId: image.applicationId, shift: image.shift });
      logger.warn('sheet needs review', { sheetId, reason });
    };
    if (image.sheetId !== sheetId) return review('BARCODE_MISMATCH');
    if (!image.readable) return review('UNREADABLE');
    const candidate = await this.repo.candidate(image.applicationId);
    if (!candidate?.shift) return review('UNKNOWN_CANDIDATE');
    if (candidate.shift !== image.shift) return review('WRONG_SHIFT');
    await this.score(sheetId, image.applicationId, image.shift, image.responses);
  }

  /** Called when reading a sheet failed for good (it went to the dead-letter queue): people take over. */
  async markCorrupt(sheetId: string, error: string): Promise<void> {
    await this.repo.updateSheet(this.repo.db, sheetId, { status: 'NEEDS_REVIEW', reviewReason: 'CORRUPT_IMAGE' });
    logger.error('ALERT corrupt sheet image moved to review', { sheetId, error: error.slice(0, 200) });
  }

  /**
   * A person decides a sheet in review: "score" with the marks they read from the paper (also how a
   * candidate flagged as absent is accepted after checking), or "void" so it never counts.
   */
  async resolveReview(sheetId: string, input: { action: 'score'; applicationId: string; shift: number; responses: Responses } | { action: 'void' }): Promise<void> {
    const sheet = await this.repo.getSheet(sheetId);
    if (!sheet) throw notFound('Sheet not found');
    if (sheet.status !== 'NEEDS_REVIEW') throw badRequest('Sheet is not waiting for review');
    if (input.action === 'void') {
      await this.repo.updateSheet(this.repo.db, sheetId, { status: 'VOIDED' });
      logger.info('sheet voided by reviewer', { sheetId, reason: sheet.reviewReason });
      return;
    }
    await this.score(sheetId, input.applicationId, input.shift, input.responses, true);
  }

  /** What the reviewer sees: the decoded scan when it can be decoded (simulated OMR), else nothing. */
  async reviewSheet(sheetId: string) {
    const sheet = await this.repo.getSheet(sheetId);
    if (!sheet) throw notFound('Sheet not found');
    const bytes = await this.files.get(sheet.imageKey);
    let scan: ReturnType<typeof decodeSheetImage> | null = null;
    try {
      scan = bytes ? decodeSheetImage(bytes) : null;
    } catch {
      scan = null; // corrupt image: the reviewer works from the paper sheet
    }
    return { sheetId, status: sheet.status, reason: sheet.reviewReason, applicationId: sheet.applicationId ?? scan?.applicationId ?? null, shift: sheet.shift ?? scan?.shift ?? null, scan };
  }

  currentKey(shift: number) {
    return this.repo.latestKey(this.repo.db, shift);
  }

  /**
   * Scores with the latest key of the shift, or parks the sheet as READ until a key exists. A
   * candidate marked absent is flagged instead, unless a reviewer decided to score it anyway.
   */
  private async score(sheetId: string, applicationId: string, shift: number, responses: Responses, reviewed = false): Promise<void> {
    await this.repo.transaction(async (tx) => {
      if (!reviewed && (await tx.attendance.findUnique({ where: { applicationId } }))?.status === 'ABSENT') {
        await this.repo.updateSheet(tx, sheetId, { status: 'NEEDS_REVIEW', reviewReason: 'MARKED_ABSENT', applicationId, shift, responses });
        logger.warn('sheet of a candidate marked absent flagged', { sheetId });
        return;
      }
      const key = await this.repo.latestKey(tx, shift);
      await this.repo.updateSheet(tx, sheetId, { status: key ? 'SCORED' : 'READ', reviewReason: null, applicationId, shift, responses });
      if (key) await this.repo.insertScores(tx, [{ sheetId, keyId: key.id, applicationId, shift, ...scoreSheet(responses, keyData(key)) }]);
    });
  }

  // ---------- answer keys and re-scoring (saga) ----------

  /**
   * A new key version is data, never a code change. Publishing it starts the saga:
   * re-score every sheet of the shift -> re-normalise. Both steps are jobs from the outbox.
   */
  async publishKey(shift: number, answers: string[][], dropped: number[], note: string): Promise<AnswerKey> {
    if (answers.length !== QUESTIONS) throw badRequest(`A key needs ${QUESTIONS} questions`);
    if (dropped.some((q) => q < 1 || q > QUESTIONS)) throw badRequest('Dropped question out of range');
    try {
      return await this.repo.transaction(async (tx) => {
        const key = await this.repo.createKey(tx, shift, answers, dropped, note);
        await addToOutbox(tx, RESCORE_REQUESTED, { keyId: key.id, shift, version: key.version });
        return key;
      });
    } catch (err: any) {
      if (err?.code === 'P2002') throw badRequest('Another key for this shift was published at the same moment; retry');
      throw err;
    }
  }

  /**
   * Re-scores a shift in chunks. Each chunk's scores and the checkpoint commit together, so a crash
   * resumes at the checkpoint, and (sheet, key) uniqueness makes a repeated chunk harmless.
   * If an even newer key appears meanwhile, this run stops: the newer run covers everything.
   */
  async rescore(keyId: string): Promise<void> {
    const key = await this.repo.keyById(keyId);
    if (!key) return;
    const run = await this.repo.startRescore(keyId, key.shift);
    if (run.finishedAt) return;
    let cursor = run.cursor;
    for (;;) {
      if ((await this.repo.latestKey(this.repo.db, key.shift))?.id !== keyId) break; // superseded
      const sheets = await this.repo.sheetsForScoring(key.shift, cursor, CHUNK);
      if (sheets.length === 0) break;
      const rows = sheets.map((s) => ({
        sheetId: s.id, keyId, applicationId: s.applicationId!, shift: key.shift,
        ...scoreSheet(s.responses as Responses, keyData(key)),
      }));
      cursor = sheets[sheets.length - 1].id;
      await this.repo.transaction(async (tx) => {
        await this.repo.insertScores(tx, rows);
        await this.repo.markScored(tx, sheets.map((s) => s.id));
        await this.repo.advanceRescore(tx, keyId, cursor, sheets.length);
      });
    }
    await this.repo.transaction(async (tx) => {
      await this.repo.finishRescore(tx, keyId, this.clock.now());
      await addToOutbox(tx, NORMALISE_REQUESTED, { reason: `key v${key.version} shift ${key.shift}` });
    });
    logger.info('re-scoring finished', { shift: key.shift, version: key.version });
  }

  // ---------- normalisation ----------

  /**
   * Normalises only when it is safe: every sheet read and resolved (none RECEIVED / READ / NEEDS_REVIEW),
   * every shift has a key, and no re-scoring is still running. Otherwise it waits (returns the reason).
   * Before computing, it catches up any sheet that missed a score for its shift's latest key.
   */
  async normaliseAll(): Promise<{ status: string; detail?: unknown }> {
    const [pending, running] = await Promise.all([
      this.repo.countByStatus(['RECEIVED', 'READ', 'NEEDS_REVIEW']),
      this.repo.unfinishedRescores(),
    ]);
    if (pending > 0 || running > 0) return { status: 'WAITING', detail: { sheetsPending: pending, rescoresRunning: running } };

    const keys = await Promise.all(SHIFTS.map((s) => this.repo.latestKey(this.repo.db, s)));
    const missing = SHIFTS.filter((_, i) => !keys[i]);
    if (missing.length) return { status: 'WAITING', detail: { shiftsWithoutKey: missing } };
    const latest = keys as AnswerKey[];

    for (const key of latest) await this.catchUp(key);

    const keyIds = latest.map((k) => k.id).sort();
    const previous = await this.repo.latestNormalisation();
    const rows = await this.repo.scoresForKeys(keyIds);
    if (previous && [...previous.keyIds].sort().join() === keyIds.join() && (previous.stats as any).overall?.n === rows.length) {
      return { status: 'UNCHANGED', detail: { version: previous.version } };
    }
    const result = normalise(rows);
    const dobs = await this.repo.dobs();
    const ranked = rankMerit(result.results, (id) => dobs.get(id) ?? null);
    const run = await this.repo.transaction(async (tx) => {
      const saved = await this.repo.saveNormalisation(tx, (previous?.version ?? 0) + 1, keyIds, { shifts: result.shifts, overall: result.overall }, ranked);
      await addToOutbox(tx, SCORES_NORMALISED, { runId: saved.id, version: saved.version, keyIds });
      return saved;
    }, 120_000);
    logger.info('normalisation done', { version: run.version, candidates: rows.length });
    return { status: 'DONE', detail: { version: run.version, candidates: rows.length, ...result.overall } };
  }

  private async catchUp(key: AnswerKey): Promise<void> {
    for (;;) {
      const missing = await this.repo.sheetsMissingScore(key.shift, key.id, CHUNK);
      if (missing.length === 0) return;
      await this.repo.transaction((tx) => this.repo.insertScores(tx, missing.map((s) => ({
        sheetId: s.id, keyId: key.id, applicationId: s.application_id, shift: key.shift,
        ...scoreSheet(s.responses as Responses, keyData(key)),
      }))));
      logger.warn('caught up missing scores', { shift: key.shift, count: missing.length });
    }
  }

  // ---------- reads ----------

  /** A candidate sees marks only after the announced publication minute (invariant 6). */
  async myScores(userId: string) {
    if (this.clock.now() < this.resultsPublishAt) throw forbidden('Results are not published yet');
    const candidate = await this.repo.candidateByUser(userId);
    if (!candidate) throw notFound('No result');
    return this.explanation(candidate.applicationId);
  }

  /**
   * Every mark traced to its sheet, key version and normalisation version (invariant 5), plus
   * "why did my marks change": the questions whose effect differs between the last two keys.
   */
  async explanation(applicationId: string) {
    const sheet = await this.repo.latestSheetOf(applicationId);
    if (!sheet) throw notFound('No scored sheet for this candidate');
    const [history, norm] = await Promise.all([this.repo.scoreHistory(sheet.id), this.repo.latestNormalisation()]);
    const keys = await this.repo.keysByIds(history.map((h) => h.keyId));
    const byId = new Map(history.map((h) => [h.keyId, h]));
    const normalised = norm ? await this.repo.normalisedFor(norm.id, applicationId) : null;
    const latest = keys[keys.length - 1];
    const previous = keys.length >= 2 ? keys[keys.length - 2] : undefined;

    return {
      applicationId,
      sheetId: sheet.id,
      shift: sheet.shift,
      history: keys.map((k) => {
        const s = byId.get(k.id)!;
        return { keyVersion: k.version, note: k.note, raw: s.rawQuarters / 4, correct: s.correct, wrong: s.wrong, blank: s.blank };
      }),
      normalised: normalised ? { normalisationVersion: norm!.version, keyVersion: latest?.version, value: Number(normalised.normalised) } : null,
      changesSincePreviousKey: previous && latest ? explainChange(sheet.responses as Responses, keyData(previous), keyData(latest)) : [],
    };
  }

  /**
   * Rebuilds a normalisation version's merit list from history alone: the stored scores of the exact
   * keys that version used, normalised and ranked again. If the list still exists, says whether the
   * rebuild matches it; if it was deleted, restores it under the same run.
   */
  async rebuildMerit(version: number) {
    const run = await this.repo.normalisationByVersion(version);
    if (!run) throw notFound('No such normalisation version');
    const rows = await this.repo.scoresForKeys(run.keyIds);
    const dobs = await this.repo.dobs();
    const rebuilt = rankMerit(normalise(rows).results, (id) => dobs.get(id) ?? null);
    const rebuiltHash = meritHash(rebuilt);

    const stored = await this.repo.meritRows(run.id);
    if (stored.length) {
      const storedHash = meritHash(stored);
      return { version, rows: rebuilt.length, rebuiltHash, storedHash, matches: storedHash === rebuiltHash, restored: false };
    }
    await this.repo.transaction((tx) => this.repo.restoreMerit(tx, run.id, rebuilt), 120_000);
    logger.warn('merit list restored from history', { version, rows: rebuilt.length });
    return { version, rows: rebuilt.length, rebuiltHash, storedHash: null, matches: null, restored: true };
  }

  /** For the results service: one page of a normalisation version in merit order. */
  async meritPage(version: number, afterRank: number, limit: number) {
    const run = await this.repo.normalisationByVersion(version);
    if (!run) throw notFound('No such normalisation version');
    const rows = await this.repo.meritPage(run.id, afterRank, limit);
    return {
      version,
      createdAt: run.createdAt,
      items: rows.map((r) => ({
        applicationId: r.application_id, userId: r.user_id, dob: r.dob, shift: r.shift,
        raw: Number(r.raw), normalised: Number(r.normalised), rank: r.rank,
      })),
    };
  }

  reviewQueue(limit: number) {
    return this.repo.reviewQueue(limit);
  }

  roster(limit: number) {
    return this.repo.roster(limit);
  }

  async status() {
    const [received, read, scored, needsReview, rescoring, norm] = await Promise.all([
      this.repo.countByStatus(['RECEIVED']),
      this.repo.countByStatus(['READ']),
      this.repo.countByStatus(['SCORED']),
      this.repo.countByStatus(['NEEDS_REVIEW']),
      this.repo.unfinishedRescores(),
      this.repo.latestNormalisation(),
    ]);
    return { sheets: { received, read, scored, needsReview }, rescoresRunning: rescoring, latestNormalisation: norm ? { version: norm.version, stats: norm.stats } : null };
  }
}
