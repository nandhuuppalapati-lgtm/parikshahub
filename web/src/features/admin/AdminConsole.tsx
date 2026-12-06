import { useMemo, useState } from 'react';
import { adminApi } from '../../api/admin';
import { Button } from '../../components/ui';
import { useSession } from '../../hooks/useSession';
import { StaffLogin } from '../staff/StaffLogin';
import { AllocationPanel } from './AllocationPanel';
import { KeysPanel } from './KeysPanel';
import { NotificationsPanel } from './NotificationsPanel';
import { ObjectionDecisions } from './ObjectionDecisions';
import { Overview } from './Overview';
import { PublishPanel } from './PublishPanel';
import { ReviewQueue } from './ReviewQueue';
import { ScoringPanel } from './ScoringPanel';

/** The Board's control room, in the order an exam cycle runs. */
export function AdminConsole() {
  const { session, login, logout } = useSession('admin');
  const api = useMemo(() => (session ? adminApi(session.token) : null), [session]);
  const [version, setVersion] = useState(0); // bump to refresh the overview after an action
  if (!session || !api) return <StaffLogin title="Board login" role="admin" username="admin" onLogin={login} />;
  const changed = () => setVersion((v) => v + 1);
  return (
    <div className="stack-lg">
      <div className="page-head">
        <h2>Exam cycle</h2>
        <Button variant="secondary" onClick={logout}>Log out</Button>
      </div>
      <Overview api={api} version={version} />
      <h3>Before the exam</h3>
      <div className="grid-2">
        <AllocationPanel api={api} onChange={changed} />
        <NotificationsPanel api={api} />
      </div>
      <h3>After the exam</h3>
      <div className="grid-2">
        <KeysPanel api={api} onChange={changed} />
        <ReviewQueue api={api} onChange={changed} />
        <ObjectionDecisions api={api} onChange={changed} />
        <ScoringPanel api={api} onChange={changed} />
      </div>
      <h3>Results</h3>
      <PublishPanel api={api} onChange={changed} />
    </div>
  );
}
