import Link from 'next/link';
import type { ReactNode } from 'react';

// The building blocks of a docs page (web-design skill section 23). Server components.

export function DocsArticle({
  title,
  lede,
  children,
}: {
  title: string;
  lede: ReactNode;
  children: ReactNode;
}): ReactNode {
  return (
    <article className="flex min-w-0 flex-col gap-8">
      <div className="flex flex-col gap-2">
        <h1 className="text-2xl font-semibold tracking-tight">{title}</h1>
        <p className="text-base text-muted-foreground">{lede}</p>
      </div>
      {children}
    </article>
  );
}

export function DocsSection({
  title,
  id,
  children,
}: {
  title: string;
  id?: string;
  children: ReactNode;
}): ReactNode {
  return (
    <section id={id} className="flex min-w-0 scroll-mt-6 flex-col gap-3 leading-relaxed">
      <h2 className="text-lg font-semibold">{title}</h2>
      {children}
    </section>
  );
}

/** A command, option or path named inside a sentence. */
export function Code({ children }: { children: ReactNode }): ReactNode {
  return (
    <code className="rounded-sm bg-quote-bg px-1 py-0.5 font-mono text-xs wrap-anywhere">
      {children}
    </code>
  );
}

export function DocLink({ href, children }: { href: string; children: ReactNode }): ReactNode {
  return (
    <Link href={href} className="underline underline-offset-4 hover:text-primary">
      {children}
    </Link>
  );
}

export function ExternalLink({
  href,
  children,
}: {
  href: string;
  children: ReactNode;
}): ReactNode {
  return (
    <a href={href} rel="noreferrer" className="underline underline-offset-4 hover:text-primary">
      {children}
    </a>
  );
}

export function Bullets({ children }: { children: ReactNode }): ReactNode {
  return <ul className="flex list-disc flex-col gap-1.5 pl-5 marker:text-faint">{children}</ul>;
}

export function Steps({ children }: { children: ReactNode }): ReactNode {
  return (
    <ol className="flex list-decimal flex-col gap-1.5 pl-5 marker:text-muted-foreground">
      {children}
    </ol>
  );
}

/** A two-column table of terms and their meanings, in the frame of the grouped tables; below md
 * each row stacks the term over its meaning, so nothing scrolls sideways at 390 px. */
export function TermTable({
  head,
  rows,
}: {
  head: [string, string];
  rows: [ReactNode, ReactNode][];
}): ReactNode {
  return (
    <div className="rounded-lg border bg-card">
      <table className="block w-full text-left text-sm md:table">
        <thead className="sr-only md:not-sr-only md:table-header-group">
          <tr className="md:h-9 md:border-b">
            {head.map((h) => (
              <th
                key={h}
                scope="col"
                className="px-4 text-xs font-normal tracking-[0.08em] text-muted-foreground uppercase"
              >
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="block md:table-row-group">
          {rows.map(([term, meaning], i) => (
            <tr
              key={i}
              className="block border-b border-row-border py-2.5 last:border-b-0 md:table-row md:py-0"
            >
              <td className="block px-4 align-top md:table-cell md:py-2.5 md:whitespace-nowrap">
                {term}
              </td>
              <td className="block px-4 pt-1 align-top md:table-cell md:py-2.5">{meaning}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
