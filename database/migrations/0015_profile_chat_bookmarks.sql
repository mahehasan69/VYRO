-- Five-feature upgrade: conversation pins, bookmark collections and profile cover themes.
ALTER TABLE profiles ADD COLUMN cover_theme TEXT NOT NULL DEFAULT 'aurora'
  CHECK (cover_theme IN ('aurora','ocean','ember','forest','midnight'));
ALTER TABLE bookmarks ADD COLUMN collection_name TEXT NOT NULL DEFAULT 'Saved';
CREATE INDEX idx_bookmarks_collection ON bookmarks(user_id,collection_name,created_at DESC);
CREATE TABLE conversation_pins (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY(user_id,conversation_id)
);
CREATE INDEX idx_conversation_pins_user ON conversation_pins(user_id,created_at DESC);
