-- Up Migration

-- Revoking sets revoked_at and replaces token_hash, and keeps the row, so the outputs it uploaded keep their Runtime (docs/tech/web.md 1.3).
ALTER TABLE runtimes ADD COLUMN revoked_at timestamptz;

-- The Runtimes that are not revoked: the default for every query (docs/tech/web.md 1.9).
CREATE VIEW active_runtimes AS SELECT * FROM runtimes WHERE revoked_at IS NULL;
