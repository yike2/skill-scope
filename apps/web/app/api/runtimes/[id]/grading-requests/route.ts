import type { NextRequest } from 'next/server';
import { backend } from '../../../../../src/backend.ts';

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  return backend().startGrading(request, (await params).id);
}
