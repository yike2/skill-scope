import { SearchIcon } from 'lucide-react';
import Link from 'next/link';
import type { ReactNode } from 'react';
import { Button } from './ui/button.tsx';

export const CONTENT = 'mx-auto w-full max-w-5xl px-4 md:px-8';

// Log in and Register without the login cookie; Open Evaluation Results with it.
export function Actions({
  loggedIn,
  size,
}: {
  loggedIn: boolean;
  size: 'sm' | 'default';
}): ReactNode {
  if (loggedIn) {
    return (
      <Button size={size} asChild>
        <Link href="/results">Open Evaluation Results</Link>
      </Button>
    );
  }
  return size === 'sm' ? (
    <>
      <Button variant="ghost" size="sm" asChild>
        <Link href="/login">Log in</Link>
      </Button>
      <Button size="sm" asChild>
        <Link href="/register">Register</Link>
      </Button>
    </>
  ) : (
    <>
      <Button asChild>
        <Link href="/register">Register</Link>
      </Button>
      <Button variant="outline" asChild>
        <Link href="/login">Log in</Link>
      </Button>
    </>
  );
}

// The header of the public pages, the landing page and the docs (web-design skill sections 18
// and 23): the product name as a link to /, an optional nav in the middle, Docs and the actions.
export function SiteHeader({
  loggedIn,
  children,
}: {
  loggedIn: boolean;
  children?: ReactNode;
}): ReactNode {
  return (
    <header className="h-14 border-b">
      <div className={`${CONTENT} flex h-full items-center justify-between gap-2`}>
        <Link
          href="/"
          aria-label="Skill Scope home"
          className="flex shrink-0 items-center gap-2 rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <SearchIcon aria-hidden className="text-primary" />
          <span className="font-mono font-semibold">Skill Scope</span>
        </Link>
        {children}
        <div className="flex items-center gap-2">
          {/* Below sm the footer and the landing page's Quick start link to the docs instead. */}
          <Button variant="ghost" size="sm" className="hidden sm:inline-flex" asChild>
            <Link href="/docs">Docs</Link>
          </Button>
          <Actions loggedIn={loggedIn} size="sm" />
        </div>
      </div>
    </header>
  );
}
