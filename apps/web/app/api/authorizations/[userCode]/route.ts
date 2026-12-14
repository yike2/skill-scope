import type { NextRequest } from 'next/server';
import { backend } from '../../../../src/backend.ts';

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ userCode: string }> },
) {
  return backend().readAuthorization(request, (await params).userCode);
}
