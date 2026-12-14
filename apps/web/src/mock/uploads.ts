// Mock of GET /api/uploads for local development only (docs/tech/web.md 1.10).
import type { GradeOutput } from '@skill-scope/grader';
import type { NextRequest } from 'next/server';
import { NextResponse } from 'next/server';
import type { Upload } from '../api.ts';
import { requireUser } from './auth.ts';
import { MOCK_GRADE_OUTPUTS } from './grade-outputs.ts';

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
  return { sessionId: output.sessionId, ...uploaded, output };
}

// Upload time, then Session id, both descending (docs/tech/web.md 1.5).
function newestFirst(a: Upload, b: Upload): number {
  if (a.uploadedAt !== b.uploadedAt) return a.uploadedAt < b.uploadedAt ? 1 : -1;
  return a.sessionId < b.sessionId ? 1 : a.sessionId > b.sessionId ? -1 : 0;
}

/** Mock of GET /api/uploads (docs/tech/web.md 1.5, 1.10): the mock Grader outputs as the Upload history. */
export function listUploads(request: NextRequest): NextResponse {
  const user = requireUser(request);
  if (user instanceof NextResponse) return user;
  const outputs = user.email === 'empty@example.com' ? [] : MOCK_GRADE_OUTPUTS;
  return NextResponse.json({ uploads: outputs.map(toUpload).sort(newestFirst) });
}
