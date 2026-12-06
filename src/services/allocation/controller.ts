import type { Request, Response } from 'express';
import type { AllocationService } from './domain/AllocationService';
import { applicationIdSchema, centreIdSchema, runIdSchema, runRequestSchema, seedSchema } from './validators';

/** HTTP only: validate, call the service, shape the response. */
export class AllocationController {
  constructor(private readonly service: AllocationService) {}

  demand = async (_req: Request, res: Response) => {
    res.json(await this.service.demand());
  };

  requestRun = async (req: Request, res: Response) => {
    const { mode, allowShortfall } = runRequestSchema.parse(req.body ?? {});
    res.status(202).json(await this.service.requestRun(mode, allowShortfall));
  };

  getRun = async (req: Request, res: Response) => {
    res.json(await this.service.getRun(runIdSchema.parse(req.params).id));
  };

  seatOf = async (req: Request, res: Response) => {
    res.json(await this.service.seatOf(applicationIdSchema.parse(req.params).applicationId));
  };

  cancelCentre = async (req: Request, res: Response) => {
    res.json(await this.service.cancelCentre(centreIdSchema.parse(req.params).centreId));
  };

  seedCentres = async (req: Request, res: Response) => {
    res.json({ created: await this.service.seedDemoCentres(seedSchema.parse(req.body ?? {}).scale) });
  };
}
