-- Apply after garden-irrigation.sql and pump-water-safety.sql.
INSERT OR IGNORE INTO irrigation_settings(crop_id,parameters)
SELECT value,'{"soil_start":30,"soil_stop":55,"humidity_min":20,"humidity_max":90,"temperature_min":5,"temperature_max":40,"seconds":5}'
FROM json_each('["guava","pomegranate","durian","pear"]');

UPDATE observation_profile SET crop_id='guava', revision=revision+1, activated_at=unixepoch('now')*1000
WHERE id=1 AND crop_id NOT IN ('guava','pomegranate','durian','pear');

DELETE FROM plant_health_status WHERE id=1 AND changes()>0;

UPDATE pump_runs SET
  state=CASE WHEN state='queued' THEN 'stopped' ELSE 'stopping' END,
  ended_at=CASE WHEN state='queued' THEN unixepoch('now')*1000 ELSE ended_at END,
  stop_requested_at=unixepoch('now')*1000, reason_code='CROP_CHANGED'
WHERE state IN ('queued','claimed','running')
  AND expires_at>unixepoch('now')*1000
  AND id IN (SELECT run_id FROM irrigation_run_context
    WHERE crop_id NOT IN ('guava','pomegranate','durian','pear'));
