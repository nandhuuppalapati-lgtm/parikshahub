import type { Request, Response } from 'express';
import { callerOf } from '../../shared/http/internalAuth';
import type { ResultsService } from './domain/ResultsService';
import { lookupSchema, publishSchema, sampleSchema } from './validators';

export class ResultsController {
  constructor(private readonly results: ResultsService) {}

  lookup = async (req: Request, res: Response) => {
    const { applicationId, dob } = lookupSchema.parse(req.query);
    res.json(await this.results.lookup(applicationId, dob));
  };

  mine = async (_req: Request, res: Response) => {
    res.json(await this.results.mine(callerOf(res).userId));
  };

  publish = async (req: Request, res: Response) => {
    const { revision, publishAt, reason } = publishSchema.parse(req.body);
    res.status(201).json(await this.results.publish(revision, new Date(publishAt), reason));
  };

  status = async (_req: Request, res: Response) => {
    res.json(await this.results.status());
  };

  sample = async (req: Request, res: Response) => {
    const { revision, n } = sampleSchema.parse(req.query);
    res.json(await this.results.sample(revision, n));
  };
}
