-- Per-user, per-action fixed-window rate limits for authenticated social writes.
CREATE TABLE request_rate_limits (
  bucket TEXT PRIMARY KEY,
  window_key INTEGER NOT NULL,
  request_count INTEGER NOT NULL CHECK (request_count > 0)
);
CREATE INDEX idx_request_rate_limits_window ON request_rate_limits(window_key);
