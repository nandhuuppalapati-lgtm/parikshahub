import { useState } from 'react';
import type { AdminApi, ReviewSheet } from '../../api/admin';
import { Alert, Button, Card, Empty, KeyValues, StatusPill } from '../../components/ui';
import { useAction } from '../../hooks/useAction';
import { useResource } from '../../hooks/useResource';

const REASONS: Record<string, string> = {
  UNREADABLE: 'The machine could not read the marks',
  CORRUPT_IMAGE: 'The scanned image is damaged: work from the paper sheet',
  MARKED_ABSENT: 'The centre marked this candidate absent',
  UNKNOWN_CANDIDATE: 'No candidate with this application id sat the exam',
  WRONG_SHIFT: 'Sheet from a different shift than the candidate\'s',
  BARCODE_MISMATCH: 'Barcode and sheet content disagree',
};

/** Sheets a person must decide: score them with the marks read from the paper, or void them. */
export function ReviewQueue({ api, onChange }: { api: AdminApi; onChange: () => void }) {
  const queue = useResource(() => api.reviewQueue());
  const [open, setOpen] = useState<ReviewSheet | null>(null);
  const { busy, feedback, run } = useAction();

  const view = (id: string) => run(async () => setOpen(await api.reviewSheet(id)));
  const done = async (text: string) => {
    setOpen(null);
    await queue.reload();
    onChange();
    return text;
  };
  const score = () => run(async () => {
    if (!open?.scan || !open.applicationId || !open.shift) throw new Error('No readable scan: enter the marks from the paper sheet');
    await api.scoreSheet(open.sheetId, open.applicationId, open.shift, open.scan.responses);
    return done('Scored with the marks checked against the paper.');
  });
  const voidIt = () => run(async () => {
    if (!open || !confirm('Void this sheet? It will not count for this candidate.')) return;
    await api.voidSheet(open.sheetId);
    return done('Sheet voided.');
  });

  const items = queue.data ?? [];
  return (
    <Card title={<>Review queue <StatusPill status={items.length ? 'QUEUED' : 'DONE'} /></>} actions={<Button variant="ghost" onClick={() => void queue.reload()}>Refresh</Button>}>
      <p className="muted small">Normalisation waits until this queue is empty.</p>
      {items.length === 0 ? <Empty>Nothing waiting.</Empty> : (
        <table className="table">
          <thead><tr><th>Sheet</th><th>Reason</th><th /></tr></thead>
          <tbody>
            {items.slice(0, 8).map((s) => (
              <tr key={s.id}>
                <td><code>{s.id.slice(0, 16)}…</code></td>
                <td>{s.reviewReason?.replace(/_/g, ' ').toLowerCase()}</td>
                <td><Button variant="secondary" disabled={busy} onClick={() => view(s.id)}>Open</Button></td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {items.length > 8 && <p className="muted small">and {items.length - 8} more</p>}
      {open && (
        <div className="review-open">
          <KeyValues rows={[
            ['Reason', REASONS[open.reason ?? ''] ?? open.reason],
            ['Application', open.applicationId ?? 'unknown'],
            ['Shift', open.shift ?? '-'],
            ['Answers on the scan', open.scan ? `${open.scan.responses.filter(Boolean).length} of 150 marked` : 'image unreadable'],
          ]} />
          <div className="row">
            <Button busy={busy} disabled={!open.scan} onClick={score}>Marks checked: score it</Button>
            <Button variant="danger" busy={busy} onClick={voidIt}>Void sheet</Button>
          </div>
        </div>
      )}
      <Alert feedback={feedback} />
    </Card>
  );
}
