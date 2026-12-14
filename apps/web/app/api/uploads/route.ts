import type { NextRequest } from 'next/server';
import { listUploads } from '../../../src/mock/uploads.ts';

export async function GET(request: NextRequest) {
  return listUploads(request);
}
