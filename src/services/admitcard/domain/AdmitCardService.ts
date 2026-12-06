import type { Seat } from '../../../generated/admitcard/client';
import type { Clock } from '../../../shared/clock';
import { conflict, notFound } from '../../../shared/http/errors';
import { logger } from '../../../shared/logger';
import { addToOutbox } from '../../../shared/messaging/outbox';
import type { FileStorage } from '../../../shared/storage/s3';
import type { AdmitCardRepository, Tx } from '../repositories';
import type { CardRenderer } from './CardRenderer';

// Two lanes: a reissued card (photo/seat changed) must not wait behind a 9-lakh bulk run,
// so it goes to its own queue that workers drain in parallel with the bulk queue.
export const GENERATE_BULK = 'admitcard.generate.bulk.v1';
export const GENERATE_URGENT = 'admitcard.generate.urgent.v1';

export interface CandidateEvent { applicationId: string; userId: string; name: string; photoKey: string | null; photoVersion: number }
export interface PhotoEvent { applicationId: string; photoKey: string; photoVersion: number }
export interface SeatEvent { applicationId: string; centreCode: string; centreName: string; district: number; shift: number; seatNo: number; scribeSeatNo: number | null }

const sameSeat = (a: Seat, b: Seat) =>
  a.centreCode === b.centreCode && a.shift === b.shift && a.seatNo === b.seatNo && a.scribeSeatNo === b.scribeSeatNo;

export class AdmitCardService {
  constructor(
    private readonly repo: AdmitCardRepository,
    private readonly files: FileStorage,
    private readonly renderer: CardRenderer,
    private readonly clock: Clock,
    private readonly verifyBaseUrl: string,
  ) {}

  // ---------- event handlers (run inside the inbox transaction) ----------

  async onCandidateConfirmed(tx: Tx, e: CandidateEvent): Promise<void> {
    await this.repo.upsertCandidate(tx, { applicationId: e.applicationId, userId: e.userId, name: e.name, photoKey: e.photoKey, photoVersion: e.photoVersion });
    await this.repo.lockCandidate(tx, e.applicationId);
    await this.ensureCard(tx, e.applicationId);
  }

  /** First seat -> first card. A different seat later (centre cancelled) -> reissue, urgently. */
  async onSeatAllocated(tx: Tx, e: SeatEvent): Promise<void> {
    await this.repo.lockCandidate(tx, e.applicationId);
    const seat: Seat = {
      applicationId: e.applicationId, centreCode: e.centreCode, centreName: e.centreName,
      district: e.district, shift: e.shift, seatNo: e.seatNo, scribeSeatNo: e.scribeSeatNo,
    };
    const previous = await this.repo.getSeat(tx, e.applicationId);
    // Same seat again: nothing changed, but still make sure a card exists (ensureCard is idempotent).
    if (previous && sameSeat(previous, seat)) return this.ensureCard(tx, e.applicationId);
    await this.repo.upsertSeat(tx, seat);
    if (previous) await this.reissue(tx, e.applicationId, 'SEAT_CHANGED');
    else await this.ensureCard(tx, e.applicationId);
  }

  /** New photo after confirmation -> only this candidate's card is redrawn, ahead of the bulk run. */
  async onPhotoUpdated(tx: Tx, e: PhotoEvent): Promise<void> {
    await this.repo.lockCandidate(tx, e.applicationId);
    if (!(await this.repo.updatePhoto(tx, e.applicationId, e.photoKey, e.photoVersion))) return; // old or repeated
    await this.reissue(tx, e.applicationId, 'PHOTO_UPDATED');
  }

  /** A card needs both the candidate's details and a seat; whichever event arrives second creates it. */
  private async ensureCard(tx: Tx, applicationId: string): Promise<void> {
    const candidate = await this.repo.getCandidate(tx, applicationId);
    const seat = await this.repo.getSeat(tx, applicationId);
    if (!candidate || !seat || (await this.repo.currentCard(tx, applicationId))) return;
    await this.createVersion(tx, applicationId, 'BULK', GENERATE_BULK);
  }

  /** The old card becomes SUPERSEDED (its QR stops verifying) in the same transaction as the new one. */
  private async reissue(tx: Tx, applicationId: string, reason: string): Promise<void> {
    const current = await this.repo.currentCard(tx, applicationId);
    if (!current) return this.ensureCard(tx, applicationId);
    await this.repo.supersede(tx, current.id);
    await this.createVersion(tx, applicationId, reason, GENERATE_URGENT);
  }

