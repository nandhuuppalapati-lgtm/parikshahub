import type { Department, Prisma, PrismaClient } from '../../generated/notification/client';

type Tx = Prisma.TransactionClient;

export interface DueDelivery {
  id: string;
  department_code: string;
  revision: number;
  payload: unknown;
  attempts: number;
  created_at: Date;
  webhook_url: string;
  secret: string;
}

/** Departments and their deliveries. Database access only. */
export class DepartmentRepository {
  constructor(readonly db: PrismaClient) {}

  departments(): Promise<Department[]> {
    return this.db.department.findMany({ orderBy: { code: 'asc' } });
  }

  async createDepartments(list: Department[]): Promise<void> {
    await this.db.department.createMany({ data: list, skipDuplicates: true });
  }

  /** Who each department selected in its latest delivery before `revision` (for the change list). */
  async previousSelections(revision: number): Promise<Map<string, string[]>> {
    const rows = await this.db.$queryRaw<{ department_code: string; payload: { selected: { applicationId: string }[] } }[]>`
      SELECT DISTINCT ON (department_code) department_code, payload FROM department_deliveries
      WHERE revision < ${revision} ORDER BY department_code, revision DESC`;
    return new Map(rows.map((r) => [r.department_code, r.payload.selected.map((s) => s.applicationId)]));
  }

  /** One delivery per department and revision; a repeated announcement inserts nothing. */
  async createDeliveries(tx: Tx, rows: { departmentCode: string; revision: number; payload: object; nextAttemptAt: Date }[]): Promise<void> {
    await tx.departmentDelivery.createMany({ data: rows, skipDuplicates: true });
  }

  /**
   * Claims due deliveries with a lease: next_attempt_at moves 60 s ahead, so other workers skip them;
   * if this worker dies, the lease runs out and someone else retries.
   */
  claimDue(limit: number): Promise<DueDelivery[]> {
    return this.db.$queryRaw<DueDelivery[]>`
      UPDATE department_deliveries d SET next_attempt_at = now() + interval '60 seconds', attempts = d.attempts + 1
      FROM departments dep
      WHERE dep.code = d.department_code AND d.id IN (
        SELECT id FROM department_deliveries WHERE delivered_at IS NULL AND next_attempt_at <= now()
        ORDER BY next_attempt_at LIMIT ${limit} FOR UPDATE SKIP LOCKED)
      RETURNING d.id, d.department_code, d.revision, d.payload, d.attempts, d.created_at, dep.webhook_url, dep.secret`;
  }

  async markDelivered(id: string): Promise<void> {
    await this.db.departmentDelivery.update({ where: { id }, data: { deliveredAt: new Date(), lastError: null } });
  }

  async retryLater(id: string, delayMs: number, error: string): Promise<void> {
    await this.db.departmentDelivery.update({ where: { id }, data: { nextAttemptAt: new Date(Date.now() + delayMs), lastError: error.slice(0, 300) } });
  }

  stats(revision: number) {
    return this.db.departmentDelivery.findMany({
      where: { revision },
      select: { departmentCode: true, attempts: true, deliveredAt: true, lastError: true },
      orderBy: { departmentCode: 'asc' },
    });
  }
}
