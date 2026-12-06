import { createHash } from 'node:crypto';
import { badRequest, conflict, notFound } from '../../../shared/http/errors';
import { logger } from '../../../shared/logger';
import { addToOutbox } from '../../../shared/messaging/outbox';
import type { FileStorage } from '../../../shared/storage/s3';
import type { ScoringRepository } from '../repositories';

export const SHEET_RECEIVED = 'scoring.sheet_received.v1';
const MAX_IMAGE_BYTES = 256 * 1024;

export type UploadOutcome = 'STORED' | 'DUPLICATE_IGNORED';

/**
 * Uploads from the scanning hubs, built for bad networks:
 * - resumable: a hub asks which sheets of a batch already arrived and sends only the rest
 * - duplicate-safe: the sheet barcode is the primary key, so the same batch uploaded twice (even by
 *   another hub) stores each sheet once; the same barcode with DIFFERENT content is rejected, never
 *   silently replaced (the file key contains the content hash, so nothing is overwritten)
 */
export class ScanningService {
  constructor(private readonly repo: ScoringRepository, private readonly files: FileStorage) {}

  async createBatch(batchId: string, hubId: string, expected: number) {
    await this.repo.createBatch(batchId, hubId, expected); // idempotent
    return this.batchStatus(batchId);
  }

  async batchStatus(batchId: string) {
    const batch = await this.repo.getBatch(batchId);
    if (!batch) throw notFound('Batch not found');
    const received = await this.repo.receivedSheetIds(batchId);
    return { batchId, hubId: batch.hubId, expected: batch.expected, receivedCount: received.length, received };
  }

  async listBatches(limit: number) {
    return (await this.repo.listBatches(limit)).map((b) => ({ batchId: b.id, hubId: b.hub_id, expected: b.expected, received: b.received, createdAt: b.created_at }));
  }

  async upload(batchId: string, sheetId: string, image: Buffer): Promise<UploadOutcome> {
    if (image.length === 0 || image.length > MAX_IMAGE_BYTES) throw badRequest('Image must be between 1 byte and 256 KB');
    if (!(await this.repo.getBatch(batchId))) throw notFound('Create the batch first');
    const hash = createHash('sha256').update(image).digest('hex');

    const existing = await this.repo.getSheet(sheetId);
    if (existing) return this.duplicate(existing.contentHash, hash, sheetId);

    const imageKey = `sheets/${sheetId}/${hash}`;
    await this.files.put(imageKey, image, 'application/octet-stream'); // file first, then the row
    const stored = await this.repo.transaction(async (tx) => {
      const inserted = await this.repo.insertSheet(tx, { id: sheetId, batchId, imageKey, contentHash: hash });
      if (inserted) await addToOutbox(tx, SHEET_RECEIVED, { sheetId });
      return inserted;
    });
    if (stored) return 'STORED';
    const winner = await this.repo.getSheet(sheetId); // lost a race with a parallel upload of the same sheet
    return this.duplicate(winner!.contentHash, hash, sheetId);
  }

  private duplicate(storedHash: string, newHash: string, sheetId: string): UploadOutcome {
    if (storedHash === newHash) return 'DUPLICATE_IGNORED';
    logger.error('ALERT same sheet uploaded with different content', { sheetId });
    throw conflict('This sheet was already uploaded with different content; flagged for review');
  }
}
