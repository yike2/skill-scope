import type { NextRequest } from 'next/server';
import { backend } from '../../../src/backend.ts';

export async function GET(request: NextRequest) {
  return backend().listRuntimes(request);
}

export async function POST(request: NextRequest) {
  return backend().createRuntime(request);
}
