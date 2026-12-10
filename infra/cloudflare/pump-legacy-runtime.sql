ALTER TABLE pump_runs ADD COLUMN last_running_at INTEGER;

DROP TRIGGER pump_water_estimate;
CREATE TRIGGER pump_water_estimate AFTER UPDATE OF state ON pump_runs
WHEN OLD.state<>NEW.state AND NEW.state IN ('expired','completed','stopped')
  AND NEW.actual_on_ms IS NULL
  AND (NEW.observed_on_ms>0 OR NEW.last_running_at>NEW.started_at)
BEGIN
  UPDATE pump_water_usage SET estimated_ml=(
    SELECT average_ml * coalesce(NEW.observed_on_ms,
      min(NEW.seconds*1000, NEW.last_running_at-NEW.started_at)) / standard_ms
    FROM pump_calibrations WHERE id=calibration_id AND linear=1
  )
  WHERE run_id=NEW.id AND used_ml IS NULL;
END;
