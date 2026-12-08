-- OTP attempt tracking. Codes remain one-time, purpose-scoped and short-lived.
ALTER TABLE auth_tokens ADD COLUMN attempt_count INTEGER NOT NULL DEFAULT 0 CHECK (attempt_count >= 0 AND attempt_count <= 5);
