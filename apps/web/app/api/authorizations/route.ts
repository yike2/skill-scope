import type { NextRequest } from 'next/server';
import { backend } from '../../../src/backend.ts';

export async function POST(request: NextRequest) {
  return backend().createAuthorization(request);
}
