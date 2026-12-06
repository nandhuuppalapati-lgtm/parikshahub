import type { Request, Response } from 'express';
import { callerOf } from '../../../shared/http/internalAuth';
import type { ApplicationService } from '../domain/ApplicationService';
import type { AuthService } from '../domain/AuthService';
import { formSchema, listQuerySchema, phoneChangeStartSchema, phoneChangeVerifySchema } from '../validators';

/**
 * Candidate's own application. Every handler uses the caller's id from the gateway, never an id
 * from the URL, so one candidate can never read or change another's form (invariant 10).
 */
export class ApplicationController {
  constructor(private readonly apps: ApplicationService, private readonly auth: AuthService) {}

  getMine = async (_req: Request, res: Response) => {
    res.json(await this.apps.getMine(callerOf(res).userId));
  };

  updateMine = async (req: Request, res: Response) => {
    res.json(await this.apps.updateMine(callerOf(res).userId, formSchema.parse(req.body)));
  };

  submit = async (_req: Request, res: Response) => {
    res.json(await this.apps.submit(callerOf(res).userId));
  };

  pay = async (_req: Request, res: Response) => {
    res.status(201).json(await this.apps.pay(callerOf(res).userId));
  };

  uploadPhoto = async (req: Request, res: Response) => {
    const image = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
    res.json(await this.apps.uploadPhoto(callerOf(res).userId, image, req.header('content-type') ?? ''));
  };

  phoneChangeStart = async (req: Request, res: Response) => {
    await this.auth.changePhoneStart(callerOf(res).userId, phoneChangeStartSchema.parse(req.body).newPhone);
    res.status(202).json({ sent: true });
  };

  phoneChangeVerify = async (req: Request, res: Response) => {
    const { newPhone, otp } = phoneChangeVerifySchema.parse(req.body);
    await this.auth.changePhoneVerify(callerOf(res).userId, newPhone, otp);
    res.json({ changed: true, message: 'Phone changed. Please log in again on all devices.' });
  };

  list = async (req: Request, res: Response) => {
    const { status, cursor, limit } = listQuerySchema.parse(req.query);
    const items = await this.apps.list(status, cursor, limit);
    res.json({ items, nextCursor: items.length === limit ? items[items.length - 1].id : null });
  };
}
