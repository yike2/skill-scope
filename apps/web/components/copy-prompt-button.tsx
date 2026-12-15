'use client';

import { CopyIcon } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { copyToClipboard } from '../src/clipboard.ts';
import { Button } from './ui/button.tsx';

const FAIL = 'Could not copy. Run skill-scope report on that machine.';
// The icon-only button's note floats to its left (inside the row, so the table never clips it)
// and goes after a while.
const NOTE_MS = 4000;

/** A Copy prompt button and its note (web-design section 20). The caller shows it only when its
 *  scope has problems (hasProblems). */
export function CopyPromptButton({
  label,
  getPrompt,
  iconOnly = false,
}: {
  /** The accessible name, naming the scope, e.g. "Copy prompt for Skill x from work-laptop on 2026-12-10". */
  label: string;
  /** Builds the prompt; called only on a click. */
  getPrompt: () => string;
  iconOnly?: boolean;
}): ReactNode {
  const [note, setNote] = useState('');
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useEffect(() => () => clearTimeout(timer.current), []);

  async function copy() {
    const copied = await copyToClipboard(getPrompt());
    setNote(copied ? 'Copied.' : FAIL);
    if (iconOnly) {
      // Each click restarts the time the note stays.
      clearTimeout(timer.current);
      timer.current = setTimeout(() => setNote(''), NOTE_MS);
    }
  }

  if (iconOnly) {
    return (
      <span className="relative inline-flex">
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={label}
          title={label}
          onClick={() => void copy()}
        >
          <CopyIcon aria-hidden />
        </Button>
        <span
          aria-live="polite"
          className="absolute top-1/2 right-full z-20 mr-1 w-max max-w-60 -translate-y-1/2 rounded-md bg-foreground px-2 py-1 text-xs text-background empty:hidden"
        >
          {note}
        </span>
      </span>
    );
  }
  return (
    <span className="inline-flex flex-wrap items-center gap-2">
      <Button variant="outline" size="sm" aria-label={label} onClick={() => void copy()}>
        <CopyIcon data-icon="inline-start" aria-hidden />
        Copy prompt
      </Button>
      <span aria-live="polite" className="text-muted-foreground">
        {note}
      </span>
    </span>
  );
}
