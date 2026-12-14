import type { NextRequest } from 'next/server';
import { startGrading } from '../../../../../src/mock/runtimes.ts';

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  return startGrading(request, (await params).id);
}
