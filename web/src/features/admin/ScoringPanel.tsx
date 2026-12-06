import type { AdminApi } from '../../api/admin';
import { Alert, Button, Card, KeyValues } from '../../components/ui';
import { useAction } from '../../hooks/useAction';
import { useResource } from '../../hooks/useResource';

/** Scoring progress, objections, and the normalise step (refused while anything is pending). */
export function ScoringPanel({ api, onChange }: { api: AdminApi; onChange: () => void }) {
  const objections = useResource(() => api.objectionStats());
  const { busy, feedback, run } = useAction();

  const normalise = () => run(async () => {
    const r = await api.normalise();
    onChange();
    if (r.status === 'WAITING') return `Not yet: ${JSON.stringify(r.detail)}`;
    return r.status === 'UNCHANGED' ? 'Nothing changed since the last normalisation.' : 'Normalisation done.';
  });

  const o = objections.data ?? {};
  return (
    <Card title="Scoring and objections">
      <p className="muted">Normalisation waits until every sheet is read or reviewed and no re-scoring is running.</p>
      <Button busy={busy} onClick={normalise}>Normalise now</Button>
      <h3>Objections</h3>
      <KeyValues rows={[
        ['Awaiting payment', o.AWAITING_PAYMENT ?? 0],
        ['Paid, undecided', o.PAID ?? 0],
        ['Upheld (refunded)', o.UPHELD ?? 0],
        ['Rejected', o.REJECTED ?? 0],
      ]} />
      <Alert feedback={feedback} />
    </Card>
  );
}
