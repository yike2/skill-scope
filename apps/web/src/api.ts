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
  runtimeId: string | null; // null only when the Runtime row is gone (revoked before revoking kept Runtimes)
  runtimeName: string | null; // kept after a revoke; null with runtimeId
  runtimeRevoked: boolean; // false when runtimeId is null
  runtimeCreatedAt: string | null; // tells two Runtimes with one name apart
  uploadedAt: string;
  output: GradeOutput;
}

/** The body of DELETE /api/outputs: a machine's or a day's outputs, or one object in them. */
export interface DeleteOutputs {
  sessionIds: string[];
  target?: { kind: 'skill' | 'subagent'; name: string } | { kind: 'rule_file'; path: string };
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

export interface GradingOptions {
  model?: string; // absent: the default, haiku or else sonnet
  days?: number; // default 7
  skipChangedWithinMinutes?: number; // default 30
  limit?: number; // default 20
}

// The options as stored and sent: the three limits, and the model only when given.
export interface CheckedGradingOptions {
  model?: string;
  days: number;
  skipChangedWithinMinutes: number;
  limit: number;
}

// How far a running request is: done of total selected Sessions (docs/tech/web.md 1.4).
export interface GradingProgress {
  done: number;
  total: number;
}

export interface GradingRequest {
  id: string;
  runtimeId: string | null; // null once the Runtime is revoked
  status: 'waiting' | 'running' | 'done' | 'failed';
  options: CheckedGradingOptions;
  createdAt: string;
  finishedAt: string | null;
  counts?: {
    graded: number;
    skipped: number;
    failed: number;
    uploaded: number;
    estimatedCostUsd?: number; // US dollars, the API price of the tokens
  }; // when done
  error?: string; // when failed
  progress?: GradingProgress; // when running and reported
}

// Server to daemon (docs/tech/web.md 3.2)
export type ServerMessage = {
  type: 'grade';
  requestId: string;
  options: CheckedGradingOptions;
};

// Daemon to server (docs/tech/web.md 3.2)
export type DaemonMessage =
  | { type: 'started'; requestId: string }
  | {
      type: 'done';
      requestId: string;
      counts: { graded: number; skipped: number; failed: number; estimatedCostUsd?: number };
    }
  | { type: 'failed'; requestId: string; error: string }
  | { type: 'progress'; requestId: string; done: number; total: number };
