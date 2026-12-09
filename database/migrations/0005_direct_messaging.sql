-- One-to-one conversations. Both participants are explicit and pair order is canonical.
CREATE TABLE conversations (
  id TEXT PRIMARY KEY,
  user_a TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  user_b TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  CHECK (user_a < user_b),
  UNIQUE(user_a,user_b)
);
CREATE INDEX idx_conversations_a ON conversations(user_a,updated_at DESC);
CREATE INDEX idx_conversations_b ON conversations(user_b,updated_at DESC);

CREATE TABLE direct_messages (
  id TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  sender_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  body TEXT NOT NULL CHECK (length(body) BETWEEN 1 AND 4000),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  read_at TEXT
);
CREATE INDEX idx_direct_messages_conversation ON direct_messages(conversation_id,created_at DESC);
CREATE INDEX idx_direct_messages_unread ON direct_messages(conversation_id,sender_id,read_at);
