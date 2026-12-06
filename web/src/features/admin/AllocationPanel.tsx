import { useState } from 'react';
import type { AdminApi, AllocationRun } from '../../api/admin';
import { Alert, Button, Card, Checkbox, Field, Input, KeyValues, StatusPill } from '../../components/ui';
import { useAction } from '../../hooks/useAction';
import { usePolling } from '../../hooks/usePolling';

/** Commit (once) or verify the allocation, watch the run, cancel a centre. */
export function AllocationPanel({ api, onChange }: { api: AdminApi; onChange: () => void }) {
  const [run, setRun] = useState<AllocationRun | null>(null);
  const [allowShortfall, setAllowShortfall] = useState(false);
  const [centre, setCentre] = useState('');
  const { busy, feedback, run: act } = useAction();

  const active = run?.status === 'QUEUED' || run?.status === 'RUNNING';
  usePolling(() => {
    if (run) void api.run(run.id).then((r) => {
      setRun(r);
      if (r.status === 'DONE' || r.status === 'FAILED') onChange();
    });
  }, 1000, active);

  const start = (mode: 'commit' | 'verify') => act(async () => {
    if (mode === 'commit' && !confirm('Commit seats for every confirmed candidate? This can be done once.')) return;
    setRun(await api.startRun(mode, allowShortfall));
  });

  const cancel = () => act(async () => {
    if (!confirm(`Cancel centre ${centre}? Its candidates will be moved and their admit cards reissued.`)) return;
    const r = await api.cancelCentre(centre.trim());
    onChange();
    return `${r.moved} of ${r.displaced} candidates moved${r.unplaced ? `, ${r.unplaced} without a seat (alerted)` : ''}.`;
  });

  return (
    <Card title="Seat allocation">
      <p className="muted">Runs once after applications close. "Verify" recomputes and must give the identical result.</p>
      <Checkbox label="Allow shortfall (seat whoever fits, list the rest)" checked={allowShortfall} onChange={setAllowShortfall} />
      <div className="row">
        <Button busy={busy} disabled={active} onClick={() => start('commit')}>Commit allocation</Button>
        <Button variant="secondary" busy={busy} disabled={active} onClick={() => start('verify')}>Verify (re-run)</Button>
      </div>
      {run && (
        <KeyValues rows={[
          ['Run', <><StatusPill status={run.status} /> {run.mode}</>],
          ['Allocated', run.allocated ?? '-'],
          ['Unallocated', run.unallocated ?? '-'],
          ...(run.mode === 'verify' && run.status === 'DONE' ? [['Identical to committed', run.matches ? 'yes' : 'NO'] as [string, string]] : []),
          ...(run.error ? [['Reason', run.error] as [string, string]] : []),
        ]} />
      )}
      <h3>Cancel a centre</h3>
      <div className="row">
        <Field label="Centre code (e.g. D03C01)"><Input value={centre} onChange={(e) => setCentre(e.target.value)} /></Field>
        <Button variant="danger" busy={busy} disabled={!centre} onClick={cancel}>Cancel centre</Button>
      </div>
      <Alert feedback={feedback} />
    </Card>
  );
}
