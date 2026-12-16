-- Add YouTube to OAuth provider constraints while preserving any legacy Reddit records.
CREATE TABLE discovery_provider_accounts_new (
  id TEXT PRIMARY KEY,
  owner_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  provider TEXT NOT NULL CHECK (provider IN ('instagram','facebook','tiktok','x','reddit','youtube')),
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
INSERT INTO discovery_provider_accounts_new
SELECT id,owner_user_id,provider,provider_user_id,account_label,access_token_ciphertext,refresh_token_ciphertext,token_expires_at,scopes,status,connected_at,updated_at
FROM discovery_provider_accounts;
DROP TABLE discovery_provider_accounts;
ALTER TABLE discovery_provider_accounts_new RENAME TO discovery_provider_accounts;
CREATE INDEX idx_discovery_provider_accounts_owner
  ON discovery_provider_accounts(owner_user_id, provider);

CREATE TABLE discovery_oauth_states_new (
  state_hash TEXT PRIMARY KEY,
  owner_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  provider TEXT NOT NULL CHECK (provider IN ('instagram','facebook','tiktok','x','reddit','youtube')),
  code_verifier TEXT,
  redirect_uri TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  return_origin TEXT NOT NULL DEFAULT ''
);
INSERT INTO discovery_oauth_states_new
SELECT state_hash,owner_user_id,provider,code_verifier,redirect_uri,expires_at,created_at,return_origin
FROM discovery_oauth_states;
DROP TABLE discovery_oauth_states;
ALTER TABLE discovery_oauth_states_new RENAME TO discovery_oauth_states;
CREATE INDEX idx_discovery_oauth_states_expiry
  ON discovery_oauth_states(expires_at);
