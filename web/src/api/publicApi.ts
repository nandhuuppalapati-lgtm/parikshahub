import { request } from './client';
import type { CardVerification, Result } from './types';

export const publicApi = {
  lookupResult: (applicationId: string, dob: string) =>
    request<Result>(`/results/lookup?applicationId=${encodeURIComponent(applicationId)}&dob=${encodeURIComponent(dob)}`),
  verifyCard: (token: string) => request<CardVerification>(`/verify/${encodeURIComponent(token)}`),
};
