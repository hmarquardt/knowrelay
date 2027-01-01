-- KnowRelay D1 initial schema: users (keyed by stable Google `sub`), atomic micro-USD budgets,
-- configurable concurrency caps, reservations/settlement, usage ledger, private/public user
-- packages, synced learning progress, and one-time OAuth PKCE/state/nonce records.

PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS users (
  google_sub TEXT PRIMARY KEY,
  email TEXT NOT NULL,
  name TEXT NOT NULL,
  picture_url TEXT,
  is_owner INTEGER NOT NULL DEFAULT 0,
  credit_limit_micros INTEGER NOT NULL DEFAULT 1000000,
  spent_micros INTEGER NOT NULL DEFAULT 0,
  reserved_micros INTEGER NOT NULL DEFAULT 0,
  created_at_ms INTEGER NOT NULL,
  last_login_at_ms INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS budget_pool (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  pool_limit_micros INTEGER NOT NULL DEFAULT 20000000,
  spent_micros INTEGER NOT NULL DEFAULT 0,
  reserved_micros INTEGER NOT NULL DEFAULT 0,
  default_user_credit_micros INTEGER NOT NULL DEFAULT 1000000,
  max_global_concurrent_live INTEGER NOT NULL DEFAULT 10,
  max_user_concurrent_live INTEGER NOT NULL DEFAULT 1,
  live_session_duration_s INTEGER NOT NULL DEFAULT 300,
  updated_at_ms INTEGER NOT NULL
);

INSERT OR IGNORE INTO budget_pool (
  id, pool_limit_micros, spent_micros, reserved_micros,
  default_user_credit_micros, max_global_concurrent_live,
  max_user_concurrent_live, live_session_duration_s, updated_at_ms
) VALUES (
  1, 20000000, 0, 0, 1000000, 10, 1, 300, CAST(strftime('%s','now') AS INTEGER) * 1000
);

CREATE TABLE IF NOT EXISTS reservations (
  reservation_id TEXT PRIMARY KEY,
  google_sub TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('live', 'ingest')),
  model_id TEXT NOT NULL,
  package_id TEXT,
  action_id TEXT,
  interaction_id TEXT,
  reserved_micros INTEGER NOT NULL,
  actual_micros INTEGER,
  status TEXT NOT NULL CHECK (status IN ('active', 'settled', 'released', 'expired')),
  created_at_ms INTEGER NOT NULL,
  expires_at_ms INTEGER NOT NULL,
  settled_at_ms INTEGER,
  note TEXT,
  FOREIGN KEY (google_sub) REFERENCES users(google_sub)
);

CREATE INDEX IF NOT EXISTS idx_reservations_status_kind_exp
  ON reservations (status, kind, expires_at_ms);

CREATE INDEX IF NOT EXISTS idx_reservations_user_status_kind
  ON reservations (google_sub, status, kind);

CREATE TABLE IF NOT EXISTS usage_ledger (
  entry_id TEXT PRIMARY KEY,
  reservation_id TEXT,
  google_sub TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('live', 'ingest', 'admin_adjust')),
  model_id TEXT NOT NULL,
  input_tokens INTEGER NOT NULL DEFAULT 0,
  output_tokens INTEGER NOT NULL DEFAULT 0,
  thinking_tokens INTEGER NOT NULL DEFAULT 0,
  cost_micros INTEGER NOT NULL,
  created_at_ms INTEGER NOT NULL,
  note TEXT
);

CREATE INDEX IF NOT EXISTS idx_usage_ledger_user_time
  ON usage_ledger (google_sub, created_at_ms DESC);

CREATE TABLE IF NOT EXISTS user_packages (
  package_id TEXT PRIMARY KEY,
  owner_sub TEXT NOT NULL,
  media_id TEXT NOT NULL,
  file_ext TEXT NOT NULL CHECK (file_ext IN ('webm', 'mp4')),
  mime_type TEXT NOT NULL,
  visibility TEXT NOT NULL CHECK (visibility IN ('private', 'public')) DEFAULT 'private',
  title TEXT NOT NULL,
  description TEXT NOT NULL,
  creator TEXT NOT NULL,
  license_id TEXT NOT NULL,
  license_url TEXT NOT NULL,
  attribution_confirmed INTEGER NOT NULL DEFAULT 0,
  r2_view_key TEXT NOT NULL,
  r2_package_key TEXT NOT NULL,
  r2_media_key TEXT NOT NULL,
  entry_json TEXT NOT NULL,
  created_at_ms INTEGER NOT NULL,
  updated_at_ms INTEGER NOT NULL,
  published_at_ms INTEGER,
  FOREIGN KEY (owner_sub) REFERENCES users(google_sub)
);

CREATE INDEX IF NOT EXISTS idx_user_packages_owner_vis
  ON user_packages (owner_sub, visibility);

CREATE INDEX IF NOT EXISTS idx_user_packages_vis
  ON user_packages (visibility, updated_at_ms DESC);

CREATE INDEX IF NOT EXISTS idx_user_packages_media
  ON user_packages (media_id);

CREATE TABLE IF NOT EXISTS user_progress (
  google_sub TEXT NOT NULL,
  package_id TEXT NOT NULL,
  progress_json TEXT NOT NULL,
  updated_at_ms INTEGER NOT NULL,
  PRIMARY KEY (google_sub, package_id),
  FOREIGN KEY (google_sub) REFERENCES users(google_sub)
);

CREATE TABLE IF NOT EXISTS oauth_states (
  state TEXT PRIMARY KEY,
  nonce TEXT NOT NULL,
  code_verifier TEXT NOT NULL,
  return_to TEXT NOT NULL,
  created_at_ms INTEGER NOT NULL,
  expires_at_ms INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_oauth_states_exp ON oauth_states (expires_at_ms);
