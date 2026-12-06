import { useCallback, useEffect, useMemo } from 'react';
import { candidateApi } from '../../api/candidate';
import type { AdmitCardStatus, Application, Result, Session } from '../../api/types';
import { Button, Card, Stepper, StatusPill } from '../../components/ui';
import { useResource } from '../../hooks/useResource';
import { useSession } from '../../hooks/useSession';
import { AdmitCardPanel } from './AdmitCardPanel';
import { ApplicationForm } from './ApplicationForm';
import { AuthPanel } from './AuthPanel';
import { ObjectionsPanel } from './ObjectionsPanel';
import { PaymentPanel } from './PaymentPanel';
import { ResultPanel } from './ResultPanel';

const STEPS = ['Account', 'Application', 'Fee', 'Seat', 'Admit card', 'Result'];

/** Which step of the journey the candidate is on, from what the services report. */
function journeyStep(app: Application | null, card: AdmitCardStatus | null, result: Result | null): number {
  if (!app || app.status === 'DRAFT') return 1;
  if (app.status === 'SUBMITTED') return 2;
  if (result) return STEPS.length;
  if (card?.status === 'READY') return 5;
  if (card?.status === 'QUEUED') return 4;
  return 3;
}

function Dashboard({ session, onLogout }: { session: Session; onLogout: () => void }) {
  const api = useMemo(() => candidateApi(session.token), [session.token]);
  const app = useResource(() => api.application());
  const card = useResource(() => api.admitCard());
  const result = useResource(() => api.result());

  const { reload: reloadApp } = app;
  const { reload: reloadCard } = card;
  const { reload: reloadResult } = result;
  const refresh = useCallback(() => {
    void reloadApp();
    void reloadCard();
    void reloadResult();
  }, [reloadApp, reloadCard, reloadResult]);

  // An expired or revoked session (e.g. after a phone change) sends the candidate back to log in.
  useEffect(() => {
    if (app.error && /log ?in/i.test(app.error)) onLogout();
  }, [app.error, onLogout]);

  const a = app.data;
  const step = journeyStep(a, card.data, result.data);

  return (
    <div className="stack-lg">
      <Card
        title={<>My application {a && <StatusPill status={a.status} />}</>}
        actions={<><Button variant="ghost" onClick={refresh}>Refresh</Button><Button variant="secondary" onClick={onLogout}>Log out</Button></>}
      >
        <Stepper steps={STEPS} current={step} />
        {a && <p className="muted small">Application id: <code>{a.id}</code></p>}
      </Card>
      {a?.status === 'DRAFT' && <ApplicationForm api={api} app={a} onChange={refresh} />}
      {a?.status === 'SUBMITTED' && !a.feeWaiver && <PaymentPanel api={api} onPaid={refresh} />}
      {a?.status === 'CONFIRMED' && (
        <div className="grid-2">
          <AdmitCardPanel api={api} card={card.data} onRefresh={() => void card.reload()} />
          <ResultPanel result={result.data} message={result.error} />
        </div>
      )}
      {card.data?.status === 'READY' && card.data.shift && <ObjectionsPanel api={api} shift={card.data.shift} />}
    </div>
  );
}

export function CandidatePortal() {
  const { session, login, logout } = useSession('candidate');
  return session ? <Dashboard session={session} onLogout={logout} /> : <AuthPanel onLogin={login} />;
}
