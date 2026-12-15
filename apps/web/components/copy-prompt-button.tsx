'use client';

import type { ReactNode } from 'react';

/** A Copy prompt button and its note (web-design section 20); nothing when the prompt is ''. */
export function CopyPromptButton(props: {
  /** The accessible name, naming the scope, e.g. "Copy prompt for Skill x from work-laptop on 2026-12-10". */
  label: string;
  prompt: string;
  iconOnly?: boolean;
}): ReactNode {
  void props;
  throw new Error('not implemented');
}
