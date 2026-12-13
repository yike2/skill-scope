import { AuthorizeCard } from '../../components/authorize-card.tsx';

// Needs login (the proxy sends a logged-out visit to /login?next=…). The card is keyed by the code,
// so typing a new code starts it again.
export default async function AuthorizePage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { code } = await searchParams;
  const value = typeof code === 'string' && code !== '' ? code : null;
  return <AuthorizeCard key={value ?? ''} code={value} />;
}
