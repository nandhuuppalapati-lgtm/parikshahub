import { z } from 'zod';

export const verifyTokenSchema = z.object({ token: z.string().regex(/^[A-Za-z0-9_-]{16,64}$/) });
