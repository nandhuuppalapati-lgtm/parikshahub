import type { Request, Response } from 'express';
import { notFound } from '../../shared/http/errors';
import type { PaymentService } from './service';
import { createOrderSchema, orderIdSchema } from './validators';

/** HTTP only: validate input, call the service, shape the response. No business rules. */
export class PaymentController {
  constructor(private readonly service: PaymentService) {}

  createOrder = async (req: Request, res: Response) => {
    const input = createOrderSchema.parse(req.body);
    res.status(201).json(await this.service.createOrder(input));
  };

  getOrder = async (req: Request, res: Response) => {
    const { id } = orderIdSchema.parse(req.params);
    res.json(await this.service.getOrder(id));
  };

  webhook = async (req: Request, res: Response) => {
    if (req.params.provider !== this.service.providerName) throw notFound('Unknown provider');
    await this.service.handleWebhook(req.body as Buffer, req.headers);
    res.json({ received: true });
  };
}
