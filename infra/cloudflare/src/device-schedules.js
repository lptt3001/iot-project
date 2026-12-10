import { ACTIVE_PUMP_STATES, PUMP_LEASE_MS, expirePumps } from "./pump-water.js";
import { demoEnabled, DRY, RAIN_GUARD } from "./spray-guard.js";

export const SCHEDULE_CRON = "* * * * *";
const MINUTE_MS = 60_000;
const DAY_MS = 1440 * MINUTE_MS;
const VIETNAM_OFFSET_MS = 420 * MINUTE_MS;

function minuteOfDay(value) {
  if (typeof value !== "string" || !/^([01]\d|2[0-3]):[0-5]\d$/.test(value)) return null;
  const [hours, minutes] = value.split(":").map(Number);
  return hours * 60 + minutes;
}

function nextLedEdge(now, on, off) {
  const localNow = now + VIETNAM_OFFSET_MS;
  const day = localNow - localNow % DAY_MS - VIETNAM_OFFSET_MS;
  const future = minute => {
    const at = day + minute * MINUTE_MS;
    return at > now ? at : at + DAY_MS;
  };
  return Math.min(future(on), future(off));
}

function ledStateAt(now, on, off) {
  const localMinute = Math.floor(((now + VIETNAM_OFFSET_MS) % DAY_MS) / MINUTE_MS);
  const since = minute => (localMinute - minute + 1440) % 1440;
  return +(since(on) < since(off));
}

export async function readSchedules(db) {
  const [led, spray] = await db.batch([
    db.prepare(`SELECT s.enabled,s.on_min,s.off_min,s.next_at,s.revision,
      coalesce(sync.revision=s.revision,0) AS synced_to_station
      FROM led_schedule s LEFT JOIN led_schedule_sync sync USING(id) WHERE s.id=1`),
    db.prepare(`SELECT s.id,s.run_at,s.seconds,s.actor,s.status,s.reason_code,s.run_at+? AS retry_until,
      p.state AS pump_state,p.reason_code AS pump_reason,p.device_reason_code,
      p.claimed_at,p.device_outcome,p.device_reported_at
      FROM spray_schedules s LEFT JOIN pump_runs p USING(id)
      ORDER BY s.rowid DESC LIMIT 1`).bind(MINUTE_MS),
  ]);
  return { led: led.results[0], spray: spray.results[0] ?? null };
}

export async function writeSchedule(env, kind, body, account, fail) {
  const db = env.DB;
  const now = Date.now();
  if (kind === "led") {
    const on = minuteOfDay(body?.on);
    const off = minuteOfDay(body?.off);
    if (typeof body?.enabled !== "boolean" || on === null || off === null || on === off) {
      throw fail(422, "Chọn hai giờ bật và tắt khác nhau.");
    }
    const update = db.prepare(`UPDATE led_schedule SET on_min=?,off_min=?,enabled=?,next_at=?,revision=revision+1
      WHERE id=1`).bind(on, off, +body.enabled, body.enabled ? nextLedEdge(now, on, off) : null);
    if (body.enabled) {
      const desired = ledStateAt(now, on, off);
      await db.batch([update, db.prepare(`UPDATE led_control SET desired_on=?,revision=revision+1,updated_at=?
        WHERE id=1`).bind(desired, now)]);
    } else {
      await update.run();
    }
  } else if (body?.action === "cancel") {
    if (typeof body.id !== "string") throw fail(422, "Mã lịch phun không hợp lệ.");
    const result = await db.prepare(`UPDATE spray_schedules SET status='cancelled'
      WHERE id=? AND status='pending' RETURNING id`).bind(body.id).all();
    if (!result.results.length) throw fail(409, "Lịch phun đã đổi hoặc đã đến giờ.");
  } else {
    const date = body?.run_at_local;
    const runAt = typeof date === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(date)
      ? Date.parse(date + ":00+07:00") : NaN;
    if (!Number.isFinite(runAt) || runAt <= now ||
        new Date(runAt + VIETNAM_OFFSET_MS).toISOString().slice(0, 16) !== date ||
        !Number.isInteger(body?.seconds) || body.seconds < 1 || body.seconds > 30 ||
        body?.confirmed !== true) {
      throw fail(422, "Chọn thời điểm sắp tới, thời lượng 1–30 giây và xác nhận khu vực phun.");
    }
    if (!demoEnabled(env)) throw fail(409, "Máy chủ chưa mở phun nước thử.");
    const result = await db.prepare(`INSERT OR IGNORE INTO spray_schedules(id,run_at,seconds,actor,status)
      VALUES(?,?,?,?,'pending') RETURNING id`).bind(crypto.randomUUID(), runAt, body.seconds, account.username).all();
    if (!result.results.length) throw fail(409, "Đã có một lịch phun đang chờ. Hủy lịch đó trước khi đặt lịch mới.");
  }
  return readSchedules(db);
}

