export const RAIN_MAX_AGE_MS = 30000;
export const rainReason = {
  RAIN_WET: "Hoãn phun vì cảm biến mưa đang ướt.",
  RAIN_STALE: "Số đo mưa đã cũ. Đang chờ trạm cập nhật.",
  RAIN_UNKNOWN: "Chưa có số đo mưa hợp lệ.",
};

export function rainDoForDisplay(measurements) {
  const value = measurements.rain_do;
  if (value !== 0 && value !== 1) return null;
  const activeLow = measurements.rain_do_active_low === true;
  const activeHigh = measurements.rain_do_active_high === true;
  if (activeLow !== activeHigh) return activeLow ? value : 1 - value;
  return null;
}

export function demoEnabled(env) {
  return env.SPRAY_WATER_DEMO === "1" && Boolean(env.PUMP_DEVICE_TOKEN);
}

// Bind the Worker time first. A missing sample still produces a guard row.
export const RAIN_GUARD = `WITH guard AS (
  SELECT message_id, observed_at, rain_do, CASE
    WHEN observed_at IS NULL OR observed_at>clock.now OR rain_do IS NULL OR rain_do NOT IN (0,1)
      THEN 'RAIN_UNKNOWN'
    WHEN observed_at<clock.now-${RAIN_MAX_AGE_MS} THEN 'RAIN_STALE'
    WHEN rain_do=0 THEN 'RAIN_WET'
    ELSE NULL END AS reason_code
  FROM (SELECT ? AS now) clock LEFT JOIN spray_latest_sample ON 1
)`;
export const DRY = "(SELECT reason_code FROM guard) IS NULL";

export function publicGuard(row) {
  const code = row.reason_code;
  return {
    state: { RAIN_WET: "wet", RAIN_STALE: "stale", RAIN_UNKNOWN: "unknown" }[code] ?? "dry",
    allows_start: code === null,
    reason_code: code,
    detail: rainReason[code] ?? null,
    observed_at: row.observed_at,
    rain_do: code === null || code === "RAIN_WET" ? row.rain_do : null,
    max_age_s: RAIN_MAX_AGE_MS / 1000,
  };
}

export function logManualBlock(db, now, source, alertId, actor) {
  return db.prepare(`${RAIN_GUARD} INSERT INTO spray_block_log
    (source,alert_id,actor,blocked_at,reason_code,rain_message_id)
    SELECT ?,?,?,?,reason_code,message_id FROM guard WHERE reason_code IS NOT NULL
      AND NOT EXISTS(SELECT 1 FROM spray_decisions WHERE alert_id=?)
    RETURNING reason_code`).bind(now, source, alertId, actor, now, alertId);
}
