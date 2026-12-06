import { request } from './client';

// Admin endpoints. Responses are shown as dashboards, so they are typed loosely where the UI only
// reads a few fields.

export interface Demand {
  candidates: number;
  seatsNeeded: number;
  totalSeats: number;
  accessibleSeatsNeeded: number;
  accessibleSeats: number;
  shortfall: { seats: number; accessibleSeats: number };
}

export interface AllocationRun {
  id: string;
  mode: string;
  status: 'QUEUED' | 'RUNNING' | 'DONE' | 'FAILED';
  allocated: number | null;
  unallocated: number | null;
  matches: boolean | null;
  error: string | null;
  resultHash: string | null;
}

export interface CardStats {
  seats: number;
  byStatus: Record<string, number>;
  candidatesWithMoreThanOneCurrentCard: number;
}

export interface ScoringStatus {
  sheets: { received: number; read: number; scored: number; needsReview: number };
  rescoresRunning: number;
  latestNormalisation: { version: number } | null;
}

export interface ResultsStatus {
  prepared: Record<string, { count: number; preparedAt: string }>;
  publications: { revision: number; publishAt: string; reason: string }[];
  liveRevision: number | null;
}

export interface CampaignStats {
  topic: string;
  audience: number;
  reached: number;
  messages: { channel: string; status: string; count: number }[];
}

export interface AnswerKey {
  id: string;
  shift: number;
  version: number;
  answers: string[][];
  dropped: number[];
  note: string;
  createdAt: string;
}

export interface ReviewItem {
  id: string;
  batchId: string;
  reviewReason: string | null;
  receivedAt: string;
}

export interface ReviewSheet {
  sheetId: string;
  status: string;
  reason: string | null;
  applicationId: string | null;
  shift: number | null;
  scan: { applicationId: string; shift: number; readable: boolean; responses: (string | null)[] } | null;
}

export interface ObjectionQuestion {
  shift: number;
  question: number;
  paid: number;
  awaiting: number;
  outcome: string | null;
}

export function adminApi(token: string) {
  const get = <T>(path: string) => request<T>(path, { token });
  const post = <T>(path: string, body?: unknown) => request<T>(path, { method: 'POST', token, body });
  return {
    demand: () => get<Demand>('/allocation/demand'),
    startRun: (mode: 'commit' | 'verify', allowShortfall = false) => post<AllocationRun>('/allocation/runs', { mode, allowShortfall }),
    run: (id: string) => get<AllocationRun>(`/allocation/runs/${id}`),
    cancelCentre: (centreId: string) => post<{ displaced: number; moved: number; unplaced: number }>(`/allocation/centres/${encodeURIComponent(centreId)}/cancel`),
    cardStats: () => get<CardStats>('/admit-cards/stats'),
    scoringStatus: () => get<ScoringStatus>('/scores/status'),
    normalise: () => post<{ status: string; detail?: unknown }>('/scores/normalise'),
    objectionStats: () => get<Record<string, number>>('/objections/stats'),
    resultsStatus: () => get<ResultsStatus>('/results/status'),
    publish: (revision: number, publishAt: string, reason?: string) => post('/results/publications', { revision, publishAt, ...(reason ? { reason } : {}) }),
    currentKey: (shift: number) => get<AnswerKey | null>(`/keys/${shift}`),
    publishKey: (shift: number, answers: string[][], dropped: number[], note: string) => post<{ version: number }>('/keys', { shift, answers, dropped, note }),
    reviewQueue: () => get<ReviewItem[]>('/scores/review?limit=200'),
    reviewSheet: (id: string) => get<ReviewSheet>(`/scores/review/${encodeURIComponent(id)}`),
    scoreSheet: (id: string, applicationId: string, shift: number, responses: (string | null)[]) =>
      post(`/scores/review/${encodeURIComponent(id)}`, { action: 'score', applicationId, shift, responses }),
    voidSheet: (id: string) => post(`/scores/review/${encodeURIComponent(id)}`, { action: 'void' }),
    objectionQuestions: () => get<ObjectionQuestion[]>('/objections/questions'),
    decide: (shift: number, question: number, outcome: 'UPHELD' | 'REJECTED', note: string) =>
      post<{ affected: number }>('/objections/decisions', { shift, question, outcome, note }),
    createCampaign: (topic: string, text: string) => post<{ total: number }>('/notifications/campaigns', { topic, text }),
    campaign: (topic: string) => get<CampaignStats>(`/notifications/campaigns/${encodeURIComponent(topic)}`),
  };
}

export type AdminApi = ReturnType<typeof adminApi>;
