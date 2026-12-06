import { z } from 'zod';

export const createOrderSchema = z.object({
  purpose: z.enum(['APPLICATION_FEE', 'OBJECTION_FEE']),
  referenceId: z.string().min(1).max(100),
  payerId: z.string().min(1).max(100),
  amountPaise: z.number().int().positive().max(10_000_000),
});

export const orderIdSchema = z.object({ id: z.uuid() });
