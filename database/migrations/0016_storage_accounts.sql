CREATE TABLE IF NOT EXISTS storage_accounts (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  provider TEXT NOT NULL CHECK (provider = 'huggingface'),
  label TEXT NOT NULL,
  namespace TEXT NOT NULL,
  bucket TEXT NOT NULL,
  access_key_ciphertext TEXT NOT NULL,
  secret_key_ciphertext TEXT NOT NULL,
  is_default INTEGER NOT NULL DEFAULT 0 CHECK (is_default IN (0,1)),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(user_id, provider, namespace, bucket)
);

CREATE INDEX IF NOT EXISTS idx_storage_accounts_user
  ON storage_accounts(user_id, created_at);

CREATE UNIQUE INDEX IF NOT EXISTS idx_storage_accounts_one_default
  ON storage_accounts(user_id) WHERE is_default = 1;
