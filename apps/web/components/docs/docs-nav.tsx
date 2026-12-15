'use client';

import { cn } from 'cn';
import { ChevronLeftIcon, ChevronRightIcon } from 'lucide-react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import type { ReactNode } from 'react';
import { DOCS_PAGES, docsHref } from '../../src/docs-pages.ts';
import type { DocsPage } from '../../src/docs-pages.ts';

function currentIndex(pathname: string): number {
  const path = pathname.length > 1 ? pathname.replace(/\/$/, '') : pathname;
  return DOCS_PAGES.findIndex((page) => docsHref(page) === path);
}

function TocLinks(): ReactNode {
  const current = currentIndex(usePathname());
  return (
    <ul className="flex flex-col gap-0.5">
      {DOCS_PAGES.map((page, i) => (
        <li key={page.slug}>
          <Link
            href={docsHref(page)}
            aria-current={i === current ? 'page' : undefined}
            className={cn(
              'block rounded-md px-2 py-1.5 transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring',
              i === current
                ? 'bg-accent font-medium text-foreground'
                : 'text-muted-foreground hover:text-foreground',
            )}
          >
            {page.title}
          </Link>
        </li>
      ))}
    </ul>
  );
}

// The left table of contents (web-design skill section 23): a sticky list from md up, a
// collapsed native details menu below md. Only one of the two is displayed at a time.
export function DocsToc(): ReactNode {
  const pathname = usePathname();
  const page = DOCS_PAGES[currentIndex(pathname)];
  return (
    <>
      {/* Keyed by the path, so the menu is closed again after a page is picked. */}
      <details key={pathname} className="rounded-lg border bg-card md:hidden">
        <summary className="cursor-pointer px-3 py-2 text-sm font-medium">
          Docs pages{page === undefined ? '' : `: ${page.title}`}
        </summary>
        <nav aria-label="Docs" className="border-t p-2 text-sm">
          <TocLinks />
        </nav>
      </details>
      <nav aria-label="Docs" className="sticky top-6 hidden text-sm md:block">
        <TocLinks />
      </nav>
    </>
  );
}

function PagerLink({ page, direction }: { page: DocsPage; direction: 'Previous' | 'Next' }) {
  const next = direction === 'Next';
  return (
    <Link
      href={docsHref(page)}
      className={cn(
        'group flex flex-1 flex-col gap-0.5 rounded-lg border bg-card p-3 transition-colors outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring',
        next && 'items-end text-right',
      )}
    >
      <span className="text-xs text-muted-foreground">{direction}</span>
      <span className="flex items-center gap-1 font-medium">
        {!next && <ChevronLeftIcon aria-hidden className="size-4" />}
        {page.title}
        {next && <ChevronRightIcon aria-hidden className="size-4" />}
      </span>
    </Link>
  );
}

// Previous and next page at the end of each docs page.
export function DocsPager(): ReactNode {
  const current = currentIndex(usePathname());
  if (current < 0) return null;
  const previous = DOCS_PAGES[current - 1];
  const next = DOCS_PAGES[current + 1];
  return (
    <nav
      aria-label="Previous and next page"
      className="flex flex-col gap-3 border-t pt-6 sm:flex-row"
    >
      {previous !== undefined && <PagerLink page={previous} direction="Previous" />}
      {next !== undefined && <PagerLink page={next} direction="Next" />}
    </nav>
  );
}
