-- OAuth-backed provider connections for administrator-controlled discovery.
-- No platform passwords or browser session cookies are stored.
CREATE TABLE IF NOT EXISTS discovery_provider_accounts (
  id TEXT PRIMARY KEY,
  owner_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  provider TEXT NOT NULL CHECK (provider IN ('instagram','facebook','tiktok','x','reddit')),
  provider_user_id TEXT,
  account_label TEXT,
  access_token_ciphertext TEXT NOT NULL,
  refresh_token_ciphertext TEXT,
  token_expires_at TEXT,
  scopes TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'connected' CHECK (status IN ('connected','expired','revoked','error')),
  connected_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(owner_user_id, provider, provider_user_id)
);
CREATE INDEX IF NOT EXISTS idx_discovery_provider_accounts_owner
  ON discovery_provider_accounts(owner_user_id, provider);

CREATE TABLE IF NOT EXISTS discovery_oauth_states (
  state_hash TEXT PRIMARY KEY,
  owner_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  provider TEXT NOT NULL CHECK (provider IN ('instagram','facebook','tiktok','x','reddit')),
  code_verifier TEXT,
  redirect_uri TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_discovery_oauth_states_expiry
  ON discovery_oauth_states(expires_at);
