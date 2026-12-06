import { Router } from 'express';
import { allowRoles, requireInternal } from '../../shared/http/internalAuth';
import type { AdmitCardController } from './controller';

export function admitCardRoutes(c: AdmitCardController): Router {
  const r = Router();
  r.use(requireInternal);

  // PUBLIC at the gateway: anyone holding the printed card can verify its QR code.
  r.get('/verify/:token', c.verify);

  r.get('/admit-cards/me', allowRoles('candidate'), c.myCard);
  r.get('/admit-cards/me/pdf', allowRoles('candidate'), c.myPdf);
  r.get('/admit-cards/stats', allowRoles('admin', 'service'), c.stats);
  return r;
}
