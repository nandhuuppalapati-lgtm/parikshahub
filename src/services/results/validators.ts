import { z } from 'zod';

export const lookupSchema = z.object({ applicationId: z.string().min(1).max(64), dob: z.iso.date() });
export const publishSchema = z.object({
  revision: z.number().int().min(1),
  publishAt: z.iso.datetime({ offset: true }),
  reason: z.string().min(3).max(500).optional(),
}).strict();
export const sampleSchema = z.object({ revision: z.coerce.number().int().min(1), n: z.coerce.number().int().min(1).max(10_000).default(1000) });
