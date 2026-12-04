CREATE TABLE IF NOT EXISTS mobile_push_devices (
  id TEXT PRIMARY KEY,
  installation_id TEXT NOT NULL UNIQUE,
  owner TEXT NOT NULL,
  fid TEXT NOT NULL UNIQUE,
  enabled_at INTEGER NOT NULL,
  test_at INTEGER
);

CREATE TABLE IF NOT EXISTS mobile_push_deliveries (
  device_id TEXT NOT NULL REFERENCES mobile_push_devices(id) ON DELETE CASCADE,
  alert_id TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  next_attempt_at INTEGER NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  claim TEXT,
  completed_at INTEGER,
  PRIMARY KEY (device_id, alert_id)
);

CREATE INDEX IF NOT EXISTS mobile_push_due ON mobile_push_deliveries(next_attempt_at)
  WHERE completed_at IS NULL;

CREATE INDEX IF NOT EXISTS mobile_push_created ON mobile_push_deliveries(created_at);
