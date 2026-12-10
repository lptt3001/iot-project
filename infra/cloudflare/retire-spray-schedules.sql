-- Guard against an older Worker still receiving requests during deployment.
CREATE TRIGGER IF NOT EXISTS retired_spray_schedule_no_pending_insert
BEFORE INSERT ON spray_schedules WHEN NEW.status='pending'
BEGIN
  SELECT RAISE(IGNORE);
END;

CREATE TRIGGER IF NOT EXISTS retired_spray_schedule_no_claim
BEFORE UPDATE OF claimed_at ON pump_runs
WHEN OLD.claimed_at IS NULL AND NEW.claimed_at IS NOT NULL
  AND EXISTS(SELECT 1 FROM spray_schedules WHERE id=OLD.id)
BEGIN
  SELECT RAISE(IGNORE);
END;

UPDATE spray_schedules
SET status='cancelled', reason_code='SCHEDULE_REMOVED'
WHERE status='pending' OR (status='queued' AND EXISTS(
  SELECT 1 FROM pump_runs WHERE id=spray_schedules.id AND state='queued' AND claimed_at IS NULL
));

UPDATE pump_runs
SET state='stopped', reason_code='SCHEDULE_REMOVED',
    ended_at=coalesce(ended_at,unixepoch()*1000), stop_requested_at=coalesce(stop_requested_at,unixepoch()*1000)
WHERE state='queued' AND claimed_at IS NULL
  AND EXISTS(SELECT 1 FROM spray_schedules WHERE id=pump_runs.id);
