'use client';

import { cn } from 'cn';
import { HistoryIcon, ListIcon, LogOutIcon, SearchIcon, ServerIcon } from 'lucide-react';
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

// The app shell of the signed-in pages (web-design skill, rule 7): the sidebar with the product
// name, Evaluation Results, Runtimes and History, the theme switch, the user's email and Log out.
// The email is React text.
export function AppShell({ children }: { children: ReactNode }): ReactNode {
  const router = useRouter();
  const pathname = usePathname();
  const [email, setEmail] = useState('');
  const active = isResultsPage(pathname);
  const runtimesActive = pathname === '/runtimes';
  const historyActive = pathname === '/history';

  useEffect(() => {
    void (async () => {
      try {
        const response = await fetch('/api/auth/me');
        if (!response.ok) return;
        const body = (await response.json()) as { user?: User | null };
        setEmail(body.user?.email ?? '');
      } catch {
        // No email shown; useReport sends a 401 to /login.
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
          <div className="flex items-center gap-2 px-2 py-1.5">
            <SearchIcon aria-hidden className="text-primary" />
            <span className="font-mono font-semibold">Skill Scope</span>
          </div>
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
                <SidebarMenuButton
                  asChild
                  isActive={historyActive}
                  className={cn(!historyActive && 'text-muted-foreground')}
                >
                  <Link href="/history" aria-current={historyActive ? 'page' : undefined}>
                    <HistoryIcon aria-hidden />
                    <span>History</span>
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
          <span className="font-mono font-semibold">Skill Scope</span>
        </header>
        {children}
      </SidebarInset>
    </SidebarProvider>
  );
}
