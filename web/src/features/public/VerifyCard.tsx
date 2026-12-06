import { useEffect, useState } from 'react';
import { publicApi } from '../../api/publicApi';
import type { CardVerification } from '../../api/types';
import { Alert, Button, Card, Field, Input, KeyValues } from '../../components/ui';
import { useAction } from '../../hooks/useAction';

/** For exam-gate staff: scanning an admit card's QR code lands here and checks it immediately. */
export function VerifyCard() {
  const [token, setToken] = useState(() => new URLSearchParams(location.search).get('verify') ?? '');
  const [result, setResult] = useState<CardVerification | null>(null);
  const { busy, feedback, run } = useAction();

  const verify = (value: string) => run(async () => {
    setResult(null);
    const raw = value.trim();
    const fromLink = raw.includes('verify=') ? new URL(raw, location.origin).searchParams.get('verify') ?? '' : raw;
    setResult(await publicApi.verifyCard(fromLink));
  });

  // Arriving from a scanned QR link: check once, straight away (later checks use the button).
  useEffect(() => {
    if (token) void verify(token);
  }, []);

  return (
    <div className="stack-lg narrow">
      <Card title="Verify an admit card">
        <Field label="QR code link or token"><Input value={token} onChange={(e) => setToken(e.target.value)} /></Field>
        <Button busy={busy} disabled={!token} onClick={() => verify(token)}>Verify</Button>
        <Alert feedback={feedback} />
      </Card>
      {result && (
        <Card className={result.valid ? 'verdict ok' : 'verdict bad'}>
          <p className="verdict-title">{result.valid ? 'Valid admit card' : result.status === 'REVOKED' ? 'Not valid: this card was replaced by a newer version' : `Not valid (${result.status.toLowerCase()})`}</p>
          {result.valid && (
            <KeyValues rows={[['Name', result.name], ['Centre', result.centre], ['Shift', result.shift], ['Seat', result.seatNo], ['Card version', result.version]]} />
          )}
        </Card>
      )}
    </div>
  );
}
