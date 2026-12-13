import { CredentialsForm } from '../../components/credentials-form.tsx';
import { safeNext } from '../../src/safe-next.ts';

// next is read on the server, so the form needs no useSearchParams (docs/tech/web.md 1.2).
export default async function RegisterPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { next } = await searchParams;
  return <CredentialsForm mode="register" next={safeNext(next)} />;
}
