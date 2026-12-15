// The test accounts' data, shared by the mock and the seed of the real server (docs/tech/web.md
// 1.10, 1.11). No next import, so plain Node can load it.
import type { GradeOutput } from '@skill-scope/grader';
import type { GradingRequest, Runtime, Upload } from '../api.ts';
import { mockOutputsOf } from './grade-outputs.ts';

/** The account that gets no data. */
export const NO_SEED_EMAIL = 'empty@example.com';

/** The Runtimes of a test account, without ids. */
export const MOCK_RUNTIMES: Omit<Runtime, 'id'>[] = [
  {
    name: 'work-laptop',
    online: true,
    createdAt: '2026-12-05T09:00:00.000Z',
    lastUploadAt: '2026-12-10T14:20:00.000Z',
  },
  {
    name: 'home-desktop',
    online: false,
    createdAt: '2026-12-02T18:30:00.000Z',
    lastUploadAt: null,
  },
];

/** The grading requests of a test account, one in each status, naming their Runtime by name. Both
 *  open requests sit on the offline Runtime, so the online one can start a run. */
export const MOCK_GRADING_REQUESTS: (Omit<GradingRequest, 'id' | 'runtimeId'> & {
  runtimeName: string;
})[] = [
  {
    runtimeName: 'home-desktop',
    status: 'waiting',
    options: { model: 'sonnet', days: 7, skipChangedWithinMinutes: 30, limit: 20 },
    createdAt: '2026-12-11T10:00:00.000Z',
    finishedAt: null,
  },
  {
    runtimeName: 'home-desktop',
    status: 'running',
    options: { model: 'opus', days: 3, skipChangedWithinMinutes: 0, limit: 5 },
    createdAt: '2026-12-11T09:55:00.000Z',
    finishedAt: null,
  },
  {
    runtimeName: 'work-laptop',
    status: 'done',
    options: { model: 'sonnet', days: 7, skipChangedWithinMinutes: 30, limit: 20 },
    createdAt: '2026-12-10T14:00:00.000Z',
    finishedAt: '2026-12-10T14:20:00.000Z',
    counts: { graded: 12, skipped: 3, failed: 1, uploaded: 15, estimatedCostUsd: 1.84 },
  },
  {
    runtimeName: 'work-laptop',
    status: 'failed',
    options: { model: 'haiku', days: 7, skipChangedWithinMinutes: 30, limit: 5 },
    createdAt: '2026-12-09T08:00:00.000Z',
    finishedAt: '2026-12-09T08:00:05.000Z',
    error: 'Another grading run is using this database',
  },
];

// Fixed upload time and Runtime name per mock Grader output; null is a Runtime revoked since.
const UPLOADED: Record<string, { runtimeName: string | null; uploadedAt: string }> = {
  '00000000-0000-4000-8000-000000000001': {
    runtimeName: null,
    uploadedAt: '2026-12-03T11:15:00.000Z',
  },
  '00000000-0000-4000-8000-000000000002': {
    runtimeName: 'work-laptop',
    uploadedAt: '2026-12-10T14:20:00.000Z',
  },
  '00000000-0000-4000-8000-000000000003': {
    runtimeName: 'work-laptop',
    uploadedAt: '2026-12-10T14:20:00.000Z',
  },
};

function toUpload(output: GradeOutput): Upload {
  const uploaded = UPLOADED[output.sessionId];
  if (uploaded === undefined) throw new Error(`no mock upload for Session ${output.sessionId}`);
  // Stub (#126): the Runtime id, revoked flag and created time are not answered yet.
  return { sessionId: output.sessionId, ...uploaded, output } as Upload;
}

// Upload time, then Session id, both descending (docs/tech/web.md 1.5).
function newestFirst(a: Upload, b: Upload): number {
  if (a.uploadedAt !== b.uploadedAt) return a.uploadedAt < b.uploadedAt ? 1 : -1;
  return a.sessionId < b.sessionId ? 1 : a.sessionId > b.sessionId ? -1 : 0;
}

/** The mock Grader outputs of a user as their Upload history, newest first. */
export function mockUploadsOf(email: string): Upload[] {
  return mockOutputsOf(email).map(toUpload).sort(newestFirst);
}
