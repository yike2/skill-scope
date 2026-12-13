import { CredentialsForm } from '../../components/credentials-form.tsx';

export default function LoginPage() {
  return <CredentialsForm mode="login" next="/results" />;
}
