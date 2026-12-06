import type { CandidateApi } from '../../api/candidate';
import type { AdmitCardStatus } from '../../api/types';
import { Alert, Button, Card, Empty, KeyValues, StatusPill } from '../../components/ui';
import { useAction } from '../../hooks/useAction';
import { usePolling } from '../../hooks/usePolling';

const SHIFT_TIMES: Record<number, string> = { 1: 'Day 1, 10:00 - 12:30', 2: 'Day 1, 15:00 - 17:30', 3: 'Day 2, 10:00 - 12:30' };

/** Where the admit card is (queued / ready), refreshing itself while it is being prepared. */
export function AdmitCardPanel({ api, card, onRefresh }: { api: CandidateApi; card: AdmitCardStatus | null; onRefresh: () => void }) {
  const { busy, feedback, run } = useAction();
  usePolling(onRefresh, 3000, card?.status === 'QUEUED');

  if (!card || card.status === 'NOT_CONFIRMED' || card.status === 'NOT_ALLOCATED') {
    return <Card title="Admit card"><Empty>Your admit card appears here once seats are allocated.</Empty></Card>;
  }
  return (
    <Card title="Admit card" actions={<StatusPill status={card.status} />}>
      <KeyValues rows={[
        ['Centre', card.centre],
        ['Shift', card.shift ? `${card.shift} (${SHIFT_TIMES[card.shift]})` : '-'],
        ['Seat', card.seatNo],
        ['Version', card.version],
      ]} />
      {card.status === 'QUEUED'
        ? <p className="muted">Your card is being prepared. This page updates by itself.</p>
        : <Button busy={busy} onClick={() => run(() => api.downloadCard())}>Download admit card (PDF)</Button>}
      <p className="muted small">If your photo or seat changes, a new version is issued and older cards stop verifying.</p>
      <Alert feedback={feedback} />
    </Card>
  );
}
