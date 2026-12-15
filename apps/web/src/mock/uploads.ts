// Mock of GET /api/uploads and DELETE /api/outputs for local development only (docs/tech/web.md 1.10).
import type { NextRequest } from 'next/server.js';
import { NextResponse } from 'next/server.js';
import type { DeleteOutputs, Upload, User } from '../api.ts';
import { badRequest, readJsonObject } from '../server/http.ts';
import { noSuchResults, readDeleteOutputs } from '../server/outputs.ts';
import { requireUser } from './auth.ts';
import { mockRuntimesOf } from './runtimes.ts';
import { mockUploadsOf } from './seed-data.ts';
import type { SeedUpload } from './seed-data.ts';

// On globalThis like the mock Runtimes: each user's uploads, copied from the seed data on first use.
const store = globalThis as typeof globalThis & {
  skillScopeMockUploads?: Map<string, SeedUpload[]>;
};

function uploadsOf(user: User): SeedUpload[] {
  const all = (store.skillScopeMockUploads ??= new Map());
  let uploads = all.get(user.id);
  if (uploads === undefined) {
    uploads = mockUploadsOf(user.email);
    all.set(user.id, uploads);
  }
  return uploads;
}

/** Mock of GET /api/uploads (docs/tech/web.md 1.5, 1.10): the user's mock uploads, newest first. */
export function listUploads(request: NextRequest): NextResponse {
  const user = requireUser(request);
  if (user instanceof NextResponse) return user;
  const runtimes = mockRuntimesOf(user);
  const uploads = [...uploadsOf(user)]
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

function isTarget(
  result: { target: { kind: string; name?: string; path?: string } },
  target: NonNullable<DeleteOutputs['target']>,
): boolean {
  if (result.target.kind !== target.kind) return false;
  return target.kind === 'rule_file'
    ? result.target.path === target.path
    : result.target.name === target.name;
}

/** Mock of DELETE /api/outputs (docs/tech/web.md 1.6, 1.10) over the per-user outputs state. */
export async function deleteOutputs(request: NextRequest): Promise<NextResponse> {
  const user = requireUser(request);
  if (user instanceof NextResponse) return user;
  const body = await readJsonObject(request);
  if (body instanceof NextResponse) return body;
  const checked = readDeleteOutputs(body);
  if (typeof checked === 'string') return badRequest(checked);
  const ids = new Set(checked.sessionIds);
  const uploads = uploadsOf(user);
  if (uploads.filter((u) => ids.has(u.sessionId)).length < ids.size) return noSuchResults();
  const { target } = checked;
  store.skillScopeMockUploads?.set(
    user.id,
    target === undefined
      ? uploads.filter((u) => !ids.has(u.sessionId))
      : uploads.map((u) =>
          ids.has(u.sessionId) && u.output.status === 'graded'
            ? {
                ...u,
                output: {
                  ...u.output,
                  results: u.output.results.filter((r) => !isTarget(r, target)),
                },
              }
            : u,
        ),
  );
  return new NextResponse(null, { status: 204 });
}
