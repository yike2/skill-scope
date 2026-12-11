import type { NextRequest } from 'next/server';
import { login } from '../../../../src/mock/auth.ts';

export async function POST(request: NextRequest) {
  return login(request);
}
