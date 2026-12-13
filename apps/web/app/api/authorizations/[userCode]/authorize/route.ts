import type { NextRequest } from 'next/server';
import { authorize } from '../../../../../src/mock/authorizations.ts';

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ userCode: string }> },
) {
  return authorize(request, (await params).userCode);
}
