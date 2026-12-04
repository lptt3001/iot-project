CREATE TABLE IF NOT EXISTS spray_settings (
  id INTEGER PRIMARY KEY CHECK (id=1),
  automatic INTEGER NOT NULL CHECK (automatic IN (0,1)),
  changed_at INTEGER NOT NULL
) STRICT;
INSERT OR IGNORE INTO spray_settings VALUES (1,0,0);

CREATE TABLE IF NOT EXISTS spray_decisions (
  alert_id TEXT PRIMARY KEY,
  decision TEXT NOT NULL CHECK (decision IN ('approved','rejected','automatic')),
  decided_by TEXT NOT NULL,
  decided_at INTEGER NOT NULL,
  run_id TEXT
) STRICT;
CREATE INDEX IF NOT EXISTS spray_automatic_history ON spray_decisions(decided_at)
  WHERE decision='automatic';

CREATE TABLE IF NOT EXISTS mobile_spray_actions (
  installation_id TEXT PRIMARY KEY REFERENCES mobile_push_devices(installation_id) ON DELETE CASCADE
) STRICT;
