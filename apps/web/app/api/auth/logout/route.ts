import type { NextRequest } from 'next/server';
import { logout } from '../../../../src/mock/auth.ts';

export async function POST(request: NextRequest) {
  return logout(request);
}
