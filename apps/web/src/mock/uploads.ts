// Mock of GET /api/uploads for local development only (docs/tech/web.md 1.10).
import type { NextRequest } from 'next/server.js';
import { NextResponse } from 'next/server.js';
import type { Upload } from '../api.ts';
import { requireUser } from './auth.ts';
import { mockRuntimesOf } from './runtimes.ts';
import { mockUploadsOf } from './seed-data.ts';

/** Mock of GET /api/uploads (docs/tech/web.md 1.5, 1.10): the mock Grader outputs as the Upload history. */
export function listUploads(request: NextRequest): NextResponse {
  const user = requireUser(request);
  if (user instanceof NextResponse) return user;
  const runtimes = mockRuntimesOf(user);
  // Newest first, the reverse of upload order.
  const uploads = mockUploadsOf(user.email)
    .reverse()
    .map(({ sessionId, runtimeName, uploadedAt, output }): Upload => {
      const runtime = runtimes.find((r) => r.name === runtimeName);
      return {
        sessionId,
        runtimeId: runtime?.id ?? null,
        runtimeName: runtime?.name ?? null,
        runtimeRevoked: runtime !== undefined && runtime.revokedAt !== null,
        runtimeCreatedAt: runtime?.createdAt ?? null,
        uploadedAt,
        output,
      };
    });
  return NextResponse.json({ uploads });
}

/** Mock of DELETE /api/outputs (docs/tech/web.md 1.6, 1.10) over the per-user outputs state. */
// eslint-disable-next-line @typescript-eslint/no-unused-vars -- stub (#126)
export async function deleteOutputs(_request: NextRequest): Promise<NextResponse> {
  throw new Error('not implemented');
}
