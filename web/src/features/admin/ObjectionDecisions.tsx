import type { AdminApi } from '../../api/admin';
import { Alert, Button, Card, Empty, StatusPill } from '../../components/ui';
import { useAction } from '../../hooks/useAction';
import { useResource } from '../../hooks/useResource';

/** The subject experts' decision per question. Final; upheld objections are refunded exactly once. */
export function ObjectionDecisions({ api, onChange }: { api: AdminApi; onChange: () => void }) {
  const questions = useResource(() => api.objectionQuestions());
  const { busy, feedback, run } = useAction();

  const decide = (shift: number, question: number, outcome: 'UPHELD' | 'REJECTED') => run(async () => {
    const verb = outcome === 'UPHELD' ? 'Uphold (refund every paid objection)' : 'Reject';
    if (!confirm(`${verb}: shift ${shift}, question ${question}? Decisions are final.`)) return;
    const r = await api.decide(shift, question, outcome, outcome === 'UPHELD' ? 'Key corrected' : 'Key stands');
    await questions.reload();
    onChange();
    return `${r.affected} objection(s) ${outcome.toLowerCase()}${outcome === 'UPHELD' ? '; refunds are being processed' : ''}.`;
  });

  const rows = questions.data ?? [];
  return (
    <Card title="Objections by question" actions={<Button variant="ghost" onClick={() => void questions.reload()}>Refresh</Button>}>
      {rows.length === 0 ? <Empty>No objections filed yet.</Empty> : (
        <table className="table">
          <thead><tr><th>Shift</th><th>Q</th><th>Paid</th><th>Decision</th></tr></thead>
          <tbody>
            {rows.slice(0, 12).map((q) => (
              <tr key={`${q.shift}-${q.question}`}>
                <td>{q.shift}</td>
                <td>{q.question}</td>
                <td>{q.paid}{q.awaiting ? <span className="muted small"> (+{q.awaiting} unpaid)</span> : null}</td>
                <td>
                  {q.outcome ? <StatusPill status={q.outcome} /> : (
                    <span className="row tight">
                      <Button disabled={busy} onClick={() => decide(q.shift, q.question, 'UPHELD')}>Uphold</Button>
                      <Button variant="secondary" disabled={busy} onClick={() => decide(q.shift, q.question, 'REJECTED')}>Reject</Button>
                    </span>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <Alert feedback={feedback} />
    </Card>
  );
}
