import type { NextRequest } from 'next/server';
import { deny } from '../../../../../src/mock/authorizations.ts';

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ userCode: string }> },
) {
  return deny(request, (await params).userCode);
}
