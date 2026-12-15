-- Up Migration

-- The cleanup on create deletes by expires_at (docs/tech/web.md 1.9).
CREATE INDEX authorization_requests_expires_at ON authorization_requests (expires_at);

ALTER TABLE authorization_requests
  ADD CONSTRAINT authorization_requests_status
  CHECK (status IN ('pending', 'authorized', 'denied', 'used'));
