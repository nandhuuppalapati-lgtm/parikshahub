import type { Request, Response } from 'express';
import { callerOf } from '../../shared/http/internalAuth';
import type { AdmitCardService } from './domain/AdmitCardService';
import { verifyTokenSchema } from './validators';

/** HTTP only. The candidate's own card is found from the gateway's caller id, never from the URL. */
export class AdmitCardController {
  constructor(private readonly service: AdmitCardService) {}

  myCard = async (_req: Request, res: Response) => {
    res.json(await this.service.myCard(callerOf(res).userId));
  };

  myPdf = async (_req: Request, res: Response) => {
    const pdf = await this.service.myPdf(callerOf(res).userId);
    res.setHeader('content-type', 'application/pdf');
    res.setHeader('content-disposition', 'attachment; filename="admit-card.pdf"');
    res.send(pdf);
  };

  verify = async (req: Request, res: Response) => {
    res.json(await this.service.verify(verifyTokenSchema.parse(req.params).token));
  };

  stats = async (_req: Request, res: Response) => {
    res.json(await this.service.stats());
  };
}