export async function runSchedules(env, now = Date.now()) {
  const db = env.DB;
  const [led] = await db.batch([
    db.prepare("SELECT * FROM led_schedule WHERE id=1 AND enabled=1 AND next_at<=?").bind(now),
    expirePumps(db, now),
    ...dueSprayStatements(env, now),
  ]);
  const lamp = led.results[0];
  if (lamp) {
    const on = ledStateAt(now, lamp.on_min, lamp.off_min);
    const next = nextLedEdge(now, lamp.on_min, lamp.off_min);
    await db.batch([
      db.prepare(`UPDATE led_control SET desired_on=?,revision=revision+1,updated_at=?
        WHERE id=1 AND desired_on<>? AND EXISTS(
          SELECT 1 FROM led_schedule WHERE id=1 AND revision=? AND next_at=?
        )`).bind(on, now, on, lamp.revision, lamp.next_at),
      db.prepare("UPDATE led_schedule SET next_at=? WHERE id=1 AND revision=? AND next_at=?")
        .bind(next, lamp.revision, lamp.next_at),
    ]);
  }
}

export function dueSprayStatements(env, now) {
  const db = env.DB;
  const pendingDue = "s.status='pending' AND s.run_at<=?";
  if (!demoEnabled(env)) {
    return [db.prepare(`UPDATE spray_schedules AS s SET status='skipped',reason_code='DEMO_DISABLED'
      WHERE ${pendingDue}`).bind(now)];
  }
  const expiredAt = now - MINUTE_MS;
  const onlineAt = now - PUMP_LEASE_MS;
  const online = "EXISTS(SELECT 1 FROM pump_controller WHERE id=1 AND seen_at>?)";
  const hasRun = "EXISTS(SELECT 1 FROM pump_runs WHERE id=s.id)";
  const wet = "(SELECT reason_code FROM guard)='RAIN_WET'";
  // These statements share a batch with the heartbeat update and job claim on idle polling.
  // The same schedule ID and the single active pump index also protect the cron path.
  return [
    db.prepare(`${RAIN_GUARD} INSERT OR IGNORE INTO pump_runs
      (id,mode,seconds,requested_by,requested_at,state,expires_at,rain_message_id)
      SELECT s.id,'spray',s.seconds,s.actor,?,'queued',s.run_at+?,(SELECT message_id FROM guard)
      FROM spray_schedules s
      WHERE ${pendingDue} AND CASE WHEN s.run_at>? AND ${online}
        AND NOT EXISTS(SELECT 1 FROM pump_runs WHERE state IN ${ACTIVE_PUMP_STATES})
        THEN ${DRY} ELSE 0 END`)
      .bind(now, now, MINUTE_MS, now, expiredAt, onlineAt),
    db.prepare(`${RAIN_GUARD}, outcome AS (
      SELECT s.id,
        CASE WHEN ${hasRun} THEN 'queued' WHEN s.run_at<=? OR ${wet} THEN 'skipped'
          ELSE 'pending' END AS next_status,
        CASE WHEN ${hasRun} THEN NULL WHEN s.run_at<=? THEN coalesce(s.reason_code,'SCHEDULE_MISSED')
          WHEN ${wet} THEN 'RAIN_WET' WHEN NOT ${online} THEN 'PUMP_OFFLINE'
          ELSE coalesce((SELECT reason_code FROM guard),'PUMP_BUSY') END AS next_reason
      FROM spray_schedules s WHERE ${pendingDue}
    )
    UPDATE spray_schedules AS s SET status=o.next_status,reason_code=o.next_reason
      FROM outcome o WHERE s.id=o.id AND (s.status IS NOT o.next_status OR s.reason_code IS NOT o.next_reason)`)
      .bind(now, expiredAt, expiredAt, onlineAt, now),
  ];
}
