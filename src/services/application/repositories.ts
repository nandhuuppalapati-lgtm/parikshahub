import type { Application, OtpChallenge, Prisma, PrismaClient, User } from '../../generated/application/client';
import type { OtpPurpose, Role } from '../../generated/application/enums';

export type Tx = Prisma.TransactionClient;

/** Database access only, no business rules. */
export class UserRepository {
  constructor(private readonly db: PrismaClient) {}

  findById(id: string): Promise<User | null> {
    return this.db.user.findUnique({ where: { id } });
  }

  findByPhone(phone: string): Promise<User | null> {
    return this.db.user.findUnique({ where: { phone } });
  }

  findByUsername(username: string): Promise<User | null> {
    return this.db.user.findUnique({ where: { username } });
  }

  async isPhoneOrEmailTaken(phone: string, email: string): Promise<boolean> {
    const found = await this.db.user.findFirst({ where: { OR: [{ phone }, { email }] }, select: { id: true } });
    return found !== null;
  }

  /** New candidate together with an empty (DRAFT) application form. */
  createCandidate(tx: Tx, phone: string, email: string): Promise<User> {
    return tx.user.create({ data: { role: 'candidate', phone, email, application: { create: {} } } });
  }

  /** Idempotent: creating demo staff twice just updates the password. */
  upsertStaff(username: string, role: Role, passwordHash: string): Promise<User> {
    return this.db.user.upsert({ where: { username }, create: { username, role, passwordHash }, update: { passwordHash, role } });
  }

  /** New phone and token version + 1 in one update, so every older login token stops working. */
  changePhone(tx: Tx, userId: string, phone: string): Promise<User> {
    return tx.user.update({ where: { id: userId }, data: { phone, tokenVersion: { increment: 1 } } });
  }
}

export class OtpRepository {
  constructor(private readonly db: PrismaClient) {}

  create(data: { purpose: OtpPurpose; destination: string; codeHash: string; createdAt: Date; expiresAt: Date }): Promise<OtpChallenge> {
    return this.db.otpChallenge.create({ data });
  }

  /** Newest challenge for this destination+purpose. Asking for a new code makes older ones irrelevant. */
  latest(destination: string, purpose: OtpPurpose): Promise<OtpChallenge | null> {
    return this.db.otpChallenge.findFirst({ where: { destination, purpose }, orderBy: { createdAt: 'desc' } });
  }

  countSince(destination: string, purpose: OtpPurpose, since: Date): Promise<number> {
    return this.db.otpChallenge.count({ where: { destination, purpose, createdAt: { gte: since } } });
  }

  /** Atomic +1 (no read-then-write), so parallel wrong guesses are all counted. */
  async addAttempt(id: string): Promise<void> {
    await this.db.$executeRaw`UPDATE otp_challenges SET attempts = attempts + 1 WHERE id = ${id}`;
  }

  /** Single use: only one caller can flip consumed_at from NULL. Returns false if already used. */
  async consume(tx: Tx, id: string, at: Date): Promise<boolean> {
    const n = await tx.$executeRaw`UPDATE otp_challenges SET consumed_at = ${at} WHERE id = ${id} AND consumed_at IS NULL`;
    return n === 1;
  }
}

export class ApplicationRepository {
  constructor(readonly db: PrismaClient) {}

  transaction<T>(fn: (tx: Tx) => Promise<T>): Promise<T> {
    return this.db.$transaction(fn, { timeout: 15_000 });
  }

  findByUserId(userId: string): Promise<Application | null> {
    return this.db.application.findUnique({ where: { userId } });
  }

  /** Edits only while still a draft. Returns the number of rows changed (0 = not a draft anymore). */
  async updateDraft(userId: string, data: Prisma.ApplicationUpdateManyMutationInput): Promise<number> {
    const { count } = await this.db.application.updateMany({ where: { userId, status: 'DRAFT' }, data });
    return count;
  }

  async markSubmitted(tx: Tx, id: string, at: Date): Promise<boolean> {
    const { count } = await tx.application.updateMany({ where: { id, status: 'DRAFT' }, data: { status: 'SUBMITTED', submittedAt: at } });
    return count === 1;
  }

  /** SUBMITTED -> CONFIRMED. False if it was already confirmed (duplicate payment event). */
  async markConfirmed(tx: Tx, id: string, at: Date): Promise<Application | null> {
    const { count } = await tx.application.updateMany({ where: { id, status: 'SUBMITTED' }, data: { status: 'CONFIRMED', confirmedAt: at } });
    return count === 1 ? tx.application.findUnique({ where: { id } }) : null;
  }

  async phoneOf(tx: Tx, userId: string): Promise<string | null> {
    return (await tx.user.findUnique({ where: { id: userId }, select: { phone: true } }))?.phone ?? null;
  }

  setPhoto(tx: Tx, id: string, photoKey: string): Promise<Application> {
    return tx.application.update({ where: { id }, data: { photoKey, photoVersion: { increment: 1 } } });
  }

  /** Keyset pagination (cursor = last id seen): O(limit) per page, no OFFSET scans. */
  list(status: Application['status'] | undefined, cursor: string | undefined, limit: number): Promise<Application[]> {
    return this.db.application.findMany({
      where: status ? { status } : {},
      orderBy: { id: 'asc' },
      take: limit,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
    });
  }
}
