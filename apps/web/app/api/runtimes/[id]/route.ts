import type { NextRequest } from 'next/server';
import { backend } from '../../../../src/backend.ts';

export async function DELETE(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  return backend().revokeRuntime(request, (await params).id);
}
