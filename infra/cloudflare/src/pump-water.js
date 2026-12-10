export const PUMP_LEASE_MS = 10_000;
export const ACTIVE_PUMP_STATES = "('queued','claimed','running','stopping')";

export function expirePumps(db, now) {
  return db.prepare(`UPDATE pump_runs SET state='expired',ended_at=?,
    reason_code=coalesce(reason_code,CASE WHEN state='queued' THEN 'QUEUE_EXPIRED' ELSE 'DEVICE_UNCONFIRMED' END)
    WHERE state IN ${ACTIVE_PUMP_STATES} AND expires_at<=?`).bind(now, now);
}

export async function readWater(db) {
  const [fill, calibration] = await db.batch([
    db.prepare(`SELECT f.id,f.initial_ml,f.low_ml,f.shared,f.created_at,
      coalesce(sum(u.used_ml),0) AS known_used_ml,
      coalesce(sum(CASE WHEN u.used_ml IS NULL THEN u.estimated_ml END),0) AS estimated_used_ml,
      count(CASE WHEN u.used_ml IS NULL AND r.state IN ('completed','stopped','expired') THEN 1 END) AS unresolved_runs
      FROM pump_refills f LEFT JOIN pump_water_usage u ON u.refill_id=f.id
      LEFT JOIN pump_runs r ON r.id=u.run_id WHERE f.rowid=(SELECT max(rowid) FROM pump_refills)
      GROUP BY f.id`),
    db.prepare(`SELECT id,standard_ms,average_ml,linear FROM pump_calibrations
      WHERE mode='spray' ORDER BY rowid DESC LIMIT 1`),
  ]);
  const refill = fill.results[0] ?? null;
  const standard = calibration.results[0] ?? null;
  const remaining = refill ? Math.max(0, refill.initial_ml - refill.known_used_ml - refill.estimated_used_ml) : null;
  return {
    refill, calibration: standard, remaining_ml: remaining,
    remaining_runs: remaining !== null && standard ? Math.floor(remaining / standard.average_ml) : null,
    low: refill !== null && remaining <= refill.low_ml,
    needs_reconciliation: Boolean(refill?.unresolved_runs),
  };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const boundedInt = (value, min, max) => Number.isInteger(value) && value >= min && value <= max;

export async function writeWater(db, resource, body, account, fail) {
  const id = body?.request_id;
  if (typeof id !== "string" || !UUID.test(id)) throw fail(422, "Mã yêu cầu ghi bình nước không hợp lệ.");
  const now = Date.now();
  if (resource === "calibration") {
    const { mode, standard_ms: ms, samples_ml: samples, linear } = body;
    if (!["spray", "irrigation"].includes(mode) || !boundedInt(ms, 1000, 30000) ||
        !Array.isArray(samples) || samples.length < 1 || samples.length > 20 ||
        samples.some(value => !Number.isFinite(value) || value < 1 || value > 1000000) ||
        typeof linear !== "boolean") {
      throw fail(422, "Nhập số đo mL và thời lượng chuẩn từ 1–30 giây.");
    }
    const values = JSON.stringify(samples);
    const average = samples.reduce((sum, value) => sum + value, 0) / samples.length;
    const [, existing] = await db.batch([
      db.prepare(`INSERT INTO pump_calibrations
        (id,mode,standard_ms,samples_ml,average_ml,linear,created_at,created_by)
        VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(id) DO NOTHING`)
        .bind(id, mode, ms, values, average, +linear, now, account.username),
      db.prepare("SELECT mode,standard_ms,samples_ml,linear FROM pump_calibrations WHERE id=?").bind(id),
    ]);
    const saved = existing.results[0];
    if (saved.mode !== mode || saved.standard_ms !== ms || saved.samples_ml !== values || saved.linear !== +linear) {
      throw fail(409, "Mã yêu cầu đã được dùng với số đo hiệu chuẩn khác.");
    }
  } else {
    const adjusting = resource === "level";
    const initial = adjusting ? body.remaining_ml : body.initial_ml;
    const { low_ml: low, shared } = body;
    if (adjusting) {
      if (!boundedInt(initial, 0, 500)) throw fail(422, "Chọn mức dung dịch từ 0 đến 500 mL.");
    } else if (!boundedInt(initial, 1, 1000000) || !boundedInt(low, 0, initial - 1) || typeof shared !== "boolean") {
      throw fail(422, "Nhập lượng nước và ngưỡng nhắc thấp hơn lượng nước vừa châm.");
    }

    const preferences = adjusting
      ? `coalesce((SELECT low_ml FROM pump_refills ORDER BY rowid DESC LIMIT 1),0),
         coalesce((SELECT shared FROM pump_refills ORDER BY rowid DESC LIMIT 1),0)`
      : "?,?";
    const [, , existing] = await db.batch([
      expirePumps(db, now),
      db.prepare(`INSERT INTO pump_refills (id,initial_ml,low_ml,shared,created_at,created_by)
        SELECT ?,?,${preferences},?,?
        WHERE NOT EXISTS(SELECT 1 FROM pump_runs WHERE state IN ${ACTIVE_PUMP_STATES})
        ON CONFLICT(id) DO NOTHING`).bind(id, initial, ...(adjusting ? [] : [low, +shared]), now, account.username),
      db.prepare("SELECT initial_ml,low_ml,shared FROM pump_refills WHERE id=?").bind(id),
    ]);
    const saved = existing.results[0];
    if (!saved) throw fail(409, "Hãy chờ lượt bơm kết thúc trước khi cập nhật mức bình.");
    if (saved.initial_ml !== initial || (!adjusting && (saved.low_ml !== low || saved.shared !== +shared))) {
      throw fail(409, "Mã yêu cầu đã được dùng cho mức bình khác.");
    }
  }
  return readWater(db);
}
