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
