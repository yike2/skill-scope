import { homedir } from 'node:os';

import type { GradeOutput } from '@skill-scope/grader';

/** The output as it may be uploaded (docs/dev/security.md A06). Builds a new object; never mutates. */
export function toUploadOutput(
  output: GradeOutput,
  uploadModelText: boolean,
  home: string = homedir(),
): GradeOutput {
  void output;
  void uploadModelText;
  void home;
  throw new Error('not implemented');
}
