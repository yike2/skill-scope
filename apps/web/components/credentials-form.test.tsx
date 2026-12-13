// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Mock } from 'vitest';
import { CredentialsForm } from './credentials-form.tsx';

const navigation = vi.hoisted(() => ({
  router: { replace: (() => {}) as (url: string) => void },
}));

vi.mock('next/navigation', () => ({
  useRouter: () => navigation.router,
}));

const AUTHORIZE_NEXT = '/authorize?code=WDJB-MJHT';
const USER = {
  id: '6f1c2a4e-8b3d-4c7a-9e21-0d5b7f3a1c01',
  email: 'full@example.com',
  createdAt: '2026-12-01T00:00:00.000Z',
};

let replace: Mock<(url: string) => void>;
let fetchMock: Mock<typeof fetch>;

function answer(status: number, body: unknown): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: () => Promise.resolve(body),
  } as Response;
}

function urlOf(input: Parameters<typeof fetch>[0]): string {
  if (typeof input === 'string') return input;
  return input instanceof URL ? input.pathname : input.url;
}

function answerWith(status: number, body: unknown): void {
  fetchMock = vi.fn<typeof fetch>(() => Promise.resolve(answer(status, body)));
  vi.stubGlobal('fetch', fetchMock);
}

beforeEach(() => {
  replace = vi.fn<(url: string) => void>();
  navigation.router = { replace };
  answerWith(200, { user: USER });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

/** Fills Email and Password and presses the submit button of the mode. */
function submit(mode: 'login' | 'register'): void {
  fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'full@example.com' } });
  fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'valid-password' } });
  fireEvent.click(screen.getByRole('button', { name: mode === 'login' ? 'Log in' : 'Register' }));
}

describe('CredentialsForm', () => {
  it('FORM-01: login success goes to next', async () => {
    render(<CredentialsForm mode="login" next={AUTHORIZE_NEXT} />);
    submit('login');
    await waitFor(() => {
      expect(replace).toHaveBeenCalledTimes(1);
    });
    expect(replace).toHaveBeenCalledWith(AUTHORIZE_NEXT);
  });

  it('FORM-02: login success with next=/results goes to /results', async () => {
    render(<CredentialsForm mode="login" next="/results" />);
    submit('login');
    await waitFor(() => {
      expect(replace).toHaveBeenCalledTimes(1);
    });
    expect(replace).toHaveBeenCalledWith('/results');
    expect(replace).not.toHaveBeenCalledWith('/');
  });

  it('FORM-03: register success goes to next', async () => {
    answerWith(201, { user: USER });
    render(<CredentialsForm mode="register" next={AUTHORIZE_NEXT} />);
    submit('register');
    await waitFor(() => {
      expect(replace).toHaveBeenCalledTimes(1);
    });
    expect(replace).toHaveBeenCalledWith(AUTHORIZE_NEXT);
    expect(fetchMock.mock.calls.map(([input]) => urlOf(input))).toEqual(['/api/auth/register']);
  });

  it('FORM-04: a failed login shows the message as text and does not navigate', async () => {
    const message = '<b>Wrong</b> email or password';
    answerWith(401, { error: { code: 'unauthorized', message } });
    render(<CredentialsForm mode="login" next={AUTHORIZE_NEXT} />);
    submit('login');
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toBe(message);
    expect(alert.querySelector('b')).toBeNull();
    expect(replace).not.toHaveBeenCalled();
  });

  it('FORM-05: the switch link keeps next unless it is /results', () => {
    const cases: ['login' | 'register', string, string, string][] = [
      ['login', '/results', 'Create an account', '/register'],
      [
        'login',
        AUTHORIZE_NEXT,
        'Create an account',
        '/register?next=%2Fauthorize%3Fcode%3DWDJB-MJHT',
      ],
      ['register', '/results', 'Log in instead', '/login'],
      ['register', AUTHORIZE_NEXT, 'Log in instead', '/login?next=%2Fauthorize%3Fcode%3DWDJB-MJHT'],
    ];
    for (const [mode, next, text, href] of cases) {
      render(<CredentialsForm mode={mode} next={next} />);
      expect(screen.getByRole('link', { name: text }).getAttribute('href'), `${mode} ${next}`).toBe(
        href,
      );
      cleanup();
    }
  });
});
