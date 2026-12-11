'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import type { FormEvent } from 'react';
import type { Credentials, ErrorBody } from '../src/api.ts';
import { Button } from './ui/button.tsx';
import { Card, CardContent, CardFooter, CardHeader, CardTitle } from './ui/card.tsx';
import { Input } from './ui/input.tsx';
import { Label } from './ui/label.tsx';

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
export function CredentialsForm({ mode }: { mode: keyof typeof MODES }) {
  const { title, path, other } = MODES[mode];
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
        router.replace('/');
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
    <main className="flex min-h-screen items-center justify-center p-4">
      <Card className="w-full max-w-sm">
        <CardHeader>
          <CardTitle>{title}</CardTitle>
        </CardHeader>
        <form onSubmit={submit}>
          <CardContent className="flex flex-col gap-4">
            <div className="flex flex-col gap-2">
              <Label htmlFor="email">Email</Label>
              <Input id="email" name="email" type="email" autoComplete="email" required />
            </div>
            <div className="flex flex-col gap-2">
              <Label htmlFor="password">Password</Label>
              <Input
                id="password"
                name="password"
                type="password"
                autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
                required
              />
            </div>
            {message && (
              <p role="alert" className="text-sm text-destructive">
                {message}
              </p>
            )}
          </CardContent>
          <CardFooter className="mt-4 flex justify-between">
            <Link href={other.href} className="text-sm underline-offset-4 hover:underline">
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
