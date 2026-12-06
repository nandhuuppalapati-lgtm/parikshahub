import { useState } from 'react';
import { authApi } from '../../api/auth';
import type { Role, Session } from '../../api/types';
import { Alert, Button, Card, Field, Input } from '../../components/ui';
import { useAction } from '../../hooks/useAction';

/** Password login for Board staff (admin), scanning hubs and exam centres; only the expected role gets in. */
export function StaffLogin({ title, role, username: defaultUser, onLogin }: { title: string; role: Role; username: string; onLogin: (s: Session) => void }) {
  const [username, setUsername] = useState(defaultUser);
  const [password, setPassword] = useState('Demo@12345');
  const { busy, feedback, run } = useAction();

  const login = () => run(async () => {
    const r = await authApi.staffLogin(username, password);
    if (r.user.role !== role && r.user.role !== 'admin') throw new Error(`This console is for ${role} staff`);
    onLogin({ token: r.token, role: r.user.role });
  });

  return (
    <div className="narrow">
      <Card title={title}>
        <Field label="Username"><Input value={username} onChange={(e) => setUsername(e.target.value)} /></Field>
        <Field label="Password"><Input type="password" value={password} onChange={(e) => setPassword(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && login()} /></Field>
        <div className="row"><Button busy={busy} onClick={login}>Log in</Button></div>
        <p className="muted small">Demo account: {defaultUser} / Demo@12345</p>
        <Alert feedback={feedback} />
      </Card>
    </div>
  );
}
