-- Apply after pump-water-safety.sql. Only a sample with explicit active-low polarity can authorize spraying.
DROP TRIGGER IF EXISTS rain_cancel_spray;
DROP VIEW IF EXISTS spray_latest_sample;

CREATE VIEW spray_latest_sample AS
SELECT message_id, observed_at,
  CASE WHEN json_type(measurements,'$.rain_do_active_low')='true'
     AND json_type(measurements,'$.rain_do_active_high') IS NULL
     AND json_type(measurements,'$.rain_do')='integer'
    THEN json_extract(measurements,'$.rain_do') END AS rain_do
FROM telemetry ORDER BY observed_at DESC, received_at DESC, message_id DESC LIMIT 1;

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
