import { useMemo, useState } from 'react';
import { hubApi } from '../../api/staff';
import { Alert, Button, Card, Checkbox, Empty, Field, Input, StatTile } from '../../components/ui';
import { demoSheet, type DemoSheet } from '../../demo/demoSheets';
import { useAction } from '../../hooks/useAction';
import { useResource } from '../../hooks/useResource';
import { useSession } from '../../hooks/useSession';
import { StaffLogin } from '../staff/StaffLogin';

const PARALLEL = 8;

interface Progress {
  total: number;
  sent: number;
  stored: number;
  duplicates: number;
}

/** A batch's sheets: candidates [offset, offset + count) of the demo roster, recoverable from the id. */
const batchId = (offset: number, count: number) => `HUB1-${offset}-${count}-${Date.now().toString(36)}`;
const sliceOf = (id: string) => {
  const [, offset, count] = id.split('-');
  return { offset: Number(offset), count: Number(count) };
};

function HubDesk({ token, onLogout }: { token: string; onLogout: () => void }) {
  const api = useMemo(() => hubApi(token), [token]);
  const batches = useResource(() => api.batches());
  const [count, setCount] = useState('200');
  const [offset, setOffset] = useState('0');
  const [dropAfter, setDropAfter] = useState(true);
  const [unreadable, setUnreadable] = useState(true);
  const [progress, setProgress] = useState<Progress | null>(null);
  const { busy, feedback, run } = useAction();

  /** The demo scanner: sheets for a slice of the roster (about 2% unreadable when asked). */
  const scan = async (from: number, n: number): Promise<DemoSheet[]> => {
    const roster = (await api.roster(from + n)).slice(from);
    return roster.map((c, i) => demoSheet(c.applicationId, c.shift, !(unreadable && i % 50 === 7)));
  };

  /** Uploads PARALLEL at a time; stops early (a dropped connection) after `stopAfter` sheets. */
  const send = async (id: string, sheets: DemoSheet[], stopAfter = Infinity) => {
    const p: Progress = { total: sheets.length, sent: 0, stored: 0, duplicates: 0 };
    setProgress({ ...p });
    for (let i = 0; i < sheets.length && p.sent < stopAfter; i += PARALLEL) {
      const group = sheets.slice(i, Math.min(i + PARALLEL, i + (stopAfter - p.sent)));
      const outcomes = await Promise.all(group.map((s) => api.upload(id, s.sheetId, s.bytes)));
      for (const o of outcomes) o === 'STORED' ? p.stored++ : p.duplicates++;
      p.sent += group.length;
      setProgress({ ...p });
    }
    return p;
  };

  const startBatch = () => run(async () => {
    const from = Number(offset);
    const sheets = await scan(from, Number(count));
    if (!sheets.length) throw new Error('No candidates with seats yet: allocate seats first');
    const id = batchId(from, sheets.length);
    await api.createBatch(id, sheets.length);
    const p = await send(id, sheets, dropAfter ? Math.ceil(sheets.length * 0.4) : Infinity);
    await batches.reload();
    return p.sent < sheets.length
      ? `Connection dropped after ${p.sent} of ${sheets.length} sheets. Press Resume on the batch.`
      : `Uploaded ${p.stored} sheets.`;
  });

  /** Resume: ask the server what it already has, send only the rest. */
  const resume = (id: string) => run(async () => {
    const { offset: from, count: n } = sliceOf(id);
    const [status, sheets] = await Promise.all([api.batch(id), scan(from, n)]);
    const have = new Set(status.received);
    const missing = sheets.filter((s) => !have.has(s.sheetId));
    const p = await send(id, missing);
    await batches.reload();
    return `Resumed: ${have.size} were already there, ${p.stored} sent now.`;
  });

  /** The same batch again (as a second hub might): nothing new is stored. */
  const duplicate = (id: string) => run(async () => {
    const { offset: from, count: n } = sliceOf(id);
    const p = await send(id, await scan(from, n));
    return `Uploaded the batch again: ${p.duplicates} recognised as duplicates, ${p.stored} new.`;
  });

  const list = batches.data ?? [];
  return (
    <div className="stack-lg">
      <div className="page-head">
        <h2>Scanning hub HUB1</h2>
        <Button variant="secondary" onClick={onLogout}>Log out</Button>
      </div>
      <div className="grid-2">
        <Card title="Scan and upload a batch">
          <p className="muted small">Demo scanner: sheets are made for candidates who have seats (the real hub scans paper).</p>
          <div className="form-grid">
            <Field label="Start at candidate #"><Input inputMode="numeric" value={offset} onChange={(e) => setOffset(e.target.value)} /></Field>
            <Field label="Sheets in batch"><Input inputMode="numeric" value={count} onChange={(e) => setCount(e.target.value)} /></Field>
          </div>
          <div className="stack">
            <Checkbox label="Simulate the connection dropping part-way" checked={dropAfter} onChange={setDropAfter} />
            <Checkbox label="Include some sheets the machine cannot read" checked={unreadable} onChange={setUnreadable} />
          </div>
          <div className="row"><Button busy={busy} onClick={startBatch}>Scan and upload</Button></div>
          {progress && (
            <>
              <div className="progress" aria-label="Upload progress"><span style={{ width: `${(100 * progress.sent) / Math.max(progress.total, 1)}%` }} /></div>
              <div className="tiles">
                <StatTile label="Sent" value={`${progress.sent} / ${progress.total}`} />
                <StatTile label="Stored" value={progress.stored} tone="ok" />
                <StatTile label="Duplicates ignored" value={progress.duplicates} />
              </div>
            </>
          )}
          <Alert feedback={feedback} />
        </Card>
        <Card title="Batches" actions={<Button variant="ghost" onClick={() => void batches.reload()}>Refresh</Button>}>
          {list.length === 0 ? <Empty>No batches yet.</Empty> : (
            <table className="table">
              <thead><tr><th>Batch</th><th>Received</th><th /></tr></thead>
              <tbody>
                {list.map((b) => (
                  <tr key={b.batchId}>
                    <td><code>{b.batchId}</code></td>
                    <td>{b.received} / {b.expected}</td>
                    <td>
                      {b.received < b.expected
                        ? <Button disabled={busy} onClick={() => resume(b.batchId)}>Resume</Button>
                        : <Button variant="secondary" disabled={busy || !b.batchId.startsWith('HUB1-')} onClick={() => duplicate(b.batchId)}>Upload again</Button>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Card>
      </div>
    </div>
  );
}

export function HubConsole() {
  const { session, login, logout } = useSession('hub');
  return session ? <HubDesk token={session.token} onLogout={logout} /> : <StaffLogin title="Scanning hub login" role="hub" username="hub1" onLogin={login} />;
}
