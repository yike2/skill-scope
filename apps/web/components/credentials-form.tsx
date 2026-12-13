'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import type { FormEvent } from 'react';
import type { Credentials, ErrorBody } from '../src/api.ts';
import { RESULTS_PATH } from '../src/safe-next.ts';
import { Button } from './ui/button.tsx';
import { Card, CardContent, CardFooter, CardHeader, CardTitle } from './ui/card.tsx';
import { Field, FieldGroup, FieldLabel } from './ui/field.tsx';
import { Input } from './ui/input.tsx';

const MODES = {
  login: {
    title: 'Log in',
    path: '/api/auth/login',
    other: { href: '/register', text: 'Create an account' },
  },
  register: {
    title: 'Register',
    path: '/api/auth/register',
    other: { href: '/login', text: 'Log in instead' },
  },
};

// Shared by /login and /register. API messages are shown as React text, never as HTML.
// `next` is already checked by safeNext; the switch link keeps it so the user still comes back.
export function CredentialsForm({ mode, next }: { mode: keyof typeof MODES; next: string }) {
  const { title, path, other } = MODES[mode];
  const otherHref =
    next === RESULTS_PATH ? other.href : `${other.href}?next=${encodeURIComponent(next)}`;
  const router = useRouter();
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const credentials: Credentials = {
      email: String(form.get('email') ?? ''),
      password: String(form.get('password') ?? ''),
    };
    setBusy(true);
    setMessage('');
    try {
      const response = await fetch(path, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(credentials),
      });
      if (response.ok) {
        router.replace(next);
        return;
      }
      const body = (await response.json()) as ErrorBody;
      setMessage(body.error.message);
    } catch {
      setMessage('Something went wrong. Try again.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="flex min-h-screen flex-col items-center justify-center gap-4.5 p-4">
      <p className="font-mono font-semibold">Skill Scope</p>
      <Card className="w-full max-w-sm">
        <CardHeader>
          <CardTitle>
            <h1>{title}</h1>
          </CardTitle>
        </CardHeader>
        <form onSubmit={submit}>
          <CardContent>
            <FieldGroup className="gap-4">
              <Field>
                <FieldLabel htmlFor="email">Email</FieldLabel>
                <Input
                  id="email"
                  name="email"
                  type="email"
                  autoComplete="email"
                  spellCheck={false}
                  required
                />
              </Field>
              <Field>
                <FieldLabel htmlFor="password">Password</FieldLabel>
                <Input
                  id="password"
                  name="password"
                  type="password"
                  autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
                  required
                />
              </Field>
              {message && (
                <p role="alert" className="text-sm text-destructive">
                  {message}
                </p>
              )}
            </FieldGroup>
          </CardContent>
          <CardFooter className="mt-4 flex justify-between">
            <Link href={otherHref} className="text-sm underline-offset-4 hover:underline">
              {other.text}
            </Link>
            <Button type="submit" disabled={busy}>
              {title}
            </Button>
          </CardFooter>
        </form>
      </Card>
    </main>
  );
}
