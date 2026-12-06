import type { Request, Response } from 'express';
import { callerOf } from '../../shared/http/internalAuth';
import type { AttendanceService } from './domain/AttendanceService';
import type { ObjectionService } from './domain/ObjectionService';
import type { ScanningService } from './domain/ScanningService';
import type { ScoringService } from './domain/ScoringService';
import {
  applicationIdSchema, attendanceSchema, batchCreateSchema, batchParamsSchema, decisionSchema, keySchema, limitSchema, meritQuerySchema,
  objectionSchema, reviewSchema, sheetIdSchema, sheetParamsSchema, shiftSchema,
} from './validators';

/** Scanning hubs: batches and sheet uploads. */
export class ScanningController {
  constructor(private readonly scanning: ScanningService) {}

  createBatch = async (req: Request, res: Response) => {
    const { batchId, expected } = batchCreateSchema.parse(req.body);
    res.status(201).json(await this.scanning.createBatch(batchId, callerOf(res).userId, expected));
  };

  batchStatus = async (req: Request, res: Response) => {
    res.json(await this.scanning.batchStatus(batchParamsSchema.parse(req.params).batchId));
  };

  upload = async (req: Request, res: Response) => {
    const { batchId, sheetId } = sheetParamsSchema.parse(req.params);
    const image = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
    const outcome = await this.scanning.upload(batchId, sheetId, image);
    res.status(outcome === 'STORED' ? 201 : 200).json({ sheetId, outcome });
  };

  listBatches = async (req: Request, res: Response) => {
    res.json(await this.scanning.listBatches(limitSchema.parse(req.query).limit));
  };
}

/** Exam centres: attendance marks, synced late and in any order when a centre was offline. */
export class AttendanceController {
  constructor(private readonly attendance: AttendanceService) {}

  record = async (req: Request, res: Response) => {
    const { centreCode, marks } = attendanceSchema.parse(req.body);
    res.json(await this.attendance.record(centreCode, marks));
  };

  list = async (req: Request, res: Response) => {
    res.json(await this.attendance.list(shiftSchema.parse(req.query).shift));
  };
}

/** Objections: candidates file and pay; subject experts (admin role) decide per question. */
export class ObjectionController {
  constructor(private readonly objections: ObjectionService) {}

  file = async (req: Request, res: Response) => {
    res.status(201).json(await this.objections.file(callerOf(res).userId, objectionSchema.parse(req.body)));
  };

  mine = async (_req: Request, res: Response) => {
    res.json(await this.objections.mine(callerOf(res).userId));
  };

  decide = async (req: Request, res: Response) => {
    const { shift, question, outcome, note } = decisionSchema.parse(req.body);
    res.json(await this.objections.decide(shift, question, outcome, note));
  };

  stats = async (_req: Request, res: Response) => {
    res.json(await this.objections.stats());
  };

  questions = async (_req: Request, res: Response) => {
    res.json(await this.objections.questions());
  };
}

/** Answer keys, review queue, normalisation and results. */
export class ScoringController {
  constructor(private readonly scoring: ScoringService) {}

  publishKey = async (req: Request, res: Response) => {
    const { shift, answers, dropped, note } = keySchema.parse(req.body);
    const key = await this.scoring.publishKey(shift, answers, dropped, note);
    res.status(201).json({ keyId: key.id, shift: key.shift, version: key.version });
  };

  reviewQueue = async (req: Request, res: Response) => {
    res.json(await this.scoring.reviewQueue(limitSchema.parse(req.query).limit));
  };

  resolveReview = async (req: Request, res: Response) => {
    // Without an action, the body is a set of marks to score (as before voiding existed).
    await this.scoring.resolveReview(sheetIdSchema.parse(req.params).sheetId, reviewSchema.parse({ action: 'score', ...req.body }));
    res.json({ resolved: true });
  };

  reviewSheet = async (req: Request, res: Response) => {
    res.json(await this.scoring.reviewSheet(sheetIdSchema.parse(req.params).sheetId));
  };

  currentKey = async (req: Request, res: Response) => {
    res.json(await this.scoring.currentKey(shiftSchema.parse(req.params).shift));
  };

  normalise = async (_req: Request, res: Response) => {
    res.json(await this.scoring.normaliseAll());
  };

  status = async (_req: Request, res: Response) => {
    res.json(await this.scoring.status());
  };

  explanation = async (req: Request, res: Response) => {
    res.json(await this.scoring.explanation(applicationIdSchema.parse(req.params).applicationId));
  };

  myScores = async (_req: Request, res: Response) => {
    res.json(await this.scoring.myScores(callerOf(res).userId));
  };

  rebuildMerit = async (req: Request, res: Response) => {
    res.json(await this.scoring.rebuildMerit(meritQuerySchema.parse(req.params).version));
  };

  meritPage = async (req: Request, res: Response) => {
    const { version, afterRank, limit } = meritQuerySchema.parse({ ...req.params, ...req.query });
    res.json(await this.scoring.meritPage(version, afterRank, limit));
  };

  roster = async (req: Request, res: Response) => {
    res.json(await this.scoring.roster(limitSchema.parse(req.query).limit));
  };
}
