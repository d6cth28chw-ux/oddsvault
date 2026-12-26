-- OddsVault Cloudflare D1 schema (free plan, no card).
-- Adapter also CREATE TABLE IF NOT EXISTS on first use, so running
-- this in the D1 console is optional belt-and-braces.
CREATE TABLE IF NOT EXISTS ov_docs (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS ov_claims (
  key TEXT PRIMARY KEY,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS ov_push_subs (
  key TEXT PRIMARY KEY,
  sub TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);
