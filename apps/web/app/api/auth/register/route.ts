import type { NextRequest } from 'next/server';
import { register } from '../../../../src/mock/auth.ts';

export async function POST(request: NextRequest) {
  return register(request);
}
