import { CredentialsForm } from '../../components/credentials-form.tsx';

export default function RegisterPage() {
  return <CredentialsForm mode="register" next="/results" />;
}