  private async createVersion(tx: Tx, applicationId: string, reason: string, job: string): Promise<void> {
    const version = (await this.repo.latestVersion(tx, applicationId)) + 1;
    const card = await this.repo.createCard(tx, applicationId, version, reason);
    await addToOutbox(tx, job, { cardId: card.id, applicationId, version }); // the job is queued with the card
  }

  // ---------- worker ----------

  /**
   * Draws one card. Safe to repeat: the file name is fixed per version (a retry overwrites the same
   * file) and READY is only set on a still-QUEUED card. The job is acked only after this returns.
   */
  async generate(cardId: string): Promise<void> {
    const card = await this.repo.getCard(cardId);
    if (!card || card.status !== 'QUEUED') return; // done already, or superseded meanwhile
    const [candidate, seat] = await Promise.all([
      this.repo.getCandidate(this.repo.db, card.applicationId),
      this.repo.getSeat(this.repo.db, card.applicationId),
    ]);
    if (!candidate || !seat) throw new Error(`card ${cardId}: candidate or seat missing`);
    const photo = candidate.photoKey ? await this.files.get(candidate.photoKey) : null;

    const pdf = await this.renderer.render({
      applicationId: card.applicationId,
      name: candidate.name,
      version: card.version,
      centreCode: seat.centreCode,
      centreName: seat.centreName,
      district: seat.district,
      shift: seat.shift,
      seatNo: seat.seatNo,
      scribeSeatNo: seat.scribeSeatNo,
      photo,
      verifyUrl: `${this.verifyBaseUrl}/?verify=${card.verifyToken}`, // opens the portal's verify page
    });
    const key = `cards/${card.applicationId}/v${card.version}.pdf`;
    await this.files.put(key, pdf, 'application/pdf');
    const ready = await this.repo.markReady(card.id, key, this.clock.now());
    if (ready) logger.info('admit card ready', { applicationId: card.applicationId, version: card.version });
  }

  // ---------- reads ----------

  /** "Where is my card?" for the logged-in candidate: never blocks on generation. */
  async myCard(userId: string) {
    const candidate = await this.repo.candidateByUser(userId);
    if (!candidate) return { status: 'NOT_CONFIRMED' };
    const [card, seat] = await Promise.all([
      this.repo.currentCard(this.repo.db, candidate.applicationId),
      this.repo.getSeat(this.repo.db, candidate.applicationId),
    ]);
    if (!card || !seat) return { status: 'NOT_ALLOCATED' };
    return {
      status: card.status, // QUEUED (being prepared) or READY
      version: card.version,
      centre: `${seat.centreName} (${seat.centreCode})`,
      shift: seat.shift,
      seatNo: seat.seatNo,
      download: card.status === 'READY' ? '/api/admit-cards/me/pdf' : null,
    };
  }

  async myPdf(userId: string): Promise<Buffer> {
    const candidate = await this.repo.candidateByUser(userId);
    const card = candidate ? await this.repo.currentCard(this.repo.db, candidate.applicationId) : null;
    if (!card) throw notFound('No admit card yet');
    if (card.status !== 'READY' || !card.pdfKey) throw conflict('Your admit card is still being prepared');
    const pdf = await this.files.get(card.pdfKey);
    if (!pdf) throw notFound('Admit card file missing');
    return pdf;
  }

  /** Public QR check. Shows only what a gate officer needs; a replaced card reports REVOKED. */
  async verify(token: string) {
    const card = await this.repo.cardByToken(token);
    if (!card) return { valid: false, status: 'UNKNOWN' };
    if (card.status === 'SUPERSEDED') return { valid: false, status: 'REVOKED', version: card.version };
    const [candidate, seat] = await Promise.all([
      this.repo.getCandidate(this.repo.db, card.applicationId),
      this.repo.getSeat(this.repo.db, card.applicationId),
    ]);
    return {
      valid: card.status === 'READY',
      status: card.status,
      version: card.version,
      applicationId: card.applicationId, // printed on the card; centre staff record attendance with it
      name: candidate?.name,
      centre: seat ? `${seat.centreName} (${seat.centreCode})` : null,
      shift: seat?.shift,
      seatNo: seat?.seatNo,
    };
  }

  stats() {
    return this.repo.stats();
  }
}
