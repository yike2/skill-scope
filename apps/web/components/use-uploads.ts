import type { Upload } from '../src/api.ts';

// Reads GET /api/uploads once; a 401 goes to /login; reload fetches again (docs/tech/web.md 1.7).
export function useUploads(): { uploads: Upload[] | null; failed: boolean; reload: () => void } {
  throw new Error('not implemented');
}
