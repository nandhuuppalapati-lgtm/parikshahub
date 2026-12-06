// Shapes returned by the API (see docs/openapi.yaml).

export type Role = 'candidate' | 'admin' | 'department' | 'hub' | 'centre';

export interface Session {
  token: string;
  role: Role;
}

export interface LoginResponse {
  token: string;
  user: { userId: string; role: Role };
}

export interface OtpStart {
  sent: boolean;
  demoCodes?: Record<string, string | null>;
}

export type ApplicationStatus = 'DRAFT' | 'SUBMITTED' | 'CONFIRMED';

export interface Application {
  id: string;
  name: string | null;
  dob: string | null;
  districts: number[];
  needsAccessibility: boolean;
  needsScribe: boolean;
  feeWaiver: boolean;
  photoVersion: number;
  status: ApplicationStatus;
  submittedAt: string | null;
}

export interface FormInput {
  name: string;
  dob: string;
  districts: number[];
  needsAccessibility: boolean;
  needsScribe: boolean;
  feeWaiver: boolean;
}

export interface PaymentOrder {
  orderId: string;
  status: string;
  amountPaise: number;
  checkoutUrl: string | null;
}

export interface AdmitCardStatus {
  status: 'NOT_CONFIRMED' | 'NOT_ALLOCATED' | 'QUEUED' | 'READY';
  version?: number;
  centre?: string;
  shift?: number;
  seatNo?: number;
  download?: string | null;
}

export interface ResultRevision {
  revision: number;
  publishedAt: string;
  reason: string;
  rank: number | null;
  normalised: number | null;
}

export interface Result {
  applicationId: string;
  revision: number;
  rank: number;
  normalised: number;
  raw: number;
  shift: number;
  history: ResultRevision[];
}

export interface CardVerification {
  valid: boolean;
  status: string;
  version?: number;
  applicationId?: string;
  name?: string;
  centre?: string;
  shift?: number;
  seatNo?: number;
}

export interface Objection {
  id: string;
  shift: number;
  question: number;
  claimedAnswer: string | null;
  status: 'AWAITING_PAYMENT' | 'PAID' | 'UPHELD' | 'REJECTED';
}

export interface FiledObjection {
  objectionId: string;
  status: string;
  order: PaymentOrder | null;
}
