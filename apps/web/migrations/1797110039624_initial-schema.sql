-- Up Migration

CREATE TABLE users (
  id            uuid PRIMARY KEY,
  email         text NOT NULL UNIQUE,        -- lower case
  password_hash text NOT NULL,
  created_at    timestamptz NOT NULL
);

CREATE TABLE runtimes (
  id             uuid PRIMARY KEY,
  user_id        uuid NOT NULL REFERENCES users ON DELETE CASCADE,
  name           text NOT NULL,
  token_hash     text NOT NULL UNIQUE,       -- SHA-256 hex of the token
  created_at     timestamptz NOT NULL,
  last_upload_at timestamptz
);

CREATE TABLE grading_requests (
  id          uuid PRIMARY KEY,
  user_id     uuid NOT NULL REFERENCES users ON DELETE CASCADE,
  runtime_id  uuid REFERENCES runtimes ON DELETE SET NULL,
  status      text NOT NULL,               -- waiting | running | done | failed
  options     jsonb NOT NULL,
  counts      jsonb,
  error       text,
  created_at  timestamptz NOT NULL,
  finished_at timestamptz
);

CREATE UNIQUE INDEX one_open_request_per_runtime
  ON grading_requests (runtime_id) WHERE status IN ('waiting', 'running');

CREATE TABLE grade_outputs (
  user_id     uuid NOT NULL REFERENCES users ON DELETE CASCADE,
  session_id  text NOT NULL,
  runtime_id  uuid REFERENCES runtimes ON DELETE SET NULL,
  output      jsonb NOT NULL,              -- the GradeOutput as uploaded
  uploaded_at timestamptz NOT NULL,
  PRIMARY KEY (user_id, session_id)
);
