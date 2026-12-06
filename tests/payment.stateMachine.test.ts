import { describe, expect, it } from 'vitest';
import { nextStatus } from '../src/services/payment/stateMachine';

const ok = { amountMatches: true, paidByAnotherOrder: false };

describe('payment state machine', () => {
  it('captures a new order', () => {
    expect(nextStatus('CREATED', 'captured', ok)).toBe('PAID');
  });

  it('ignores a duplicate success callback', () => {
    expect(nextStatus('PAID', 'captured', ok)).toBeNull();
  });

  it('never moves a paid order back to failed', () => {
    expect(nextStatus('PAID', 'failed', ok)).toBeNull();
  });

  it('lets a late success win over an earlier failure', () => {
    expect(nextStatus('FAILED', 'captured', ok)).toBe('PAID');
  });

  it('refunds a second capture for an already paid reference', () => {
    expect(nextStatus('CREATED', 'captured', { amountMatches: true, paidByAnotherOrder: true })).toBe('REFUND_PENDING');
  });

  it('flags a capture with the wrong amount instead of accepting it', () => {
    expect(nextStatus('CREATED', 'captured', { amountMatches: false, paidByAnotherOrder: false })).toBe('AMOUNT_MISMATCH');
  });

  it('marks an open order failed, and ignores "created"', () => {
    expect(nextStatus('CREATED', 'failed', ok)).toBe('FAILED');
    expect(nextStatus('CREATED', 'created', ok)).toBeNull();
  });
});
