import { useState } from 'react';
import type { CandidateApi } from '../../api/candidate';
import { Alert, Button, Card } from '../../components/ui';
import { useAction } from '../../hooks/useAction';
import { usePolling } from '../../hooks/usePolling';

/**
 * Starts (or resumes) the fee payment. The order is idempotent on the server, so pressing Pay twice
 * opens the same order. After checkout we poll until the payment is confirmed.
 */
export function PaymentPanel({ api, onPaid }: { api: CandidateApi; onPaid: () => void }) {
  const [checkoutOpened, setCheckoutOpened] = useState(false);
  const { busy, feedback, run } = useAction();

  usePolling(onPaid, 3000, checkoutOpened);

  const pay = () => run(async () => {
    const order = await api.pay();
    if (order.checkoutUrl) window.open(order.checkoutUrl, '_blank', 'noopener');
    setCheckoutOpened(true);
    return 'Complete the payment in the checkout window. This page updates by itself.';
  });

  return (
    <Card title="Application fee">
      <p>Your application is submitted. Pay the fee of <strong>Rs 500</strong> to confirm it.</p>
      <p className="muted">If the payment page times out, don't pay again: we check with the payment provider and confirm it automatically.</p>
      <Button busy={busy} onClick={pay}>{checkoutOpened ? 'Reopen checkout' : 'Pay Rs 500'}</Button>
      <Alert feedback={feedback} />
    </Card>
  );
}
