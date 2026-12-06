import type { Request, Response } from 'express';
import { z } from 'zod';
import type { DepartmentService } from './domain/DepartmentService';
import type { NotificationService } from './domain/NotificationService';

const campaignSchema = z.object({ topic: z.string().regex(/^[A-Z0-9_]{3,60}$/), text: z.string().min(5).max(300) }).strict();
const topicSchema = z.object({ topic: z.string().regex(/^[A-Z0-9_]{3,60}$/) });
const revisionSchema = z.object({ revision: z.coerce.number().int().min(1) });

export class NotificationController {
  constructor(private readonly service: NotificationService, private readonly departments: DepartmentService) {}

  createCampaign = async (req: Request, res: Response) => {
    const { topic, text } = campaignSchema.parse(req.body);
    res.status(201).json(await this.service.createCampaign(topic, text));
  };

  stats = async (req: Request, res: Response) => {
    res.json(await this.service.stats(topicSchema.parse(req.params).topic));
  };

  receipt = async (req: Request, res: Response) => {
    await this.service.receipt(req.body as Buffer, req.header('x-sim-signature'));
    res.json({ ok: true });
  };

  departmentStatus = async (req: Request, res: Response) => {
    res.json(await this.departments.status(revisionSchema.parse(req.params).revision));
  };
}
