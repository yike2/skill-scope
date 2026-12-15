'use client';

import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import type { FormEvent, ReactNode } from 'react';
import type { Authorization } from '../src/api.ts';
import { cn } from 'cn';
import { normaliseUserCode } from '../src/user-code.ts';
import { Button } from './ui/button.tsx';
import { Card, CardContent, CardHeader, CardTitle } from './ui/card.tsx';
import { Field, FieldGroup, FieldLabel } from './ui/field.tsx';
import { Input } from './ui/input.tsx';
import { Skeleton } from './ui/skeleton.tsx';

type View =
  | { kind: 'enter' | 'malformed' | 'loading' | 'unknown' | 'error' }
  | { kind: 'loaded'; authorization: Authorization };

const MESSAGES = {
  authorized: 'Authorized. Return to your terminal.',
  denied: 'Denied. Nothing was connected.',
  expired: 'This request expired. Start again in your terminal.',
  used: 'This request was already used.',
};

// One call to the authorization API: the view it leads to, or 'login' for a 401.
async function call(path: string, init?: RequestInit): Promise<View | 'login'> {
  try {
    const response = await fetch(path, init);
    if (response.status === 401) return 'login';
    if (response.status === 404) return { kind: 'unknown' };
    if (!response.ok) return { kind: 'error' };
    const { authorization } = (await response.json()) as { authorization: Authorization };
    return { kind: 'loaded', authorization };
  } catch {
    return { kind: 'error' };
  }
}

function initialView(code: string | null, userCode: string | null): View {
  if (code === null) return { kind: 'enter' };
  return userCode === null ? { kind: 'malformed' } : { kind: 'loading' };
}

// The card of the /authorize page: enter a user code, then Authorize or Deny the request.
// The page keys it by the code, so a new code starts it again. The name is React text.
export function AuthorizeCard({ code }: { code: string | null }): ReactNode {
  const router = useRouter();
  const userCode = code === null ? null : normaliseUserCode(code);
  const [view, setView] = useState<View>(() => initialView(code, userCode));
  const [busy, setBusy] = useState(false);
  const path = `/api/authorizations/${encodeURIComponent(userCode ?? '')}`;
  const loginUrl = `/login?next=${encodeURIComponent(`/authorize?code=${userCode ?? ''}`)}`;

  useEffect(() => {
    if (userCode === null) return;
    void (async () => {
      const outcome = await call(path);
      if (outcome === 'login') router.replace(loginUrl);
      else setView(outcome);
    })();
  }, [userCode, path, loginUrl, router]);

  async function decide(action: 'authorize' | 'deny') {
    setBusy(true);
    const outcome = await call(`${path}/${action}`, { method: 'POST' });
    setBusy(false);
    if (outcome === 'login') router.replace(loginUrl);
    else setView(outcome);
  }

  function enter(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const typed = normaliseUserCode(String(new FormData(event.currentTarget).get('code') ?? ''));
    if (typed === null) setView({ kind: 'malformed' });
    else router.replace(`/authorize?code=${encodeURIComponent(typed)}`);
  }

  let body: ReactNode;
  if (view.kind === 'loading') {
    // Skeleton lines in place of the request while it loads (web-design section 13).
    body = (
      <div aria-hidden className="flex flex-col gap-3">
        <Skeleton className="h-4 w-3/4" />
        <Skeleton className="h-4 w-1/2" />
        <Skeleton className="h-4 w-full" />
      </div>
    );
  } else if (view.kind === 'error') {
    body = (
      <p role="alert" className="text-destructive">
        Something went wrong. Try again.
      </p>
    );
  } else if (view.kind === 'loaded' && view.authorization.status === 'pending') {
    const { name, userCode: shown } = view.authorization;
    body = (
      <>
        <dl className="grid grid-cols-[auto_minmax(0,1fr)] items-baseline gap-x-4 gap-y-2">
          <dt className="text-xs text-muted-foreground">Runtime name</dt>
          <dd className="break-all">{name}</dd>
          <dt className="text-xs text-muted-foreground">Code</dt>
          <dd className="font-mono">{shown}</dd>
        </dl>
        <p className="text-muted-foreground">
          Authorize only a request you just started in your terminal, and check that it shows the
          same code.
        </p>
        <div className="flex gap-3">
          <Button disabled={busy} onClick={() => void decide('authorize')}>
            Authorize
          </Button>
          <Button variant="outline" disabled={busy} onClick={() => void decide('deny')}>
            Deny
          </Button>
        </div>
      </>
    );
  } else if (view.kind === 'loaded') {
    body = <p>{MESSAGES[view.authorization.status as keyof typeof MESSAGES]}</p>;
  } else {
    body = (
      <>
        {view.kind === 'malformed' && (
          <p role="alert" className="text-destructive">
            This code is not valid. Codes look like WDJB-MJHT.
          </p>
        )}
        {view.kind === 'unknown' && (
          <p>No request has this code. Check the code in your terminal.</p>
        )}
        <form onSubmit={enter} className="flex flex-col gap-4">
          <FieldGroup className="gap-4">
            <Field>
              <FieldLabel htmlFor="code">Code</FieldLabel>
              <Input
                id="code"
                name="code"
                autoComplete="off"
                spellCheck={false}
                autoCapitalize="characters"
              />
            </Field>
          </FieldGroup>
          <Button type="submit" className="self-end">
            Continue
          </Button>
        </form>
      </>
    );
  }

  return (
    <main className="flex min-h-screen flex-col items-center justify-center gap-4.5 p-4">
      <p className="font-mono font-semibold">Skill Scope</p>
      <Card className="w-full max-w-sm">
        <CardHeader>
          <CardTitle>
            <h1>Authorize a Runtime</h1>
          </CardTitle>
        </CardHeader>
        <CardContent
          className={cn('flex flex-col gap-4', view.kind !== 'loading' && 'animate-fade-in')}
        >
          {body}
        </CardContent>
      </Card>
    </main>
  );
}
