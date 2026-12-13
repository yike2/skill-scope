import type { NextRequest } from 'next/server';
import { readAuthorization } from '../../../../src/mock/authorizations.ts';

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ userCode: string }> },
) {
  return readAuthorization(request, (await params).userCode);
}
