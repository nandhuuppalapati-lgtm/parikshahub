import express, { Router } from 'express';
import { allowRoles, requireInternal } from '../../shared/http/internalAuth';
import type { ApplicationController } from './controllers/ApplicationController';
import type { AuthController } from './controllers/AuthController';

export function applicationRoutes(auth: AuthController, apps: ApplicationController, testControls: boolean): Router {
  const r = Router();
  // Nothing here is reachable without the internal token: callers are the gateway or other services.
  r.use(requireInternal);

  // Login / registration (public at the gateway, rate limited there)
  r.post('/auth/register/start', auth.registerStart);
  r.post('/auth/register/verify', auth.registerVerify);
  r.post('/auth/login/start', auth.loginStart);
  r.post('/auth/login/verify', auth.loginVerify);
  r.post('/auth/staff/login', auth.staffLogin);

  // Candidate: only their own application
  const candidate = allowRoles('candidate');
  r.get('/applications/me', candidate, apps.getMine);
  r.put('/applications/me', candidate, apps.updateMine);
  r.post('/applications/me/submit', candidate, apps.submit);
  r.post('/applications/me/pay', candidate, apps.pay);
  r.put('/applications/me/photo', candidate, express.raw({ type: ['image/jpeg', 'image/png'], limit: '600kb' }), apps.uploadPhoto);
  r.post('/applications/me/phone/start', candidate, apps.phoneChangeStart);
  r.post('/applications/me/phone/verify', candidate, apps.phoneChangeVerify);

  // Admin
  r.get('/applications', allowRoles('admin'), apps.list);

  // Test-only: service callers (scenario runner) can read OTPs. Not registered in production.
  if (testControls) r.get('/__test/otp', allowRoles('service'), auth.testOtp);

  return r;
}
