import { buildReport } from '@skill-scope/report';
import { cookies } from 'next/headers';
import { LandingPage } from '../components/landing-page.tsx';
import { LOGIN_COOKIE } from '../src/login-check.ts';
import { MOCK_GRADE_OUTPUTS } from '../src/mock/grade-outputs.ts';

// The public landing page. The login cookie is read on the server, by the same presence rule as
// the login check, so the header is right on the first paint.
export default async function LandingRoute() {
  const loggedIn = Boolean((await cookies()).get(LOGIN_COOKIE)?.value);
  return <LandingPage loggedIn={loggedIn} report={buildReport(MOCK_GRADE_OUTPUTS)} />;
}
