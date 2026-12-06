import { useState } from 'react';
import { publicApi } from '../../api/publicApi';
import type { Result } from '../../api/types';
import { Alert, Button, Card, Field, Input } from '../../components/ui';
import { useAction } from '../../hooks/useAction';
import { ResultPanel } from '../candidate/ResultPanel';

/** Public result lookup: application id + date of birth (a wrong date looks like "no result"). */
export function ResultLookup() {
  const [applicationId, setApplicationId] = useState('');
  const [dob, setDob] = useState('');
  const [result, setResult] = useState<Result | null>(null);
  const { busy, feedback, run } = useAction();

  const lookup = () => run(async () => {
    setResult(null);
    setResult(await publicApi.lookupResult(applicationId.trim(), dob));
  });

  return (
    <div className="stack-lg narrow">
      <Card title="Check your result">
        <div className="form-grid">
          <Field label="Application id"><Input value={applicationId} onChange={(e) => setApplicationId(e.target.value)} placeholder="From your admit card" /></Field>
          <Field label="Date of birth"><Input type="date" value={dob} onChange={(e) => setDob(e.target.value)} /></Field>
        </div>
        <Button busy={busy} disabled={!applicationId || !dob} onClick={lookup}>Look up</Button>
        <Alert feedback={feedback} />
      </Card>
      {result && <ResultPanel result={result} message={null} />}
    </div>
  );
}
