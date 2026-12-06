import { useState } from 'react';
import type { AdminApi } from '../../api/admin';
import { Alert, Button, Card, Field, Input } from '../../components/ui';
import { useAction } from '../../hooks/useAction';
import { useResource } from '../../hooks/useResource';

/** Schedule a prepared revision to go live at an exact minute; corrections need a reason. */
export function PublishPanel({ api, onChange }: { api: AdminApi; onChange: () => void }) {
  const status = useResource(() => api.resultsStatus());
  const prepared = Object.keys(status.data?.prepared ?? {}).map(Number).sort((a, b) => b - a);
  const [revision, setRevision] = useState('');
  const [minutes, setMinutes] = useState('1');
  const [reason, setReason] = useState('');
  const { busy, feedback, run } = useAction();

  const publish = () => run(async () => {
    const rev = Number(revision || prepared[0]);
    const at = new Date(Date.now() + Number(minutes) * 60_000);
    await api.publish(rev, at.toISOString(), reason || undefined);
    await status.reload();
    onChange();
    return `Revision ${rev} goes live at ${at.toLocaleTimeString('en-IN')}. Nobody sees it a second earlier.`;
  });

  return (
    <Card title="Publish results">
      <p className="muted">Prepared revisions: {prepared.length ? prepared.join(', ') : 'none yet (normalise first)'}</p>
      <div className="form-grid three">
        <Field label="Revision"><Input value={revision} placeholder={prepared[0] ? String(prepared[0]) : ''} onChange={(e) => setRevision(e.target.value)} /></Field>
        <Field label="Live in (minutes)"><Input inputMode="numeric" value={minutes} onChange={(e) => setMinutes(e.target.value)} /></Field>
        <Field label="Reason (for corrections)"><Input value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
      </div>
      <Button busy={busy} disabled={!prepared.length && !revision} onClick={publish}>Schedule publication</Button>
      {status.data?.publications.length ? (
        <table className="table">
          <thead><tr><th>Revision</th><th>Goes live</th><th>Reason</th></tr></thead>
          <tbody>{status.data.publications.map((p) => <tr key={p.revision}><td>{p.revision}</td><td>{new Date(p.publishAt).toLocaleString('en-IN')}</td><td>{p.reason}</td></tr>)}</tbody>
        </table>
      ) : null}
      <Alert feedback={feedback} />
    </Card>
  );
}
