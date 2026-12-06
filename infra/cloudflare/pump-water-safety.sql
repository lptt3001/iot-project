-- Apply once after pwa.sql and spray-policy.sql, including on a new database.
ALTER TABLE pump_runs ADD COLUMN claimed_at INTEGER;
ALTER TABLE pump_runs ADD COLUMN started_at INTEGER;
ALTER TABLE pump_runs ADD COLUMN stop_requested_at INTEGER;
ALTER TABLE pump_runs ADD COLUMN reason_code TEXT;
ALTER TABLE pump_runs ADD COLUMN rain_message_id TEXT;
ALTER TABLE pump_runs ADD COLUMN device_outcome TEXT;
ALTER TABLE pump_runs ADD COLUMN device_reason_code TEXT;
ALTER TABLE pump_runs ADD COLUMN device_reported_at INTEGER;
ALTER TABLE pump_runs ADD COLUMN actual_on_ms INTEGER;

CREATE VIEW spray_latest_sample AS
SELECT message_id, observed_at,
  CASE WHEN json_type(measurements,'$.rain_do')='integer'
    THEN json_extract(measurements,'$.rain_do') END AS rain_do
FROM telemetry ORDER BY observed_at DESC, received_at DESC, message_id DESC LIMIT 1;

CREATE TABLE spray_block_log (
  id INTEGER PRIMARY KEY,
  source TEXT NOT NULL CHECK (source IN ('manual','approval','automatic')),
  alert_id TEXT,
  actor TEXT NOT NULL,
  blocked_at INTEGER NOT NULL,
  reason_code TEXT NOT NULL,
  rain_message_id TEXT
) STRICT;
CREATE UNIQUE INDEX spray_auto_skip ON spray_block_log(alert_id) WHERE source='automatic';

CREATE TABLE pump_calibrations (
  id TEXT PRIMARY KEY,
  mode TEXT NOT NULL CHECK (mode IN ('spray','irrigation')),
  standard_ms INTEGER NOT NULL,
  samples_ml TEXT NOT NULL CHECK (json_valid(samples_ml)),
  average_ml REAL NOT NULL,
  linear INTEGER NOT NULL CHECK (linear IN (0,1)),
  created_at INTEGER NOT NULL,
  created_by TEXT NOT NULL
) STRICT;
CREATE INDEX pump_calibrations_latest ON pump_calibrations(mode,created_at DESC);

CREATE TABLE pump_refills (
  id TEXT PRIMARY KEY,
  initial_ml INTEGER NOT NULL,
  low_ml INTEGER NOT NULL,
  shared INTEGER NOT NULL CHECK (shared IN (0,1)),
  created_at INTEGER NOT NULL,
  created_by TEXT NOT NULL
) STRICT;
CREATE INDEX pump_refills_latest ON pump_refills(created_at DESC);

CREATE TABLE pump_water_usage (
  run_id TEXT PRIMARY KEY REFERENCES pump_runs(id),
  refill_id TEXT REFERENCES pump_refills(id),
  calibration_id TEXT REFERENCES pump_calibrations(id),
  used_ml REAL
) STRICT;
CREATE INDEX pump_usage_refill ON pump_water_usage(refill_id);

CREATE TABLE pump_events (
  id TEXT PRIMARY KEY,
  alert_id TEXT,
  title TEXT NOT NULL,
  triggered_at INTEGER NOT NULL
) STRICT;
CREATE INDEX pump_events_recent ON pump_events(triggered_at);

CREATE TRIGGER rain_cancel_spray AFTER INSERT ON telemetry
WHEN NEW.message_id=(SELECT message_id FROM spray_latest_sample WHERE rain_do=0)
  AND NEW.observed_at BETWEEN NEW.received_at-30000 AND NEW.received_at
BEGIN
  UPDATE pump_runs SET
    state=CASE WHEN state='queued' THEN 'stopped' ELSE 'stopping' END,
    ended_at=CASE WHEN state='queued' THEN NEW.received_at END,
    stop_requested_at=NEW.received_at, reason_code='RAIN_WET', rain_message_id=NEW.message_id
  WHERE mode='spray' AND state IN ('queued','claimed','running') AND expires_at>NEW.received_at;
END;

-- Snapshot the refill and the calibration at delivery, before any network reply.
CREATE TRIGGER pump_water_claim AFTER UPDATE OF claimed_at ON pump_runs
WHEN OLD.claimed_at IS NULL AND NEW.claimed_at IS NOT NULL
BEGIN
  INSERT INTO pump_water_usage(run_id,refill_id,calibration_id)
  SELECT NEW.id,f.id,(SELECT id FROM pump_calibrations WHERE mode=NEW.mode ORDER BY rowid DESC LIMIT 1)
  FROM (SELECT 1) LEFT JOIN pump_refills f ON f.rowid=(SELECT max(rowid) FROM pump_refills)
  WHERE NEW.mode='spray' OR f.shared=1;
END;

CREATE TRIGGER pump_water_report AFTER UPDATE OF device_reported_at ON pump_runs
WHEN OLD.device_reported_at IS NULL AND NEW.device_reported_at IS NOT NULL
BEGIN
  UPDATE pump_water_usage SET used_ml=CASE
    WHEN NEW.actual_on_ms=0 THEN 0
    ELSE (SELECT average_ml*NEW.actual_on_ms/standard_ms FROM pump_calibrations
      WHERE id=calibration_id AND (linear=1 OR NEW.actual_on_ms=standard_ms OR
        (NEW.device_outcome='completed' AND NEW.seconds*1000=standard_ms
          AND abs(NEW.actual_on_ms-standard_ms)<=50)))
    END WHERE run_id=NEW.id;
  INSERT OR IGNORE INTO pump_events(id,title,triggered_at)
  SELECT 'refill-'||f.id,'Bình nước sắp hết. Hãy kiểm tra và châm nước.',NEW.device_reported_at
  FROM pump_refills f JOIN pump_water_usage u ON u.refill_id=f.id
  WHERE u.run_id=NEW.id AND u.used_ml>0 AND f.rowid=(SELECT max(rowid) FROM pump_refills)
    AND f.initial_ml-(SELECT sum(used_ml) FROM pump_water_usage WHERE refill_id=f.id)<=f.low_ml;
END;

CREATE TRIGGER pump_stop_event AFTER UPDATE OF state ON pump_runs
WHEN NEW.mode='spray' AND OLD.state<>NEW.state AND NEW.state IN ('stopping','stopped')
BEGIN
  INSERT OR IGNORE INTO pump_events(id,alert_id,title,triggered_at)
  VALUES('stop-'||NEW.id,(SELECT alert_id FROM spray_decisions WHERE run_id=NEW.id),
    CASE WHEN NEW.state='stopping' THEN 'Đã yêu cầu thiết bị dừng phun.'
      WHEN OLD.state='queued' THEN 'Đã hủy lượt phun trước khi giao.'
      ELSE 'Thiết bị xác nhận đã dừng phun.' END,
    coalesce(NEW.stop_requested_at,NEW.device_reported_at,NEW.ended_at));
END;
