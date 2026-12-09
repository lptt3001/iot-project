const VN_OFFSET = 7 * 3600000;

export async function sprayCalendar(db, month, fail) {
  if (typeof month !== "string" || !/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) {
    throw fail(422, "Chọn tháng theo định dạng năm-tháng.");
  }
  const utc = new Date(month + "-01T00:00:00Z");
  const start = utc.getTime() - VN_OFFSET;
  utc.setUTCMonth(utc.getUTCMonth() + 1);
  const end = utc.getTime() - VN_OFFSET;
  const [refills, sprays] = await db.batch([
    db.prepare(`WITH levels AS (
      SELECT f.id,f.created_at AS at,f.initial_ml AS ml,
        max(0,coalesce(previous.initial_ml,0) - coalesce((
          SELECT sum(u.used_ml) FROM pump_water_usage u JOIN pump_runs r ON r.id=u.run_id
          WHERE u.refill_id=previous.id AND r.device_reported_at<=f.created_at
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
  ]);
  const events = [...refills.results.map(row => ({...row, kind: "refill"})),
    ...sprays.results.map(row => ({...row, kind: "spray"}))];
  return { month, events: events.sort((a, b) => a.at - b.at || a.id.localeCompare(b.id)) };
}
