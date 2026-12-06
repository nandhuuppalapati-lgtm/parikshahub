import { randomBytes } from 'node:crypto';
import type { AdmitCard, Candidate, Prisma, PrismaClient, Seat } from '../../generated/admitcard/client';

export type Tx = Prisma.TransactionClient;
type Db = Tx | PrismaClient;

/** Database access only, no business rules. */
export class AdmitCardRepository {
  constructor(readonly db: PrismaClient) {}

  async upsertCandidate(tx: Tx, c: Candidate): Promise<void> {
    const { applicationId, ...data } = c;
    await tx.candidate.upsert({ where: { applicationId }, create: c, update: data });
  }

  /** Serialises all card changes for one candidate (photo update and seat change racing). */
  async lockCandidate(tx: Tx, applicationId: string): Promise<void> {
    await tx.$executeRaw`SELECT 1 FROM candidates WHERE application_id = ${applicationId} FOR UPDATE`;
  }

  getCandidate(db: Db, applicationId: string): Promise<Candidate | null> {
    return db.candidate.findUnique({ where: { applicationId } });
  }

  candidateByUser(userId: string): Promise<Candidate | null> {
    return this.db.candidate.findUnique({ where: { userId } });
  }

  /** Only moves forward: an older or repeated photo event (lower/equal version) changes nothing. */
  async updatePhoto(tx: Tx, applicationId: string, photoKey: string, photoVersion: number): Promise<boolean> {
    const { count } = await tx.candidate.updateMany({ where: { applicationId, photoVersion: { lt: photoVersion } }, data: { photoKey, photoVersion } });
    return count === 1;
  }

  getSeat(db: Db, applicationId: string): Promise<Seat | null> {
    return db.seat.findUnique({ where: { applicationId } });
  }

  async upsertSeat(tx: Tx, s: Seat): Promise<void> {
    const { applicationId, ...data } = s;
    await tx.seat.upsert({ where: { applicationId }, create: s, update: data });
  }

  currentCard(db: Db, applicationId: string): Promise<AdmitCard | null> {
    return db.admitCard.findFirst({ where: { applicationId, status: { not: 'SUPERSEDED' } } });
  }

  async latestVersion(tx: Tx, applicationId: string): Promise<number> {
    const r = await tx.admitCard.aggregate({ where: { applicationId }, _max: { version: true } });
    return r._max.version ?? 0;
  }

  createCard(tx: Tx, applicationId: string, version: number, reason: string): Promise<AdmitCard> {
    // 128 random bits: the QR token can't be guessed or enumerated.
    return tx.admitCard.create({ data: { applicationId, version, reason, verifyToken: randomBytes(16).toString('base64url') } });
  }

  async supersede(tx: Tx, id: string): Promise<void> {
    await tx.admitCard.update({ where: { id }, data: { status: 'SUPERSEDED' } });
  }

  getCard(id: string): Promise<AdmitCard | null> {
    return this.db.admitCard.findUnique({ where: { id } });
  }

  cardByToken(verifyToken: string): Promise<AdmitCard | null> {
    return this.db.admitCard.findUnique({ where: { verifyToken } });
  }

  /** QUEUED -> READY only; a card superseded while it was being drawn stays superseded. */
  async markReady(id: string, pdfKey: string, at: Date): Promise<boolean> {
    const { count } = await this.db.admitCard.updateMany({ where: { id, status: 'QUEUED' }, data: { status: 'READY', pdfKey, readyAt: at } });
    return count === 1;
  }

  async stats(): Promise<{ seats: number; byStatus: Record<string, number>; candidatesWithMoreThanOneCurrentCard: number }> {
    const [seats, groups, dupes] = await Promise.all([
      this.db.seat.count(),
      this.db.admitCard.groupBy({ by: ['status'], _count: { _all: true } }),
      this.db.$queryRaw<{ n: number }[]>`
        SELECT COUNT(*)::int AS n FROM (
          SELECT application_id FROM admit_cards WHERE status <> 'SUPERSEDED' GROUP BY application_id HAVING COUNT(*) > 1) d`,
    ]);
    return {
      seats,
      byStatus: Object.fromEntries(groups.map((g) => [g.status, g._count._all])),
      candidatesWithMoreThanOneCurrentCard: dupes[0]?.n ?? 0,
    };
  }
}
