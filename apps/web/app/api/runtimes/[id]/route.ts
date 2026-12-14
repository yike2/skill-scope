import type { NextRequest } from 'next/server';
import { revokeRuntime } from '../../../../src/mock/runtimes.ts';

export async function DELETE(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  return revokeRuntime(request, (await params).id);
}
