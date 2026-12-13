import type { GradeOutput } from '@skill-scope/grader';

export interface Credentials {
  email: string;
  password: string;
}

export interface User {
  id: string;
  email: string;
  createdAt: string;
}

export interface ErrorBody {
  error: { code: string; message: string };
}

export interface Runtime {
  id: string;
  name: string;
  online: boolean;
  createdAt: string;
  lastUploadAt: string | null;
}

export interface Upload {
  sessionId: string;
  runtimeName: string | null; // null once the Runtime is revoked
  uploadedAt: string;
  output: GradeOutput;
}

export interface UploadResult {
  stored: string[]; // Session ids stored now
  alreadyStored: string[]; // Session ids the user already had
}

export type AuthorizationStatus = 'pending' | 'authorized' | 'denied' | 'expired' | 'used';

/** What the page sees: never the device code or a token. */
export interface Authorization {
  userCode: string; // XXXX-XXXX
  name: string; // the Runtime name the CLI sent
  status: AuthorizationStatus;
  expiresAt: string;
}

export interface NewAuthorization {
  deviceCode: string;
  userCode: string;
  verificationUri: string; // <origin>/authorize
  verificationUriComplete: string; // <origin>/authorize?code=<userCode>
  expiresIn: number; // seconds, 600
  interval: number; // seconds, 5
}

export type TokenPoll =
  | { status: 'pending' | 'denied' | 'expired' | 'used' }
  | { status: 'authorized'; token: string; email: string }; // email of the account that authorized it
