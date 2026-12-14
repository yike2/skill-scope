'use client';

import { CopyIcon } from 'lucide-react';
import { useState } from 'react';
import type { ReactNode } from 'react';
import { copyToClipboard } from '../src/clipboard.ts';
import { Button } from './ui/button.tsx';

// Fixed text: nothing from the upload goes into it.
const NOT_UPLOADED_PROMPT =
  'The detailed report of this Skill Scope grading is on this machine, in ~/.skill-scope/skill-scope.db. Run `skill-scope report` to print it and show it to me.';

/** The note and copyable agent prompt shown in place of text that was not uploaded (scope 2, 3). */
export function NotUploadedNote(): ReactNode {
  const [copyNote, setCopyNote] = useState('');

  async function copy() {
    const copied = await copyToClipboard(NOT_UPLOADED_PROMPT);
    setCopyNote(
      copied
        ? 'Copied.'
        : 'Could not copy. Run skill-scope report on the machine that graded these results.',
    );
  }

  return (
    <div className="flex min-w-0 flex-col gap-3 rounded-lg border bg-card p-4">
      <p>
        The text of these results was not uploaded. The detailed report is on the machine that
        graded them: give this prompt to your coding agent there.
      </p>
      <div className="flex min-w-0 items-center gap-3">
        <code className="min-w-0 flex-1 truncate rounded-sm bg-quote-bg px-1.5 py-0.5 font-mono text-xs">
          {NOT_UPLOADED_PROMPT}
        </code>
        <Button variant="outline" size="sm" className="shrink-0" onClick={() => void copy()}>
          <CopyIcon data-icon="inline-start" aria-hidden />
          Copy prompt
        </Button>
      </div>
      <p aria-live="polite" className="text-muted-foreground">
        {copyNote}
      </p>
    </div>
  );
}
