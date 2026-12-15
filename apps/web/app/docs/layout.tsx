import { cookies } from 'next/headers';
import type { ReactNode } from 'react';
import { DocsPager, DocsToc } from '../../components/docs/docs-nav.tsx';
import { CONTENT, SiteHeader } from '../../components/site-header.tsx';
import { LOGIN_COOKIE } from '../../src/login-check.ts';

// The public docs pages (#141): the landing page's header, a left table of contents and the page.
// The login cookie only picks the header's actions, by the login check's presence rule.
export default async function DocsLayout({ children }: { children: ReactNode }) {
  const loggedIn = Boolean((await cookies()).get(LOGIN_COOKIE)?.value);
  return (
    <div className="flex min-h-screen flex-col">
      <SiteHeader loggedIn={loggedIn} />
      <div
        className={`${CONTENT} grid flex-1 gap-6 py-6 md:grid-cols-[12rem_minmax(0,1fr)] md:gap-10 md:py-10`}
      >
        <aside className="min-w-0">
          <DocsToc />
        </aside>
        <main className="flex max-w-3xl min-w-0 flex-col gap-10">
          {children}
          <DocsPager />
        </main>
      </div>
    </div>
  );
}
