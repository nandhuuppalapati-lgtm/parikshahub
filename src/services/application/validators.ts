import { z } from 'zod';

const phone = z.string().regex(/^[6-9]\d{9}$/, 'Enter a 10-digit Indian mobile number');
// Lower-cased so A@x.com and a@x.com can't become two accounts.
const email = z.email().max(200).transform((s) => s.toLowerCase());
const otp = z.string().regex(/^\d{6}$/, 'Code is 6 digits');

export const registerStartSchema = z.object({ phone, email });
export const registerVerifySchema = z.object({ phone, email, phoneOtp: otp, emailOtp: otp });
export const loginStartSchema = z.object({ phone });
export const loginVerifySchema = z.object({ phone, otp });
export const staffLoginSchema = z.object({ username: z.string().min(1).max(50), password: z.string().min(1).max(200) });

export const phoneChangeStartSchema = z.object({ newPhone: phone });
export const phoneChangeVerifySchema = z.object({ newPhone: phone, otp });

// strict(): unknown fields (e.g. a client sending status: "CONFIRMED") are rejected, not ignored.
export const formSchema = z.object({
  name: z.string().trim().min(2).max(100).optional(),
  dob: z.iso.date().optional(),
  districts: z.array(z.number().int().min(1).max(30)).length(3)
    .refine((d) => new Set(d).size === 3, 'District preferences must be different')
    .optional(),
  needsAccessibility: z.boolean().optional(),
  needsScribe: z.boolean().optional(),
  feeWaiver: z.boolean().optional(),
}).strict();

export const listQuerySchema = z.object({
  status: z.enum(['DRAFT', 'SUBMITTED', 'CONFIRMED']).optional(),
  cursor: z.uuid().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

export const testOtpQuerySchema = z.object({
  destination: z.string().min(1),
  purpose: z.enum(['REGISTER', 'LOGIN', 'CHANGE_PHONE']),
});
