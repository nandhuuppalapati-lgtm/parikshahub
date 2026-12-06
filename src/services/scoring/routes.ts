import express, { Router } from 'express';
import { allowRoles, requireInternal } from '../../shared/http/internalAuth';
import type { AttendanceController, ObjectionController, ScanningController, ScoringController } from './controllers';

export interface ScoringControllers {
  scan: ScanningController;
  score: ScoringController;
  objections: ObjectionController;
  attendance: AttendanceController;
}

export function scoringRoutes({ scan, score, objections, attendance }: ScoringControllers, testControls: boolean): Router {
  const r = Router();
  r.use(requireInternal);

  const hub = allowRoles('hub', 'admin');
  r.get('/scanning/batches', hub, scan.listBatches);
  r.post('/scanning/batches', hub, scan.createBatch);
  r.get('/scanning/batches/:batchId', hub, scan.batchStatus); // what arrived already: resume from here
  r.put('/scanning/batches/:batchId/sheets/:sheetId', hub, express.raw({ type: '*/*', limit: '256kb' }), scan.upload);

  const centre = allowRoles('centre', 'admin');
  r.post('/attendance/batch', centre, attendance.record);
  r.get('/attendance', centre, attendance.list);

  const admin = allowRoles('admin');
  r.post('/keys', admin, score.publishKey);
  r.get('/keys/:shift', admin, score.currentKey);
  r.get('/scores/review', admin, score.reviewQueue);
  r.get('/scores/review/:sheetId', admin, score.reviewSheet);
  r.post('/scores/review/:sheetId', admin, score.resolveReview);
  r.post('/scores/normalise', admin, score.normalise);
  r.get('/scores/status', allowRoles('admin', 'service'), score.status);
  r.get('/scores/me', allowRoles('candidate'), score.myScores); // only after the publication minute
  r.get('/scores/candidates/:applicationId', allowRoles('admin', 'service'), score.explanation);
  r.post('/scores/merit/:version/rebuild', admin, score.rebuildMerit);

  r.post('/objections', allowRoles('candidate'), objections.file);
  r.get('/objections/me', allowRoles('candidate'), objections.mine);
  r.get('/objections/questions', admin, objections.questions);
  r.post('/objections/decisions', admin, objections.decide);
  r.get('/objections/stats', admin, objections.stats);

  // INTERNAL: the results service copies a normalisation version, page by page, into its read model.
  r.get('/internal/merit/:version', allowRoles('service'), score.meritPage);

  if (testControls) {
    // Test/demo only: who sat which shift, so simulated hubs (CLI or the hub console) can make sheets.
    r.get('/__test/roster', allowRoles('service'), score.roster);
    r.get('/scanning/demo-roster', hub, score.roster);
  }
  return r;
}
