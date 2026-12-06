import { useState } from 'react';
import { authApi } from '../../api/auth';
import type { OtpStart, Session } from '../../api/types';
import { Alert, Button, Card, Field, Input } from '../../components/ui';
import { useAction } from '../../hooks/useAction';

type Mode = 'register' | 'login';

/** Register with phone + email OTPs, or log in with a phone OTP. */
export function AuthPanel({ onLogin }: { onLogin: (s: Session) => void }) {
  const [mode, setMode] = useState<Mode>('register');
  const [phone, setPhone] = useState('');
  const [email, setEmail] = useState('');
  const [phoneOtp, setPhoneOtp] = useState('');
  const [emailOtp, setEmailOtp] = useState('');
  const [codesSent, setCodesSent] = useState(false);
  const [demoCodes, setDemoCodes] = useState<OtpStart['demoCodes'] | null>(null);
  const { busy, feedback, setFeedback, run } = useAction();

  const switchTo = (m: Mode) => {
    setMode(m);
    setCodesSent(false);
    setDemoCodes(null);
    setPhoneOtp('');
    setEmailOtp('');
    setFeedback(null);
  };

  /** Demo environments return the simulated SMS/email codes: show them and fill them in. */
  const applyDemoCodes = (r: OtpStart) => {
    if (!r.demoCodes) return 'Codes sent. Enter them below.';
    setDemoCodes(r.demoCodes);
    if (r.demoCodes.phone) setPhoneOtp(r.demoCodes.phone);
    if (r.demoCodes.email) setEmailOtp(r.demoCodes.email);
    if (mode === 'login' && !r.demoCodes.phone) return 'No code was sent: this number is not registered yet. Use Register first.';
    return 'Demo: SMS and email are simulated, so the codes are shown below and filled in.';
  };

  const sendCodes = () => run(async () => {
    const r = mode === 'register' ? await authApi.registerStart(phone, email) : await authApi.loginStart(phone);
    setCodesSent(true);
    return applyDemoCodes(r);
  });

  const verify = () => run(async () => {
    const r = mode === 'register'
      ? await authApi.registerVerify(phone, email, phoneOtp, emailOtp)
      : await authApi.loginVerify(phone, phoneOtp);
    onLogin({ token: r.token, role: r.user.role });
  });

  return (
    <div className="auth">
      <div className="auth-intro">
        <h1>Recruitment exam 2026</h1>
        <p>Apply, pay the fee, download your admit card and see your result, all in one place.</p>
        <ul className="bullets">
          <li>Your phone and email are verified with one-time codes.</li>
          <li>Seats are allocated by district preference, then application time.</li>
          <li>Admit cards carry a QR code anyone can verify.</li>
        </ul>
      </div>
      <Card title={mode === 'register' ? 'Create your account' : 'Log in'}>
        <div className="segmented">
          <button className={mode === 'register' ? 'on' : ''} onClick={() => switchTo('register')}>Register</button>
          <button className={mode === 'login' ? 'on' : ''} onClick={() => switchTo('login')}>Log in</button>
        </div>
        <div className="form-grid">
          <Field label="Mobile number"><Input inputMode="numeric" value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="9876543210" /></Field>
          {mode === 'register' && <Field label="Email"><Input type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="you@example.com" /></Field>}
        </div>
        {!codesSent && <Button busy={busy} onClick={sendCodes}>{mode === 'register' ? 'Send codes' : 'Send code'}</Button>}
        {codesSent && (
          <>
            {demoCodes && (demoCodes.phone || demoCodes.email) && (
              <div className="demo-codes" role="status">
                <span>Demo inbox</span>
                {demoCodes.phone && <span>SMS code: <strong>{demoCodes.phone}</strong></span>}
                {demoCodes.email && <span>Email code: <strong>{demoCodes.email}</strong></span>}
              </div>
            )}
            <div className="form-grid">
              <Field label="Code sent by SMS"><Input inputMode="numeric" maxLength={6} value={phoneOtp} onChange={(e) => setPhoneOtp(e.target.value)} /></Field>
              {mode === 'register' && <Field label="Code sent by email"><Input inputMode="numeric" maxLength={6} value={emailOtp} onChange={(e) => setEmailOtp(e.target.value)} /></Field>}
            </div>
            <div className="row">
              <Button busy={busy} onClick={verify}>Verify and continue</Button>
              <Button variant="ghost" disabled={busy} onClick={sendCodes}>Resend</Button>
            </div>
          </>
        )}
        <Alert feedback={feedback} />
      </Card>
    </div>
  );
}
