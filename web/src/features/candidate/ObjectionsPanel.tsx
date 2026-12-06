import { useState } from 'react';
import type { CandidateApi } from '../../api/candidate';
import { Alert, Button, Card, Field, Input, Select, StatusPill } from '../../components/ui';
import { useAction } from '../../hooks/useAction';
import { useResource } from '../../hooks/useResource';

/** Object to a question of the provisional key (Rs 100 per question, refunded if upheld). */
export function ObjectionsPanel({ api, shift }: { api: CandidateApi; shift: number }) {
  const objections = useResource(() => api.objections());
  const [question, setQuestion] = useState('');
  const [answer, setAnswer] = useState('A');
  const [reason, setReason] = useState('');
  const { busy, feedback, run } = useAction();

  const file = () => run(async () => {
    const r = await api.fileObjection(shift, Number(question), answer, reason);
    if (r.order?.checkoutUrl) window.open(r.order.checkoutUrl, '_blank', 'noopener');
    await objections.reload();
    return r.order ? 'Objection filed. Pay Rs 100 in the checkout window.' : 'Already filed for this question.';
  });

  return (
    <Card title="Objections to the provisional key" actions={<span className="muted">Rs 100 per question, refunded if upheld</span>}>
      <div className="form-grid three">
        <Field label="Question (1-150)"><Input inputMode="numeric" value={question} onChange={(e) => setQuestion(e.target.value)} /></Field>
        <Field label="Correct answer in your view">
          <Select value={answer} onChange={(e) => setAnswer(e.target.value)}>{['A', 'B', 'C', 'D'].map((o) => <option key={o}>{o}</option>)}</Select>
        </Field>
        <Field label="Reason"><Input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Why the key is wrong" /></Field>
      </div>
      <Button busy={busy} disabled={!question || reason.trim().length < 5} onClick={file}>File objection and pay</Button>
      <Alert feedback={feedback} />
      {objections.data && objections.data.length > 0 && (
        <table className="table">
          <thead><tr><th>Question</th><th>Your answer</th><th>Status</th></tr></thead>
          <tbody>
            {objections.data.map((o) => (
              <tr key={o.id}><td>{o.question}</td><td>{o.claimedAnswer ?? '-'}</td><td><StatusPill status={o.status} /></td></tr>
            ))}
          </tbody>
        </table>
      )}
    </Card>
  );
}
