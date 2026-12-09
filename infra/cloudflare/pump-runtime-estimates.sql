ALTER TABLE pump_runs ADD COLUMN observed_on_ms INTEGER CHECK (observed_on_ms BETWEEN 0 AND 30000);
ALTER TABLE pump_water_usage ADD COLUMN estimated_ml REAL CHECK (estimated_ml >= 0);

CREATE TRIGGER pump_water_estimate AFTER UPDATE OF state ON pump_runs
WHEN OLD.state<>NEW.state AND NEW.state IN ('expired','completed','stopped')
  AND NEW.actual_on_ms IS NULL AND NEW.observed_on_ms>0
BEGIN
  UPDATE pump_water_usage SET estimated_ml=(SELECT average_ml*NEW.observed_on_ms/standard_ms
    FROM pump_calibrations WHERE id=calibration_id AND linear=1)
  WHERE run_id=NEW.id AND used_ml IS NULL;
END;

DROP TRIGGER pump_water_report;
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
END;

CREATE TRIGGER pump_water_low AFTER UPDATE OF used_ml,estimated_ml ON pump_water_usage
WHEN coalesce(NEW.used_ml,NEW.estimated_ml,0)>0
BEGIN
  INSERT OR IGNORE INTO pump_events(id,title,triggered_at)
  SELECT 'refill-'||f.id,'Bình nước sắp hết. Hãy kiểm tra và châm nước.',coalesce(r.device_reported_at,r.ended_at)
  FROM pump_refills f JOIN pump_runs r ON r.id=NEW.run_id
  WHERE f.id=NEW.refill_id AND f.rowid=(SELECT max(rowid) FROM pump_refills)
    AND f.initial_ml-(SELECT sum(coalesce(used_ml,estimated_ml))
      FROM pump_water_usage WHERE refill_id=f.id)<=f.low_ml;
END;
