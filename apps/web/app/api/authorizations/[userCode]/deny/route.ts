import type { NextRequest } from 'next/server';
import { backend } from '../../../../../src/backend.ts';

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ userCode: string }> },
) {
  return backend().deny(request, (await params).userCode);
}
