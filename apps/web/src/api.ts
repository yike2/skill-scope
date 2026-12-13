export interface Credentials {
  email: string;
  password: string;
}

export interface User {
  id: string;
  email: string;
  createdAt: string;
}

export interface ErrorBody {
  error: { code: string; message: string };
}

export type AuthorizationStatus = 'pending' | 'authorized' | 'denied' | 'expired' | 'used';

/** What the page sees: never the device code or a token. */
export interface Authorization {
  userCode: string; // XXXX-XXXX
  name: string; // the Runtime name the CLI sent
  status: AuthorizationStatus;
  expiresAt: string;
}

export interface NewAuthorization {
  deviceCode: string;
  userCode: string;
  verificationUri: string; // <origin>/authorize
  verificationUriComplete: string; // <origin>/authorize?code=<userCode>
  expiresIn: number; // seconds, 600
  interval: number; // seconds, 5
}

export type TokenPoll =
  | { status: 'pending' | 'denied' | 'expired' | 'used' }
  | { status: 'authorized'; token: string; email: string }; // email of the account that authorized it
