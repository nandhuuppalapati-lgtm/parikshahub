import type { MeritRow, MeritSource } from '../../../shared/clients/MeritClient';
import { logger } from '../../../shared/logger';
import type { DepartmentWebhook } from '../adapters/DepartmentWebhook';
import type { DepartmentRepository } from '../departmentRepository';
import type { Tx } from '../repositories';

export const RESULTS_PUBLISHED = 'results.published.v1';

export interface Publication {
  revision: number;
  publishAt: string;
  reason: string;
}

export interface DeliveryOptions {
  baseRetryMs: number; // first retry after this, doubling
  maxRetryMs: number; // back-off cap (production: 30 min; a department down for a day keeps getting tries)
  alertAfterMs: number; // still undelivered after this -> ALERT log line
}

/**
 * Tells every recruiting department who it selected, for each published revision (with what changed
 * since the previous one). Selection: departments in code order take the next `posts` ranks of the
 * merit list. Delivery is signed and retried until the department answers, even after a day of
 * downtime; never before the publication minute.
 */
export class DepartmentService {
  constructor(
    private readonly repo: DepartmentRepository,
    private readonly merit: MeritSource,
    private readonly webhook: DepartmentWebhook,
    private readonly opts: DeliveryOptions,
  ) {}

  /** Network reads happen here, outside any transaction; the inserts go in `save` (inbox transaction). */
  async prepare(p: Publication) {
    const departments = await this.repo.departments();
    const totalPosts = departments.reduce((n, d) => n + d.posts, 0);
    const top: MeritRow[] = [];
    while (top.length < totalPosts) {
      const page = await this.merit.page(p.revision, top.length ? top[top.length - 1].rank : 0, Math.min(5000, totalPosts - top.length));
      if (page.length === 0) break;
      top.push(...page);
    }
    const previous = await this.repo.previousSelections(p.revision);
    let start = 0;
    return departments.map((d) => {
      const selected = top.slice(start, start + d.posts).map((r) => ({ applicationId: r.applicationId, rank: r.rank }));
      start += d.posts;
      const before = new Set(previous.get(d.code) ?? []);
      const now = new Set(selected.map((s) => s.applicationId));
      return {
        departmentCode: d.code,
        revision: p.revision,
        nextAttemptAt: new Date(p.publishAt),
        payload: {
          department: d.code,
          revision: p.revision,
          publishedAt: p.publishAt,
          reason: p.reason,
          selected,
          changes: previous.size ? { added: [...now].filter((id) => !before.has(id)), removed: [...before].filter((id) => !now.has(id)) } : null,
        },
      };
    });
  }

  async save(tx: Tx, deliveries: Awaited<ReturnType<DepartmentService['prepare']>>): Promise<void> {
    await this.repo.createDeliveries(tx, deliveries);
  }

  /** Worker: deliver what is due, in parallel; failures back off exponentially up to the cap. */
  async deliverDue(): Promise<number> {
    const due = await this.repo.claimDue(20);
    await Promise.all(due.map(async (d) => {
      try {
        await this.webhook.deliver(d.webhook_url, d.secret, d.id, JSON.stringify(d.payload));
        await this.repo.markDelivered(d.id);
      } catch (err) {
        const delay = Math.min(this.opts.baseRetryMs * 2 ** (d.attempts - 1), this.opts.maxRetryMs);
        await this.repo.retryLater(d.id, delay, String(err));
        const late = Date.now() - new Date(d.created_at).getTime() > this.opts.alertAfterMs;
        logger[late ? 'error' : 'warn'](late ? 'ALERT department still unreachable' : 'department delivery failed, will retry', {
          department: d.department_code, revision: d.revision, attempt: d.attempts, error: String(err),
        });
      }
    }));
    return due.length;
  }

  async status(revision: number) {
    const rows = await this.repo.stats(revision);
    return {
      revision,
      delivered: rows.filter((r) => r.deliveredAt).length,
      pending: rows.filter((r) => !r.deliveredAt).map((r) => ({ department: r.departmentCode, attempts: r.attempts, lastError: r.lastError })),
    };
  }

  /** Demo data: 40 departments of 25 posts each, pointing at the department simulator. */
  async seedDemo(simulatorUrl: string): Promise<void> {
    await this.repo.createDepartments(Array.from({ length: 40 }, (_, i) => {
      const code = `DEPT${String(i + 1).padStart(2, '0')}`;
      return { code, name: `Department ${i + 1}`, posts: 25, webhookUrl: `${simulatorUrl}/departments/${code}/webhook`, secret: `demo-secret-${code}` };
    }));
  }
}
