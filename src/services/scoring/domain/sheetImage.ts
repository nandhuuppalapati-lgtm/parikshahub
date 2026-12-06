import { z } from 'zod';

// The "scanned image" format. A real system would run OMR on a picture; here the scanning hub
// simulator produces an image file whose content the reader can decode. Anything that doesn't decode
// (truncated upload, garbage bytes) is a corrupt image: reading throws, the job is retried and then
// parked in the dead-letter queue without blocking the sheets behind it.

export const QUESTIONS = 150;
const MAGIC = 'PHSHEET1\n';

const imageSchema = z.object({
  sheetId: z.string().min(1),
  applicationId: z.string().min(1),
  shift: z.number().int().min(1).max(3),
  readable: z.boolean(), // false = the machine could not read the marks: a person must look
  responses: z.array(z.enum(['A', 'B', 'C', 'D']).nullable()).length(QUESTIONS),
});

export type SheetImage = z.infer<typeof imageSchema>;

export function encodeSheetImage(image: SheetImage): Buffer {
  return Buffer.from(MAGIC + JSON.stringify(image), 'utf8');
}

export function decodeSheetImage(bytes: Buffer): SheetImage {
  const text = bytes.toString('utf8');
  if (!text.startsWith(MAGIC)) throw new Error('corrupt sheet image: bad header');
  return imageSchema.parse(JSON.parse(text.slice(MAGIC.length)));
}
