import type { NextRequest } from 'next/server';
import { listGradingRequests } from '../../../src/mock/runtimes.ts';

export async function GET(request: NextRequest) {
  return listGradingRequests(request);
}
