import type { PaymentClient, PaymentOrderView } from '../../../shared/clients/PaymentClient';
import type { Clock } from '../../../shared/clock';
import { badRequest, conflict, forbidden } from '../../../shared/http/errors';
import { logger } from '../../../shared/logger';
import type { ScoringRepository, Tx } from '../repositories';

export const OBJECTION_UPHELD = 'objection.upheld.v1';
export const OBJECTION_FEE_PAISE = 10_000; // Rs 100 per question, decided on the server

/**
 * Objections to a provisional key. A candidate objects to a question of their own paper and pays
 * Rs 100 through the payment service. The subject experts' decision per question is final; every paid
 * objection on an upheld question is refunded (the payment service refunds exactly once).
 */
export class ObjectionService {
  constructor(private readonly repo: ScoringRepository, private readonly payments: PaymentClient, private readonly clock: Clock) {}

  /** Idempotent: filing the same objection again resumes its payment instead of creating another. */
  async file(userId: string, input: { shift: number; question: number; claimedAnswer: string | null; reason: string }): Promise<{ objectionId: string; status: string; order: PaymentOrderView | null }> {
    const candidate = await this.repo.candidateByUser(userId);
    if (!candidate?.shift) throw forbidden('Only candidates who sat the exam can object');
    if (candidate.shift !== input.shift) throw forbidden('You can only object to your own paper');
    const [key, decided] = await Promise.all([
      this.repo.latestKey(this.repo.db, input.shift),
      this.repo.decision(this.repo.db, input.shift, input.question),
    ]);
    if (!key) throw badRequest('No key has been published for this shift yet');
    if (decided) throw conflict('Objections on this question have already been decided');

    let objection = await this.repo.findObjection(candidate.applicationId, input.shift, input.question);
    if (!objection) {
      try {
        objection = await this.repo.createObjection({ applicationId: candidate.applicationId, userId, ...input });
      } catch (err: any) {
        if (err?.code !== 'P2002') throw err;
        objection = (await this.repo.findObjection(candidate.applicationId, input.shift, input.question))!; // lost a race
      }
    }
    if (objection.status !== 'AWAITING_PAYMENT') return { objectionId: objection.id, status: objection.status, order: null };
    const order = await this.payments.createOrder({ purpose: 'OBJECTION_FEE', referenceId: objection.id, payerId: userId, amountPaise: OBJECTION_FEE_PAISE });
    return { objectionId: objection.id, status: objection.status, order };
  }

  /** payment.succeeded.v1 for an objection fee. A payment arriving after the decision gets it at once. */
  async onFeePaid(tx: Tx, objectionId: string): Promise<void> {
    const objection = await this.repo.markObjectionPaid(tx, objectionId);
    if (!objection) return; // duplicate event
    const decision = await this.repo.decision(tx, objection.shift, objection.question);
    if (decision) await this.applyOutcome(tx, objection.shift, objection.question, decision.outcome as 'UPHELD' | 'REJECTED');
  }

  /**
   * The experts' decision on one question, final. Repeating the same decision changes nothing (no PAID
   * objections are left on the question); a different decision is refused.
   */
  async decide(shift: number, question: number, outcome: 'UPHELD' | 'REJECTED', note: string) {
    try {
      return await this.repo.transaction(async (tx) => {
        const existing = await this.repo.decision(tx, shift, question);
        if (existing && existing.outcome !== outcome) throw conflict(`Question ${question} was already ${existing.outcome}; decisions are final`);
        if (!existing) await this.repo.createDecision(tx, shift, question, outcome, note);
        const affected = await this.applyOutcome(tx, shift, question, outcome);
        return { shift, question, outcome, affected };
      });
    } catch (err: any) {
      if (err?.code === 'P2002') throw conflict('This decision is being recorded by someone else; check again');
      throw err;
    }
  }

  /** Paid objections take the outcome; upheld ones ask the payment service for a refund (outbox). */
  private async applyOutcome(tx: Tx, shift: number, question: number, outcome: 'UPHELD' | 'REJECTED'): Promise<number> {
    const ids = await this.repo.applyOutcome(tx, shift, question, outcome, this.clock.now());
    if (outcome === 'UPHELD' && ids.length) {
      await this.repo.addOutboxBatch(tx, OBJECTION_UPHELD, ids.map((id) => ({
        purpose: 'OBJECTION_FEE', referenceId: id, reason: `Objection upheld: shift ${shift}, question ${question}`,
      })));
    }
    if (ids.length) logger.info('objections decided', { shift, question, outcome, count: ids.length });
    return ids.length;
  }

  mine(userId: string) {
    return this.repo.objectionsOfUser(userId);
  }

  stats() {
    return this.repo.objectionStats();
  }

  questions() {
    return this.repo.objectionQuestions();
  }
}
