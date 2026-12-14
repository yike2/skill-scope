import type { NextRequest } from 'next/server';
import { listUploads } from '../../../src/mock/uploads.ts';

export async function GET(request: NextRequest) {
  return listUploads(request);
}

export async function POST(request: NextRequest): Promise<Response> {
  void request;
  throw new Error('not implemented');
}
