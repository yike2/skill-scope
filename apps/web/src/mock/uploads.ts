// Mock of GET /api/uploads for local development only (docs/tech/web.md 1.10).
import type { NextRequest } from 'next/server.js';
import { NextResponse } from 'next/server.js';
import { requireUser } from './auth.ts';
import { mockUploadsOf } from './seed-data.ts';

/** Mock of GET /api/uploads (docs/tech/web.md 1.5, 1.10): the mock Grader outputs as the Upload history. */
export function listUploads(request: NextRequest): NextResponse {
  const user = requireUser(request);
  if (user instanceof NextResponse) return user;
  return NextResponse.json({ uploads: mockUploadsOf(user.email) });
}

/** Mock of DELETE /api/outputs (docs/tech/web.md 1.6, 1.10) over the per-user outputs state. */
// eslint-disable-next-line @typescript-eslint/no-unused-vars -- stub (#126)
export async function deleteOutputs(_request: NextRequest): Promise<NextResponse> {
  throw new Error('not implemented');
}
