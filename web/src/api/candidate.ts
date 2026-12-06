import { openFile, request } from './client';
import type { AdmitCardStatus, Application, FiledObjection, FormInput, Objection, PaymentOrder, Result } from './types';

/** Everything a logged-in candidate can do. Every call is for the caller's own data only. */
export function candidateApi(token: string) {
  return {
    application: () => request<Application>('/applications/me', { token }),
    save: (input: FormInput) => request<Application>('/applications/me', { method: 'PUT', token, body: input }),
    uploadPhoto: (file: File) => request<Application>('/applications/me/photo', { method: 'PUT', token, file }),
    submit: () => request<Application>('/applications/me/submit', { method: 'POST', token }),
    pay: () => request<PaymentOrder>('/applications/me/pay', { method: 'POST', token }),
    admitCard: () => request<AdmitCardStatus>('/admit-cards/me', { token }),
    downloadCard: () => openFile('/admit-cards/me/pdf', token),
    result: () => request<Result>('/results/me', { token }),
    objections: () => request<Objection[]>('/objections/me', { token }),
    fileObjection: (shift: number, question: number, claimedAnswer: string | null, reason: string) =>
      request<FiledObjection>('/objections', { method: 'POST', token, body: { shift, question, claimedAnswer, reason } }),
  };
}

export type CandidateApi = ReturnType<typeof candidateApi>;
