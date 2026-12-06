import { ApiError, request } from './client';

// Scanning hub and exam centre endpoints.

export interface BatchRow {
  batchId: string;
  hubId: string;
  expected: number;
  received: number;
  createdAt: string;
}

export interface BatchStatus {
  batchId: string;
  expected: number;
  receivedCount: number;
  received: string[];
}

export type UploadOutcome = 'STORED' | 'DUPLICATE_IGNORED';

export function hubApi(token: string) {
  return {
    batches: () => request<BatchRow[]>('/scanning/batches?limit=50', { token }),
    createBatch: (batchId: string, expected: number) => request<BatchStatus>('/scanning/batches', { method: 'POST', token, body: { batchId, expected } }),
    batch: (batchId: string) => request<BatchStatus>(`/scanning/batches/${encodeURIComponent(batchId)}`, { token }),
    /** Demo only: candidates with a shift, so the demo scanner can make their sheets. */
    roster: (limit: number) => request<{ applicationId: string; shift: number }[]>(`/scanning/demo-roster?limit=${limit}`, { token }),
    async upload(batchId: string, sheetId: string, bytes: Uint8Array): Promise<UploadOutcome> {
      const res = await fetch(`/api/scanning/batches/${encodeURIComponent(batchId)}/sheets/${encodeURIComponent(sheetId)}`, {
        method: 'PUT',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/octet-stream' },
        body: bytes as Uint8Array<ArrayBuffer>,
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new ApiError(res.status, body?.error?.message ?? `Upload failed (${res.status})`);
      return body.outcome as UploadOutcome;
    },
  };
}

export interface AttendanceMark {
  applicationId: string;
  shift: number;
  status: 'PRESENT' | 'ABSENT';
  recordedAt: string;
}

export interface AttendanceRow extends AttendanceMark {
  centreCode: string;
  receivedAt: string;
}

export function centreApi(token: string) {
  return {
    sync: (centreCode: string, marks: AttendanceMark[]) =>
      request<{ received: number; changed: number; sheetsFlagged: number; sheetsReleased: number }>('/attendance/batch', { method: 'POST', token, body: { centreCode, marks } }),
    list: (shift: number) => request<AttendanceRow[]>(`/attendance?shift=${shift}`, { token }),
  };
}
