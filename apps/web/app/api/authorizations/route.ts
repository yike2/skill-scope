import type { NextRequest } from 'next/server';
import { createAuthorization } from '../../../src/mock/authorizations.ts';

export async function POST(request: NextRequest) {
  return createAuthorization(request);
}
