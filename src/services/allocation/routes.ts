import { Router } from 'express';
import { allowRoles, requireInternal } from '../../shared/http/internalAuth';
import type { AllocationController } from './controller';

export function allocationRoutes(c: AllocationController, testControls: boolean): Router {
  const r = Router();
  r.use(requireInternal);

  const admin = allowRoles('admin');
  r.get('/allocation/demand', admin, c.demand);
  r.post('/allocation/runs', admin, c.requestRun);
  r.get('/allocation/runs/:id', admin, c.getRun);
  r.get('/allocation/seats/:applicationId', allowRoles('admin', 'service'), c.seatOf);
  r.post('/allocation/centres/:centreId/cancel', admin, c.cancelCentre);

  if (testControls) r.post('/__test/seed-centres', allowRoles('service'), c.seedCentres);
  return r;
}
