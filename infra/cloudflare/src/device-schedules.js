import { expirePumps } from "./pump-water.js";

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
  const led = await db.prepare(`SELECT s.enabled,s.on_min,s.off_min,s.next_at,s.revision,
    coalesce(sync.revision=s.revision,0) AS synced_to_station
    FROM led_schedule s LEFT JOIN led_schedule_sync sync USING(id) WHERE s.id=1`).first();
  return { led, spray: null };
}

export async function writeLedSchedule(db, body, fail) {
  const now = Date.now();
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
  return readSchedules(db);
}

export async function runSchedules(env, now = Date.now()) {
  const db = env.DB;
  const [, led] = await db.batch([
    expirePumps(db, now),
    db.prepare("SELECT * FROM led_schedule WHERE id=1 AND enabled=1 AND next_at<=?").bind(now),
  ]);
  const lamp = led.results[0];
  if (!lamp) return;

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
