import { Router } from 'express';
import { allowRoles, requireInternal } from '../../shared/http/internalAuth';
import type { PaymentController } from './controller';

export function paymentRoutes(c: PaymentController): Router {
  const r = Router();

  // PUBLIC (exposed by the gateway, no user login): trust comes from the provider's signature.
  r.post('/webhooks/:provider', c.webhook);

  // INTERNAL (other services only, internal token required).
  r.post('/internal/orders', requireInternal, allowRoles('service'), c.createOrder);
  r.get('/internal/orders/:id', requireInternal, allowRoles('service'), c.getOrder);

  return r;
}
