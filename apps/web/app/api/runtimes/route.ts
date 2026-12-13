import type { NextRequest } from 'next/server';
import { createRuntime, listRuntimes } from '../../../src/mock/runtimes.ts';

export async function GET(request: NextRequest) {
  return listRuntimes(request);
}

export async function POST(request: NextRequest) {
  return createRuntime(request);
}
