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
export const RAIN_GUARD = `WITH latest AS (
  SELECT message_id, observed_at, rain_do, clock.now, CASE
    WHEN observed_at IS NULL OR observed_at>clock.now OR rain_do IS NULL OR rain_do NOT IN (0,1)
      THEN 'RAIN_UNKNOWN'
    WHEN observed_at<clock.now-${RAIN_MAX_AGE_MS} THEN 'RAIN_STALE'
    WHEN rain_do=0 THEN 'RAIN_WET'
    ELSE NULL END AS reason_code
  FROM (SELECT ? AS now) clock LEFT JOIN spray_latest_sample ON 1
), recent_known AS (
  SELECT t.message_id, t.observed_at, json_extract(t.measurements,'$.rain_do') AS rain_do
  -- Keep the clock row first so SQLite can seek by telemetry.observed_at.
  FROM latest l CROSS JOIN telemetry t
  WHERE l.reason_code='RAIN_UNKNOWN'
    AND t.observed_at BETWEEN l.now-${RAIN_MAX_AGE_MS} AND l.now
    AND json_type(t.measurements,'$.rain_do_active_low')='true'
    AND json_type(t.measurements,'$.rain_do_active_high') IS NULL
    AND json_type(t.measurements,'$.rain_do')='integer'
    AND json_extract(t.measurements,'$.rain_do') IN (0,1)
  ORDER BY t.observed_at DESC, t.received_at DESC, t.message_id DESC LIMIT 1
), guard AS (
  SELECT coalesce(k.message_id,l.message_id) AS message_id,
    coalesce(k.observed_at,l.observed_at) AS observed_at,
    coalesce(k.rain_do,l.rain_do) AS rain_do,
    CASE WHEN k.rain_do=0 THEN 'RAIN_WET' ELSE l.reason_code END AS reason_code
  FROM latest l LEFT JOIN recent_known k ON k.rain_do=0
)`;
export const DRY = "(SELECT reason_code FROM guard) IS NULL";
export const NO_RAIN_READING = "(SELECT reason_code FROM guard)='RAIN_UNKNOWN'";
export const MANUAL_RAIN_OK = `(${DRY} OR ${NO_RAIN_READING})`;

// Status endpoints can render the button before a rain check has taken place.
export const uncheckedRain = {
  state: "unchecked",
  allows_start: true,
  reason_code: null,
  detail: "Kiểm tra mưa khi gửi lệnh phun.",
  observed_at: null,
  rain_do: null,
  max_age_s: RAIN_MAX_AGE_MS / 1000,
};

export function logManualBlock(db, now, source, alertId, actor) {
  return db.prepare(`${RAIN_GUARD} INSERT INTO spray_block_log
    (source,alert_id,actor,blocked_at,reason_code,rain_message_id)
    SELECT ?,?,?,?,reason_code,message_id FROM guard WHERE NOT (${source === "manual" ? MANUAL_RAIN_OK : DRY})
      AND NOT EXISTS(SELECT 1 FROM spray_decisions WHERE alert_id=?)
    RETURNING reason_code`).bind(now, source, alertId, actor, now, alertId);
}
