import type { NextRequest } from 'next/server';
import { me } from '../../../../src/mock/auth.ts';

export async function GET(request: NextRequest) {
  return me(request);
}
