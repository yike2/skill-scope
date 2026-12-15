'use client';

import { cn } from 'cn';
import { BookOpenIcon, ListIcon, LogOutIcon, SearchIcon, ServerIcon } from 'lucide-react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import type { CSSProperties, ReactNode } from 'react';
import type { User } from '../src/api.ts';
import { ThemeSwitch } from './theme-switch.tsx';
import { Button } from './ui/button.tsx';
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarHeader,
  SidebarInset,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarProvider,
  SidebarTrigger,
} from './ui/sidebar.tsx';

function isResultsPage(pathname: string): boolean {
  return (
    pathname === '/results' ||
    pathname.startsWith('/skills/') ||
    pathname.startsWith('/subagents/') ||
    pathname === '/rule-files'
  );
}

function ignore(): void {}

// The product name as one link to the landing page (#140), in the sidebar and the mobile top bar.
function HomeLink({ className }: { className: string }): ReactNode {
  return (
    <Link
      href="/"
      aria-label="Skill Scope home"
      className={cn(
        'flex items-center gap-2 rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ring',
        className,
      )}
    >
      <SearchIcon aria-hidden className="text-primary" />
      <span className="font-mono font-semibold">Skill Scope</span>
    </Link>
  );
}

// The app shell of the signed-in pages (web-design skill, rule 7): the sidebar with the product
// name (a link to /), Evaluation Results, Runtimes and Docs, the theme switch, the user's email and Log out.
// The email is React text.
export function AppShell({ children }: { children: ReactNode }): ReactNode {
  const router = useRouter();
  const pathname = usePathname();
  const [email, setEmail] = useState('');
  const active = isResultsPage(pathname);
  const runtimesActive = pathname === '/runtimes';

  useEffect(() => {
    void (async () => {
      try {
        const response = await fetch('/api/auth/me');
        if (!response.ok) return;
        const body = (await response.json()) as { user?: User | null };
        setEmail(body.user?.email ?? '');
      } catch {
        // No email shown; useUploads sends a 401 to /login.
      }
    })();
  }, []);

  async function logOut() {
    try {
      await fetch('/api/auth/logout', { method: 'POST' });
    } catch {
      // Go to the login page even when the request fails.
    }
    router.replace('/login');
  }

  return (
    // Always open from md up: open is fixed, so Ctrl/Cmd+B cannot collapse it.
    <SidebarProvider
      open
      onOpenChange={ignore}
      style={{ '--sidebar-width': '14rem' } as CSSProperties}
    >
      <Sidebar collapsible="offcanvas">
        <SidebarHeader>
          <HomeLink className="px-2 py-1.5" />
        </SidebarHeader>
        <SidebarContent>
          <SidebarGroup>
            <SidebarMenu>
              <SidebarMenuItem>
                <SidebarMenuButton
                  asChild
                  isActive={active}
                  className={cn(!active && 'text-muted-foreground')}
                >
                  <Link href="/results" aria-current={active ? 'page' : undefined}>
                    <ListIcon aria-hidden />
                    <span>Evaluation Results</span>
                  </Link>
                </SidebarMenuButton>
              </SidebarMenuItem>
              <SidebarMenuItem>
                <SidebarMenuButton
                  asChild
                  isActive={runtimesActive}
                  className={cn(!runtimesActive && 'text-muted-foreground')}
                >
                  <Link href="/runtimes" aria-current={runtimesActive ? 'page' : undefined}>
                    <ServerIcon aria-hidden />
                    <span>Runtimes</span>
                  </Link>
                </SidebarMenuButton>
              </SidebarMenuItem>
              <SidebarMenuItem>
                <SidebarMenuButton asChild className="text-muted-foreground">
                  <Link href="/docs">
                    <BookOpenIcon aria-hidden />
                    <span>Docs</span>
                  </Link>
                </SidebarMenuButton>
              </SidebarMenuItem>
            </SidebarMenu>
          </SidebarGroup>
        </SidebarContent>
        <SidebarFooter className="gap-3">
          <ThemeSwitch />
          <div className="flex items-center gap-2 pl-2">
            <span className="min-w-0 flex-1 truncate text-xs text-sidebar-foreground">{email}</span>
            <Button variant="ghost" size="icon-sm" aria-label="Log out" onClick={logOut}>
              <LogOutIcon aria-hidden />
            </Button>
          </div>
        </SidebarFooter>
      </Sidebar>
      <SidebarInset>
        <header className="flex items-center gap-2 border-b px-4 py-2 md:hidden">
          <SidebarTrigger />
          <HomeLink className="px-1" />
        </header>
        {children}
      </SidebarInset>
    </SidebarProvider>
  );
}
