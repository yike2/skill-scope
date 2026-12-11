'use client';

import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { Button } from '../components/ui/button.tsx';
import type { User } from '../src/api.ts';

// Placeholder until the Evaluation Results pages (#59): the logged-in email and Log out.
export default function HomePage() {
  const router = useRouter();
  const [user, setUser] = useState<User | null>(null);

  useEffect(() => {
    void (async () => {
      try {
        const response = await fetch('/api/auth/me');
        if (!response.ok) {
          router.replace('/login');
          return;
        }
        setUser(((await response.json()) as { user: User }).user);
      } catch {
        router.replace('/login');
      }
    })();
  }, [router]);

  async function logOut() {
    try {
      await fetch('/api/auth/logout', { method: 'POST' });
    } catch {
      // Go to the login page even when the request fails.
    }
    router.replace('/login');
  }

  if (user === null) return null;
  return (
    <main className="flex min-h-screen flex-col items-center justify-center gap-4 p-4">
      <p className="text-sm">Logged in as {user.email}</p>
      <Button variant="outline" onClick={logOut}>
        Log out
      </Button>
    </main>
  );
}
