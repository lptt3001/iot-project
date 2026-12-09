-- Apply after rain-do-active-low.sql. Only inspect a telemetry insert for a current spray.
DROP TRIGGER IF EXISTS rain_cancel_spray;

CREATE TRIGGER rain_cancel_spray AFTER INSERT ON telemetry
WHEN CASE
  WHEN EXISTS(SELECT 1 FROM pump_runs WHERE state IN ('queued','claimed','running','stopping')
    AND state<>'stopping' AND mode='spray' AND expires_at>NEW.received_at)
  THEN NEW.observed_at BETWEEN NEW.received_at-30000 AND NEW.received_at
    AND NEW.message_id=(SELECT message_id FROM spray_latest_sample WHERE rain_do=0)
  ELSE 0 END
BEGIN
  UPDATE pump_runs SET
    state=CASE WHEN state='queued' THEN 'stopped' ELSE 'stopping' END,
    ended_at=CASE WHEN state='queued' THEN NEW.received_at END,
    stop_requested_at=NEW.received_at, reason_code='RAIN_WET', rain_message_id=NEW.message_id
  WHERE mode='spray' AND state IN ('queued','claimed','running') AND expires_at>NEW.received_at;
END;
