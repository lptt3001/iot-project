CREATE TABLE IF NOT EXISTS push_subscriptions (
  endpoint TEXT PRIMARY KEY,
  owner TEXT NOT NULL,
  p256dh TEXT NOT NULL,
  auth TEXT NOT NULL,
  enabled_at INTEGER NOT NULL
) STRICT;

CREATE TABLE IF NOT EXISTS push_deliveries (
  event_key TEXT NOT NULL,
  endpoint TEXT NOT NULL REFERENCES push_subscriptions(endpoint) ON DELETE CASCADE,
  title TEXT NOT NULL,
  alert_id TEXT,
  created_at INTEGER NOT NULL,
  next_attempt_at INTEGER NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  claim TEXT,
  sent_at INTEGER,
  failed_at INTEGER,
  PRIMARY KEY(event_key, endpoint)
) STRICT;
CREATE INDEX IF NOT EXISTS push_ready ON push_deliveries(next_attempt_at)
  WHERE sent_at IS NULL AND failed_at IS NULL;

CREATE TABLE IF NOT EXISTS pump_controller (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  seen_at INTEGER NOT NULL
) STRICT;
CREATE TABLE IF NOT EXISTS pump_runs (
  id TEXT PRIMARY KEY,
  mode TEXT NOT NULL CHECK (mode IN ('irrigation','spray')),
  seconds INTEGER NOT NULL CHECK (seconds BETWEEN 1 AND 30),
  requested_by TEXT NOT NULL,
  requested_at INTEGER NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('queued','claimed','running','stopping','completed','stopped','expired')),
  expires_at INTEGER NOT NULL,
  ended_at INTEGER
) STRICT;
CREATE UNIQUE INDEX IF NOT EXISTS pump_one_active ON pump_runs((1))
  WHERE state IN ('queued','claimed','running','stopping');
CREATE INDEX IF NOT EXISTS pump_history ON pump_runs(mode,requested_at DESC);
