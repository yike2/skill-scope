import type { NextRequest } from 'next/server';
import { pollToken } from '../../../../src/mock/authorizations.ts';

export async function POST(request: NextRequest) {
  return pollToken(request);
}
