const VN_OFFSET = 7 * 3600000;
const DAY = 86400000;
const localDate = at => new Date(at + VN_OFFSET).toISOString().slice(0, 10);

export async function sprayCalendar(db, { month, endDay }, fail) {
  let start, end;
  if (endDay !== null) {
    const lastDay = /^\d{4}-\d{2}-\d{2}$/.test(endDay) ? Date.parse(endDay + "T00:00:00+07:00") : NaN;
    if (!Number.isFinite(lastDay) || localDate(lastDay) !== endDay) {
      throw fail(422, "Ngày kết thúc không hợp lệ.");
    }
    end = lastDay + DAY;
    start = end - 30 * DAY;
  } else {
    if (typeof month !== "string" || !/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) {
      throw fail(422, "Chọn tháng theo định dạng năm-tháng.");
    }
    const utc = new Date(month + "-01T00:00:00Z");
    start = utc.getTime() - VN_OFFSET;
    utc.setUTCMonth(utc.getUTCMonth() + 1);
    end = utc.getTime() - VN_OFFSET;
  }
  const [refills, sprays, samples] = await db.batch([
    db.prepare(`WITH levels AS (
      SELECT f.id,f.created_at AS at,f.initial_ml AS ml,
        max(0,coalesce(previous.initial_ml,0) - coalesce((
          SELECT sum(CASE WHEN r.device_reported_at<=f.created_at AND u.used_ml IS NOT NULL THEN u.used_ml
            WHEN r.ended_at<=f.created_at THEN u.estimated_ml END)
          FROM pump_water_usage u JOIN pump_runs r ON r.id=u.run_id WHERE u.refill_id=previous.id
        ),0)) AS previous_ml
      FROM pump_refills f LEFT JOIN pump_refills previous ON previous.rowid=(
        SELECT max(p.rowid) FROM pump_refills p WHERE p.rowid<f.rowid
      )
      WHERE f.created_at>=? AND f.created_at<?
    ) SELECT id,at,ml,ml-previous_ml AS added_ml FROM levels WHERE ml>previous_ml ORDER BY at`).bind(start, end),
    db.prepare(`SELECT r.id,coalesce(r.started_at,r.claimed_at) AS at,u.used_ml AS ml,r.actual_on_ms
      FROM pump_runs r LEFT JOIN pump_water_usage u ON u.run_id=r.id
      WHERE r.mode='spray' AND r.requested_at>=? AND r.requested_at<?
        AND r.device_reported_at IS NOT NULL AND r.actual_on_ms>0
        AND coalesce(r.started_at,r.claimed_at)>=? AND coalesce(r.started_at,r.claimed_at)<?
      ORDER BY at`).bind(start - 60000, end, start, end),
    db.prepare(`SELECT at,kind,volume_ml,seconds FROM spray_history_samples
      WHERE at>=? AND at<? ORDER BY at`).bind(start, end),
  ]);
  const events = [...refills.results.map(row => ({...row, kind: "refill"})),
    ...sprays.results.map(row => ({...row, kind: "spray"}))];
  return { ...(endDay === null ? { month } : {}), start_day: localDate(start), end_day: localDate(end - DAY),
    events: events.sort((a, b) => a.at - b.at || a.id.localeCompare(b.id)), samples: samples.results };
}
