import type { NextRequest } from 'next/server';
import { backend } from '../../../src/backend.ts';

export async function DELETE(request: NextRequest) {
  return backend().deleteOutputs(request);
}
