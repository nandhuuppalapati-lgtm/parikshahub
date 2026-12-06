import { randomUUID } from 'node:crypto';
import type { Application } from '../../../generated/application/client';
import type { Clock } from '../../../shared/clock';
import { badRequest, conflict, notFound } from '../../../shared/http/errors';
import { logger } from '../../../shared/logger';
import { addToOutbox } from '../../../shared/messaging/outbox';
import type { FileStorage } from '../../../shared/storage/s3';
import type { PaymentClient, PaymentOrderView } from '../../../shared/clients/PaymentClient';
import type { ApplicationRepository, Tx } from '../repositories';
import { assertWindowOpen, type RegistrationWindow } from './registrationWindow';

export const APPLICATION_CONFIRMED = 'application.confirmed.v1';
export const PHOTO_UPDATED = 'application.photo_updated.v1';

export const FEE_PAISE = 50_000; // ₹500, decided here on the server, never sent by the client

export interface FormInput {
  name?: string;
  dob?: string; // YYYY-MM-DD
  districts?: number[];
  needsAccessibility?: boolean;
  needsScribe?: boolean;
  feeWaiver?: boolean;
}

const PHOTO_TYPES: Record<string, string> = { 'image/jpeg': 'jpg', 'image/png': 'png' };

export class ApplicationService {
  constructor(
    private readonly repo: ApplicationRepository,
    private readonly payments: PaymentClient,
    private readonly files: FileStorage,
    private readonly clock: Clock,
    private readonly window: RegistrationWindow,
  ) {}

  async getMine(userId: string): Promise<Application> {
    const app = await this.repo.findByUserId(userId);
    if (!app) throw notFound('Application not found');
    return app;
  }

  async updateMine(userId: string, input: FormInput): Promise<Application> {
    assertWindowOpen(this.window, this.clock);
    const changed = await this.repo.updateDraft(userId, {
      ...input,
      dob: input.dob ? new Date(`${input.dob}T00:00:00Z`) : undefined,
    });
    if (changed === 0) throw conflict('The form is locked after submission');
    return this.getMine(userId);
  }

  /**
   * Locks the form. With a fee waiver there is nothing to pay, so it is confirmed right away;
   * otherwise it waits for payment.succeeded.
   */
  async submit(userId: string): Promise<Application> {
    assertWindowOpen(this.window, this.clock);
    const app = await this.getMine(userId);
    if (app.status !== 'DRAFT') throw conflict('Already submitted');
    const missing = [
      !app.name && 'name',
      !app.dob && 'date of birth',
      app.districts.length !== 3 && 'three district preferences',
      !app.photoKey && 'photo',
    ].filter(Boolean);
    if (missing.length) throw badRequest(`Please complete: ${missing.join(', ')}`);

    const now = this.clock.now();
    await this.repo.transaction(async (tx) => {
      if (!(await this.repo.markSubmitted(tx, app.id, now))) throw conflict('Already submitted');
      if (app.feeWaiver) await this.confirm(tx, app.id, now);
    });
    return this.getMine(userId);
  }

  /**
   * Starts (or resumes) the fee payment. Allowed for forms submitted before the window closed,
   * even if the payment itself happens a little later.
   */
  async pay(userId: string): Promise<PaymentOrderView> {
    const app = await this.getMine(userId);
    if (app.status === 'CONFIRMED') throw conflict('Fee already paid');
    if (app.status !== 'SUBMITTED') throw conflict('Submit the form first');
    if (app.feeWaiver) throw conflict('No fee to pay: fee waiver applies');
    return this.payments.createOrder({ purpose: 'APPLICATION_FEE', referenceId: app.id, payerId: userId, amountPaise: FEE_PAISE });
  }

  /**
   * Uploads a new photo. The file is stored first (under a new unique key), then the database row
   * points to it: the row never points to a missing file, and a crash only leaves an unused file.
   * After confirmation, the admit card service is told to regenerate the card.
   */
  async uploadPhoto(userId: string, image: Buffer, contentType: string): Promise<Application> {
    const ext = PHOTO_TYPES[contentType];
    if (!ext) throw badRequest('Photo must be JPEG or PNG');
    if (image.length === 0 || image.length > 500 * 1024) throw badRequest('Photo must be under 500 KB');
    const app = await this.getMine(userId);

    const key = `photos/${app.id}/${randomUUID()}.${ext}`;
    await this.files.put(key, image, contentType);
    return this.repo.transaction(async (tx) => {
      const updated = await this.repo.setPhoto(tx, app.id, key);
      if (updated.status === 'CONFIRMED') {
        await addToOutbox(tx, PHOTO_UPDATED, { applicationId: updated.id, photoKey: key, photoVersion: updated.photoVersion });
      }
      return updated;
    });
  }

  /** Consumer of payment.succeeded.v1 (runs inside the inbox transaction). Duplicates change nothing. */
  async onFeePaid(tx: Tx, applicationId: string): Promise<void> {
    await this.confirm(tx, applicationId, this.clock.now());
  }

  list(status: Application['status'] | undefined, cursor: string | undefined, limit: number): Promise<Application[]> {
    return this.repo.list(status, cursor, limit);
  }

  private async confirm(tx: Tx, applicationId: string, at: Date): Promise<void> {
    const app = await this.repo.markConfirmed(tx, applicationId, at);
    if (!app) return; // already confirmed, or not submitted
    await addToOutbox(tx, APPLICATION_CONFIRMED, {
      applicationId: app.id,
      userId: app.userId, // lets the admit card service find "my card" for a logged-in candidate
      phone: await this.repo.phoneOf(tx, app.userId), // only the notification service keeps it
      name: app.name,
      dob: app.dob?.toISOString().slice(0, 10),
      districts: app.districts,
      needsAccessibility: app.needsAccessibility,
      needsScribe: app.needsScribe,
      submittedAt: app.submittedAt?.toISOString(),
      photoKey: app.photoKey,
      photoVersion: app.photoVersion,
    });
    logger.info('application confirmed', { applicationId: app.id });
  }
}
