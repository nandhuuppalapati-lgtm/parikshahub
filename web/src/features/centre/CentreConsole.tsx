import { useMemo, useState } from 'react';
import { publicApi } from '../../api/publicApi';
import { centreApi, type AttendanceMark } from '../../api/staff';
import type { CardVerification } from '../../api/types';
import { Alert, Button, Card, Checkbox, Empty, Field, Input, KeyValues, Select, StatusPill } from '../../components/ui';
import { useAction } from '../../hooks/useAction';
import { useResource } from '../../hooks/useResource';
import { useSession } from '../../hooks/useSession';
import { StaffLogin } from '../staff/StaffLogin';

const QUEUE_KEY = 'parikshahub.centre.pending';

/** Marks waiting to be synced while offline: kept in the browser so a reload doesn't lose them. */
function loadPending(): AttendanceMark[] {
  try {
    return JSON.parse(localStorage.getItem(QUEUE_KEY) ?? '[]') as AttendanceMark[];
  } catch {
    return [];
  }
}
function savePending(marks: AttendanceMark[]): void {
  try {
    localStorage.setItem(QUEUE_KEY, JSON.stringify(marks));
  } catch {
    /* storage blocked: pending marks live only in memory */
  }
}

function CentreDesk({ token, onLogout }: { token: string; onLogout: () => void }) {
  const api = useMemo(() => centreApi(token), [token]);
  const [centreCode, setCentreCode] = useState('D01C01');
  const [shift, setShift] = useState(1);
  const [scanInput, setScanInput] = useState('');
  const [card, setCard] = useState<CardVerification | null>(null);
  const [offline, setOffline] = useState(false);
  const [pending, setPending] = useState<AttendanceMark[]>(loadPending);
  const marked = useResource(() => api.list(shift), [shift]);
  const { busy, feedback, run } = useAction();

  const queue = (marks: AttendanceMark[]) => {
    setPending(marks);
    savePending(marks);
  };

  const scan = () => run(async () => {
    setCard(null);
    const raw = scanInput.trim();
    const token = raw.includes('verify=') ? new URL(raw, location.origin).searchParams.get('verify') ?? '' : raw;
    setCard(await publicApi.verifyCard(token));
  });

  /** Online: sent at once. Offline: queued with the time it was MADE; the server orders by that time. */
  const mark = (status: 'PRESENT' | 'ABSENT', applicationId: string, candidateShift: number) => run(async () => {
    const m: AttendanceMark = { applicationId, shift: candidateShift, status, recordedAt: new Date().toISOString() };
    if (offline) {
      queue([...pending, m]);
      return `Saved offline (${pending.length + 1} waiting to sync).`;
    }
    const r = await api.sync(centreCode, [m]);
    await marked.reload();
    return `Marked ${status.toLowerCase()}${r.sheetsFlagged ? '; an uploaded sheet was flagged for review' : ''}.`;
  });

  const sync = () => run(async () => {
    const r = await api.sync(centreCode, pending);
    queue([]);
    await marked.reload();
    return `Synced ${r.received} marks: ${r.changed} applied (older ones ignored), ${r.sheetsFlagged} sheet(s) flagged, ${r.sheetsReleased} released.`;
  });

  const [manualId, setManualId] = useState('');
  return (
    <div className="stack-lg">
      <div className="page-head">
        <h2>Exam centre {centreCode}</h2>
        <Button variant="secondary" onClick={onLogout}>Log out</Button>
      </div>
      <div className="grid-2">
        <Card title="At the gate">
          <div className="form-grid">
            <Field label="Centre code"><Input value={centreCode} onChange={(e) => setCentreCode(e.target.value.toUpperCase())} /></Field>
            <Field label="Shift"><Select value={shift} onChange={(e) => setShift(Number(e.target.value))}>{[1, 2, 3].map((s) => <option key={s} value={s}>Shift {s}</option>)}</Select></Field>
          </div>
          <Field label="Scan admit card QR (or paste its link / token)"><Input value={scanInput} onChange={(e) => setScanInput(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && scan()} /></Field>
          <div className="row"><Button busy={busy} disabled={!scanInput} onClick={scan}>Check card</Button></div>
          {card && (
            <div className={card.valid ? 'verdict ok card' : 'verdict bad card'}>
              <p className="verdict-title">{card.valid ? 'Valid admit card' : `Not valid (${card.status.toLowerCase()})`}</p>
              {card.valid && card.applicationId && card.shift && (
                <>
                  <KeyValues rows={[['Name', card.name], ['Centre', card.centre], ['Shift', card.shift], ['Seat', card.seatNo]]} />
                  {card.shift !== shift && <p className="warn">This candidate's shift is {card.shift}, not {shift}.</p>}
                  <div className="row">
                    <Button busy={busy} onClick={() => mark('PRESENT', card.applicationId!, card.shift!)}>Mark present</Button>
                  </div>
                </>
              )}
            </div>
          )}
          <h3>Did not come</h3>
          <div className="row">
            <Field label="Application id"><Input value={manualId} onChange={(e) => setManualId(e.target.value)} /></Field>
            <Button variant="danger" busy={busy} disabled={!manualId} onClick={() => mark('ABSENT', manualId.trim(), shift)}>Mark absent</Button>
          </div>
          <Alert feedback={feedback} />
        </Card>
        <Card title="Sync" actions={<StatusPill status={offline ? 'QUEUED' : 'READY'} />}>
          <Checkbox label="Centre is offline (save marks on this device)" checked={offline} onChange={setOffline} />
          <p className="muted small">Marks made offline keep the time they were made. When the centre syncs, possibly hours later and in any order, the latest mark per candidate wins.</p>
          <div className="row">
            <Button busy={busy} disabled={!pending.length || offline} onClick={sync}>Sync {pending.length} waiting</Button>
          </div>
          <h3>Marked in shift {shift}</h3>
          {(marked.data ?? []).length === 0 ? <Empty>Nothing synced yet.</Empty> : (
            <table className="table">
              <thead><tr><th>Application</th><th>Status</th><th>Marked at</th></tr></thead>
              <tbody>{marked.data!.slice(0, 12).map((m) => (
                <tr key={m.applicationId}><td><code>{m.applicationId.slice(0, 13)}…</code></td><td><StatusPill status={m.status} /></td><td>{new Date(m.recordedAt).toLocaleTimeString('en-IN')}</td></tr>
              ))}</tbody>
            </table>
          )}
        </Card>
      </div>
    </div>
  );
}

export function CentreConsole() {
  const { session, login, logout } = useSession('centre');
  return session ? <CentreDesk token={session.token} onLogout={logout} /> : <StaffLogin title="Exam centre login" role="centre" username="centre1" onLogin={login} />;
}
