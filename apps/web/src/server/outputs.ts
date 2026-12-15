/* eslint-disable @typescript-eslint/no-unused-vars -- stub (#126); removed with the implementation */
// Deleting a user's stored Grader outputs, or one object in them (docs/tech/web.md 1.6).
import type { NextRequest, NextResponse } from 'next/server.js';

/** DELETE /api/outputs */
export async function deleteOutputs(_request: NextRequest): Promise<NextResponse> {
  throw new Error('not implemented');
}
