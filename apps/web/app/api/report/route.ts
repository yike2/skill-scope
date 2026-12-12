import type { NextRequest } from 'next/server';
import { report } from '../../../src/mock/report.ts';

export async function GET(request: NextRequest) {
  return report(request);
}
