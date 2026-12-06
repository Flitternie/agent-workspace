-- Invite codes (the beta's gate) and the computers registered with them.
CREATE TABLE IF NOT EXISTS invites (
  code TEXT PRIMARY KEY,
  note TEXT NOT NULL DEFAULT '',
  max_hosts INTEGER NOT NULL DEFAULT 2,
  expires_at INTEGER,            -- unix ms; NULL: never
  revoked INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS hosts (
  id TEXT PRIMARY KEY,
  invite TEXT NOT NULL REFERENCES invites(code),
  name TEXT NOT NULL DEFAULT '',
  token_hash TEXT NOT NULL,      -- sha-256 of the computer's token (the token itself is never stored)
  revoked INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS hosts_invite ON hosts(invite);
