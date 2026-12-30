-- Messaging upgrade: threaded replies, edit history markers and per-message reactions.
ALTER TABLE direct_messages ADD COLUMN reply_to_id TEXT REFERENCES direct_messages(id);
ALTER TABLE direct_messages ADD COLUMN edited_at TEXT;
ALTER TABLE direct_messages ADD COLUMN deleted_at TEXT;
CREATE INDEX idx_direct_messages_reply ON direct_messages(reply_to_id);
CREATE TABLE direct_message_reactions (
  message_id TEXT NOT NULL REFERENCES direct_messages(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  emoji TEXT NOT NULL CHECK (emoji IN ('❤️','👍','😂','😮','😢','🔥')),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY(message_id,user_id)
);
CREATE INDEX idx_direct_message_reactions_message ON direct_message_reactions(message_id);
