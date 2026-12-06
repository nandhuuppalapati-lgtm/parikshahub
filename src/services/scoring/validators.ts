import { z } from 'zod';
import { QUESTIONS } from './domain/sheetImage';

const option = z.enum(['A', 'B', 'C', 'D']);
const id = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/, 'Use letters, digits, - or _');

export const batchCreateSchema = z.object({ batchId: id, expected: z.number().int().min(1).max(100_000) });
export const batchParamsSchema = z.object({ batchId: id });
export const sheetParamsSchema = z.object({ batchId: id, sheetId: id });

export const keySchema = z.object({
  shift: z.number().int().min(1).max(3),
  answers: z.array(z.array(option).min(1).max(4)).length(QUESTIONS),
  dropped: z.array(z.number().int().min(1).max(QUESTIONS)).default([]),
  note: z.string().min(1).max(300),
});

// A reviewer either scores the sheet with the marks read from the paper, or voids it.
export const reviewSchema = z.discriminatedUnion('action', [
  z.object({
    action: z.literal('score'),
    applicationId: z.string().min(1),
    shift: z.number().int().min(1).max(3),
    responses: z.array(option.nullable()).length(QUESTIONS),
  }),
  z.object({ action: z.literal('void') }),
]);

export const attendanceSchema = z.object({
  centreCode: id,
  marks: z.array(z.object({
    applicationId: z.string().min(1).max(64),
    shift: z.number().int().min(1).max(3),
    status: z.enum(['PRESENT', 'ABSENT']),
    recordedAt: z.iso.datetime({ offset: true }).transform((s) => new Date(s)),
  })).min(1).max(5000),
}).strict();

export const shiftSchema = z.object({ shift: z.coerce.number().int().min(1).max(3) });

export const objectionSchema = z.object({
  shift: z.number().int().min(1).max(3),
  question: z.number().int().min(1).max(QUESTIONS),
  claimedAnswer: option.nullable().default(null),
  reason: z.string().trim().min(5).max(1000),
}).strict();

export const decisionSchema = z.object({
  shift: z.number().int().min(1).max(3),
  question: z.number().int().min(1).max(QUESTIONS),
  outcome: z.enum(['UPHELD', 'REJECTED']),
  note: z.string().min(3).max(1000),
}).strict();

export const sheetIdSchema = z.object({ sheetId: id });
export const applicationIdSchema = z.object({ applicationId: z.string().min(1) });
export const meritQuerySchema = z.object({
  version: z.coerce.number().int().min(1),
  afterRank: z.coerce.number().int().min(0).default(0),
  limit: z.coerce.number().int().min(1).max(10_000).default(5000),
});
export const limitSchema = z.object({ limit: z.coerce.number().int().min(1).max(10_000).default(100) });
