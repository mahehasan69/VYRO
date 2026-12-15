CREATE TABLE IF NOT EXISTS discovery_scan_sources (
  id TEXT PRIMARY KEY,
  category TEXT NOT NULL,
  query TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1,
  last_run_at TEXT,
  last_error TEXT
);
CREATE TABLE IF NOT EXISTS discovery_scan_state (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  next_index INTEGER NOT NULL DEFAULT 0,
  last_run_at TEXT,
  last_result TEXT,
  last_error TEXT
);
INSERT OR IGNORE INTO discovery_scan_state (id,next_index) VALUES (1,0);
INSERT OR IGNORE INTO discovery_scan_sources (id,category,query) VALUES
 ('technology','Technology','technology OR gadgets OR software'),
 ('gaming','Gaming','gaming OR videogames OR esports'),
 ('entertainment','Entertainment','movies OR television OR streaming'),
 ('memes','Memes','memes OR funny'),
 ('sports','Sports','sports OR football OR cricket OR basketball'),
 ('news','News','world news OR current events'),
 ('music','Music','music OR new album OR live music'),
 ('fashion','Fashion','fashion OR streetwear OR style'),
 ('food','Food','food OR recipes OR cooking'),
 ('travel','Travel','travel OR destinations OR backpacking'),
 ('education','Education','education OR learning OR study'),
 ('science','Science','science OR space OR research'),
 ('business','Business','business OR startups OR entrepreneurship'),
 ('art','Art','art OR illustration OR photography'),
 ('lifestyle','Lifestyle','lifestyle OR fitness OR wellness'),
 ('community','Community','community OR discussion OR questions');
CREATE INDEX IF NOT EXISTS idx_discovery_scan_sources_enabled ON discovery_scan_sources(enabled,id);
