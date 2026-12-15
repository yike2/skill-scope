'use client';

import {
  ArrowDownToLineIcon,
  ArrowUpToLineIcon,
  ChevronsDownUpIcon,
  ChevronsUpDownIcon,
} from 'lucide-react';
import type { MouseEvent, ReactNode } from 'react';
import { Button } from './ui/button.tsx';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from './ui/tooltip.tsx';

// The results page's floating Expand all, Collapse all, Scroll to top and Scroll to bottom buttons.
// It acts on the details elements of its parent element: the page wrapper around the tree.
export function ResultsNav(): ReactNode {
  function setOpen(event: MouseEvent<HTMLElement>, open: boolean): void {
    const group = event.currentTarget.closest('[role="group"]');
    const details = group?.parentElement?.querySelectorAll('details') ?? [];
    for (const d of details) d.open = open;
  }

  function scroll(top: number): void {
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    window.scrollTo({ top, behavior: reduced ? 'auto' : 'smooth' });
  }

  const buttons = [
    {
      name: 'Expand all',
      Icon: ChevronsUpDownIcon,
      onClick: (e: MouseEvent<HTMLElement>) => setOpen(e, true),
    },
    {
      name: 'Collapse all',
      Icon: ChevronsDownUpIcon,
      onClick: (e: MouseEvent<HTMLElement>) => setOpen(e, false),
    },
    { name: 'Scroll to top', Icon: ArrowUpToLineIcon, onClick: () => scroll(0) },
    {
      name: 'Scroll to bottom',
      Icon: ArrowDownToLineIcon,
      onClick: () => scroll(document.documentElement.scrollHeight),
    },
  ];

  return (
    <TooltipProvider>
      <div
        role="group"
        aria-label="Results controls"
        className="sticky bottom-4 z-20 flex w-fit gap-1 self-start rounded-lg border bg-card p-1"
      >
        {buttons.map(({ name, Icon, onClick }) => (
          <Tooltip key={name}>
            <TooltipTrigger asChild>
              <Button type="button" variant="ghost" size="icon" aria-label={name} onClick={onClick}>
                <Icon aria-hidden />
              </Button>
            </TooltipTrigger>
            <TooltipContent side="top">{name}</TooltipContent>
          </Tooltip>
        ))}
      </div>
    </TooltipProvider>
  );
}
