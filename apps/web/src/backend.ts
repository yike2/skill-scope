// The switch between the mock and the real server for the route handlers (docs/tech/web.md 1.10).
import type { NextRequest, NextResponse } from 'next/server.js';
import * as mockAuth from './mock/auth.ts';
import * as mockAuthorizations from './mock/authorizations.ts';
import * as mockReport from './mock/report.ts';
import * as mockRuntimes from './mock/runtimes.ts';
import * as mockUploads from './mock/uploads.ts';
import * as serverAuth from './server/auth.ts';
import * as serverAuthorizations from './server/authorizations.ts';
import * as serverGradingRequests from './server/grading-requests.ts';
import * as serverOutputs from './server/outputs.ts';
import * as serverRuntimes from './server/runtimes.ts';
import * as serverUploads from './server/uploads.ts';

type Answer = NextResponse | Promise<NextResponse>;

export interface Backend {
  register(request: NextRequest): Answer;
  login(request: NextRequest): Answer;
  logout(request: NextRequest): Answer;
  me(request: NextRequest): Answer;
  listRuntimes(request: NextRequest): Answer;
  createRuntime(request: NextRequest): Answer;
  revokeRuntime(request: NextRequest, id: string): Answer;
  startGrading(request: NextRequest, runtimeId: string): Answer;
  listGradingRequests(request: NextRequest): Answer;
  listUploads(request: NextRequest): Answer;
  storeUploads(request: NextRequest): Answer;
  report(request: NextRequest): Answer;
  deleteOutputs(request: NextRequest): Answer;
  createAuthorization(request: NextRequest): Answer;
  pollToken(request: NextRequest): Answer;
  readAuthorization(request: NextRequest, userCode: string): Answer;
  authorize(request: NextRequest, userCode: string): Answer;
  deny(request: NextRequest, userCode: string): Answer;
}

const MOCK: Backend = {
  register: mockAuth.register,
  login: mockAuth.login,
  logout: mockAuth.logout,
  me: mockAuth.me,
  listRuntimes: mockRuntimes.listRuntimes,
  createRuntime: mockRuntimes.createRuntime,
  revokeRuntime: mockRuntimes.revokeRuntime,
  startGrading: mockRuntimes.startGrading,
  listGradingRequests: mockRuntimes.listGradingRequests,
  listUploads: mockUploads.listUploads,
  // The daemon never points at a mock.
  storeUploads: () => mockAuth.notFound(),
  report: mockReport.report,
  deleteOutputs: mockUploads.deleteOutputs,
  createAuthorization: mockAuthorizations.createAuthorization,
  pollToken: mockAuthorizations.pollToken,
  readAuthorization: mockAuthorizations.readAuthorization,
  authorize: mockAuthorizations.authorize,
  deny: mockAuthorizations.deny,
};

const SERVER: Backend = {
  register: serverAuth.register,
  login: serverAuth.login,
  logout: serverAuth.logout,
  me: serverAuth.me,
  listRuntimes: serverRuntimes.listRuntimes,
  createRuntime: serverRuntimes.createRuntime,
  revokeRuntime: serverRuntimes.revokeRuntime,
  startGrading: serverGradingRequests.startGradingRequest,
  listGradingRequests: serverGradingRequests.listGradingRequests,
  listUploads: serverUploads.listUploads,
  storeUploads: serverUploads.storeUploads,
  report: serverUploads.report,
  deleteOutputs: serverOutputs.deleteOutputs,
  createAuthorization: serverAuthorizations.createAuthorization,
  pollToken: serverAuthorizations.pollToken,
  readAuthorization: serverAuthorizations.readAuthorization,
  authorize: serverAuthorizations.authorize,
  deny: serverAuthorizations.deny,
};

/** The mock with USE_MOCK=1, otherwise the server. USE_MOCK is read on every call. */
export function backend(): Backend {
  return process.env.USE_MOCK === '1' ? MOCK : SERVER;
}
