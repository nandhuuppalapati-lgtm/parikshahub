import { useState } from 'react';
import type { AdminApi } from '../../api/admin';
import { Alert, Button, Card, Field, Input, KeyValues, Select } from '../../components/ui';
import { demoKey } from '../../demo/demoSheets';
import { useAction } from '../../hooks/useAction';
import { useResource } from '../../hooks/useResource';

/**
 * Answer keys are data: publish the provisional key, then revisions (changed answers, dropped
 * questions). Every publication re-scores the shift's sheets in the background.
 */
export function KeysPanel({ api, onChange }: { api: AdminApi; onChange: () => void }) {
  const [shift, setShift] = useState(1);
  const key = useResource(() => api.currentKey(shift), [shift]);
  const [changes, setChanges] = useState('');
  const [drops, setDrops] = useState('');
  const [note, setNote] = useState('Revised after objections');
  const { busy, feedback, run } = useAction();

  const publishProvisional = () => run(async () => {
    const r = await api.publishKey(shift, demoKey(shift), [], 'Provisional key');
    await key.reload();
    onChange();
    return `Provisional key published for shift ${shift} (version ${r.version}). Sheets are being scored.`;
  });

  /** "12=C, 40=A" changes answers; "7, 33" drops questions. */
  const publishRevision = () => run(async () => {
    if (!key.data) throw new Error('Publish a provisional key first');
    const answers = key.data.answers.map((a) => [...a]);
    for (const part of changes.split(',').map((s) => s.trim()).filter(Boolean)) {
      const [q, opts] = part.split('=').map((s) => s.trim().toUpperCase());
      const n = Number(q);
      if (!(n >= 1 && n <= 150) || !/^[ABCD](\/[ABCD])*$/.test(opts ?? '')) throw new Error(`Cannot read "${part}". Use e.g. 12=C or 12=B/C`);
      answers[n - 1] = opts.split('/');
    }
    const dropped = drops.split(',').map((s) => Number(s.trim())).filter((n) => n >= 1 && n <= 150);
    const r = await api.publishKey(shift, answers, [...new Set([...key.data.dropped, ...dropped])], note);
    await key.reload();
    onChange();
    return `Version ${r.version} published. The shift is being re-scored, then normalisation follows.`;
  });

  return (
    <Card title="Answer keys">
      <div className="row">
        <Field label="Shift">
          <Select value={shift} onChange={(e) => setShift(Number(e.target.value))}>{[1, 2, 3].map((s) => <option key={s} value={s}>Shift {s}</option>)}</Select>
        </Field>
        {!key.data && <Button busy={busy} onClick={publishProvisional}>Publish provisional key</Button>}
      </div>
      {key.data && (
        <>
          <KeyValues rows={[['Current version', key.data.version], ['Note', key.data.note], ['Dropped questions', key.data.dropped.join(', ') || 'none']]} />
          <div className="form-grid">
            <Field label="Change answers" hint="e.g. 12=C, 40=B/C (two correct)"><Input value={changes} onChange={(e) => setChanges(e.target.value)} /></Field>
            <Field label="Drop questions" hint="e.g. 7, 33 (everyone gets the mark)"><Input value={drops} onChange={(e) => setDrops(e.target.value)} /></Field>
          </div>
          <Field label="Reason (shown to candidates)"><Input value={note} onChange={(e) => setNote(e.target.value)} /></Field>
          <div className="row"><Button busy={busy} disabled={!changes && !drops} onClick={publishRevision}>Publish revised key</Button></div>
        </>
      )}
      <Alert feedback={feedback} />
    </Card>
  );
}
