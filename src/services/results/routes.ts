import { Router } from 'express';
import { allowRoles, requireInternal } from '../../shared/http/internalAuth';
import type { ResultsController } from './controller';

export function resultsRoutes(c: ResultsController, testControls: boolean): Router {
  const r = Router();
  r.use(requireInternal);

  r.get('/results/lookup', c.lookup); // PUBLIC at the gateway (application id + date of birth)
  r.get('/results/me', allowRoles('candidate'), c.mine);
  r.post('/results/publications', allowRoles('admin'), c.publish);
  r.get('/results/status', allowRoles('admin', 'service'), c.status);

  if (testControls) r.get('/__test/sample', allowRoles('service'), c.sample); // load test picks real ids
  return r;
}
