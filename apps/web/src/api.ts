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
