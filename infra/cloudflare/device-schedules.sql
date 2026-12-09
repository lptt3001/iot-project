CREATE TABLE IF NOT EXISTS led_schedule (
  id INTEGER PRIMARY KEY CHECK (id=1),
  on_min INTEGER NOT NULL CHECK (on_min BETWEEN 0 AND 1439),
  off_min INTEGER NOT NULL CHECK (off_min BETWEEN 0 AND 1439 AND off_min<>on_min),
  enabled INTEGER NOT NULL CHECK (enabled IN (0,1)),
  next_at INTEGER,
  revision INTEGER NOT NULL DEFAULT 0
) STRICT;
INSERT OR IGNORE INTO led_schedule(id,on_min,off_min,enabled) VALUES(1,1080,1320,0);

CREATE TABLE IF NOT EXISTS spray_schedules (
  id TEXT PRIMARY KEY,
  run_at INTEGER NOT NULL,
  seconds INTEGER NOT NULL CHECK (seconds BETWEEN 1 AND 30),
  actor TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending','queued','skipped','cancelled')),
  reason_code TEXT
) STRICT;
CREATE UNIQUE INDEX IF NOT EXISTS spray_schedule_one_pending ON spray_schedules((1)) WHERE status='pending';
