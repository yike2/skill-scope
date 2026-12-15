-- Up Migration

CREATE TABLE authorization_requests (
  device_code_hash text PRIMARY KEY,           -- SHA-256 hex of the device code
  user_code        text NOT NULL UNIQUE,       -- XXXX-XXXX
  name             text NOT NULL,              -- the Runtime name, trimmed
  status           text NOT NULL,              -- pending | authorized | denied | used
  user_id          uuid REFERENCES users ON DELETE CASCADE, -- set by Authorize or Deny
  expires_at       timestamptz NOT NULL,
  created_at       timestamptz NOT NULL
);
