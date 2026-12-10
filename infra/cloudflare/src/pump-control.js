import { ACTIVE_PUMP_STATES, PUMP_LEASE_MS, expirePumps, readWater } from "./pump-water.js";
import { demoEnabled, logManualBlock, MANUAL_RAIN_OK, NO_RAIN_READING, RAIN_GUARD, rainReason, uncheckedRain } from "./spray-guard.js";

export { PUMP_LEASE_MS };

export const RUN_WATER_ML = `CASE
  WHEN r.claimed_at IS NULL AND r.device_reported_at IS NULL
    AND (r.reason_code='QUEUE_EXPIRED' OR (r.state='stopped' AND r.stop_requested_at IS NOT NULL)) THEN 0
  ELSE u.used_ml END`;

export function requestStop(db, scope, now, code, ...args) {
  return db.prepare(`UPDATE pump_runs SET
    state=CASE WHEN state='queued' THEN 'stopped' ELSE 'stopping' END,
    ended_at=CASE WHEN state='queued' THEN ? END,
    stop_requested_at=?, reason_code=?
    WHERE state IN ('queued','claimed','running') AND ${scope}`).bind(now, now, code, ...args);
}

function enforceSprayGuard(db, now, enabled) {
  return db.prepare(`${RAIN_GUARD} UPDATE pump_runs SET
    state=CASE WHEN state='queued' THEN 'stopped' ELSE 'stopping' END,
    ended_at=CASE WHEN state='queued' THEN ? END, stop_requested_at=?,
    reason_code=coalesce((SELECT reason_code FROM guard),'DEMO_DISABLED'),
    rain_message_id=(SELECT message_id FROM guard WHERE reason_code IS NOT NULL)
    WHERE state IN ${ACTIVE_PUMP_STATES} AND state<>'stopping'
      AND CASE WHEN mode='spray' THEN (
        ?=0 OR NOT (${MANUAL_RAIN_OK}) OR (${NO_RAIN_READING} AND EXISTS(
          SELECT 1 FROM spray_decisions WHERE run_id=pump_runs.id
          UNION ALL SELECT 1 FROM spray_schedules WHERE id=pump_runs.id
        ))
      ) ELSE 0 END`)
    .bind(now, now, now, +enabled);
}

export async function readPumps(env) {
  const db = env.DB;
  const now = Date.now();
  const [, controller, irrigation, spray] = await db.batch([
    expirePumps(db, now),
    db.prepare("SELECT seen_at FROM pump_controller WHERE id=1"),
    ...["irrigation", "spray"].map(mode => db.prepare(`SELECT r.*,d.alert_id,${RUN_WATER_ML} AS water_ml,
      CASE WHEN u.used_ml IS NULL THEN u.estimated_ml END AS estimated_water_ml
      FROM pump_runs r LEFT JOIN spray_decisions d ON d.run_id=r.id
      LEFT JOIN pump_water_usage u ON u.run_id=r.id
      WHERE r.mode=? ORDER BY r.requested_at DESC,r.rowid DESC LIMIT 20`).bind(mode)),
  ]);
  const lastSeen = controller.results[0]?.seen_at ?? null;
  return {
    online: lastSeen !== null && now - lastSeen < PUMP_LEASE_MS,
    seen_at: lastSeen,
    irrigation: irrigation.results,
    spray: spray.results,
    spray_guard: uncheckedRain,
    spray_demo_available: demoEnabled(env),
    water: await readWater(db),
  };
}

export async function changePump(env, mode, body, account, fail) {
  const db = env.DB;
  const now = Date.now();
  if (body?.action === "stop") {
    await db.batch([expirePumps(db, now), requestStop(db, "mode=?", now, "OPERATOR_STOP", mode)]);
    return readPumps(env);
  }
  if (body?.action !== "start" || !Number.isInteger(body.seconds) || body.seconds < 1 ||
      body.seconds > 30 || (mode === "spray" && body.confirmed !== true)) {
    throw fail(422, "Chọn thời lượng 1–30 giây và xác nhận trước khi phun thử.");
  }
  const spray = mode === "spray";
  if (spray && !demoEnabled(env)) throw fail(409, "Bộ phun nước thử chưa được mở trên máy chủ.", "DEMO_DISABLED");
  const [, result, blocked] = await db.batch([
    expirePumps(db, now),
    db.prepare(`${spray ? RAIN_GUARD : ""} INSERT OR IGNORE INTO pump_runs
      (id,mode,seconds,requested_by,requested_at,state,expires_at,rain_message_id)
      SELECT ?,?,?,?,?,'queued',?,${spray ? "(SELECT message_id FROM guard)" : "NULL"}
      FROM pump_controller WHERE id=1 AND seen_at>? ${spray ? `AND ${MANUAL_RAIN_OK}` : ""}
      RETURNING id`)
      .bind(...(spray ? [now] : []), crypto.randomUUID(), mode, body.seconds, account.username, now,
        now + PUMP_LEASE_MS, now - PUMP_LEASE_MS),
    ...(spray ? [logManualBlock(db, now, "manual", null, account.username)] : []),
  ]);
  const code = blocked?.results[0]?.reason_code;
  if (code) throw fail(409, rainReason[code], code);
  if (!result.results.length) {
    throw fail(409, "Bộ điều khiển chưa kết nối hoặc đang có lệnh tưới / phun.");
  }
  return readPumps(env);
}

const DEVICE_REASONS = ["LOCAL_RAIN", "LOCAL_RAIN_UNKNOWN", "POLL_FAILED", "SERVER_STOP", "TIMER_ERROR"];

export async function pollPumps(env, body, fail) {
  const db = env.DB;
  const now = Date.now();
  const terminal = ["completed", "stopped"].includes(body?.state);
  if (!body || !["idle","running","completed","stopped"].includes(body.state) ||
      (body.state !== "idle" && !/^[a-f0-9-]{36}$/.test(body.id ?? "")) ||
      (body.actual_on_ms !== undefined && (!terminal || !Number.isInteger(body.actual_on_ms) ||
        body.actual_on_ms < 0 || body.actual_on_ms > 60000)) ||
      (body.elapsed_on_ms !== undefined && (body.state !== "running" || !Number.isInteger(body.elapsed_on_ms) ||
        body.elapsed_on_ms < 0 || body.elapsed_on_ms > 30000)) ||
      (body.reason_code !== undefined && (body.state !== "stopped" || !DEVICE_REASONS.includes(body.reason_code)))) {
    throw fail(422, "Phản hồi bộ điều khiển không hợp lệ.");
  }
  const sync = [expirePumps(db, now),
    db.prepare(`INSERT INTO pump_controller(id,seen_at) VALUES(1,?)
      ON CONFLICT(id) DO UPDATE SET seen_at=max(seen_at,excluded.seen_at)`).bind(now),
  ];
  if (!terminal) sync.push(enforceSprayGuard(db, now, demoEnabled(env)));
  if (body.state === "running") {
    const results = await db.batch([...sync, db.prepare(`UPDATE pump_runs
      SET state=CASE WHEN state='claimed' THEN 'running' ELSE state END,started_at=coalesce(started_at,?),
        last_running_at=max(coalesce(last_running_at,0),?),
        observed_on_ms=nullif(max(coalesce(observed_on_ms,0),min(?,seconds*1000)),0)
      WHERE id=? AND state IN ('claimed','running','stopping') RETURNING state,reason_code`)
        .bind(now, now, body.elapsed_on_ms ?? 0, body.id)]);
    const run = results.at(-1).results[0];
    if (run?.state === "running") return { action: "continue" };
    return { action: "stop", reason_code: run?.reason_code ?? "DEVICE_UNCONFIRMED" };
  }
  if (terminal) {
    await db.batch([...sync, db.prepare(`UPDATE pump_runs SET
      state=CASE WHEN state='expired' THEN state ELSE ? END,
      ended_at=coalesce(ended_at,?), device_outcome=?, device_reported_at=?,
      actual_on_ms=?, device_reason_code=?
      WHERE id=? AND device_reported_at IS NULL AND
        (state IN ('claimed','running','stopping') OR (state='expired' AND claimed_at IS NOT NULL))`)
      .bind(body.state, now, body.state, now, body.actual_on_ms ?? null,
        body.reason_code ?? null, body.id)]);
    return { action: "idle" };
  }
  const results = await db.batch([...sync, db.prepare(`${RAIN_GUARD} UPDATE pump_runs SET
    state='claimed', claimed_at=?, expires_at=?+seconds*1000,
    rain_message_id=CASE WHEN mode='spray' THEN (SELECT message_id FROM guard) END
    WHERE state='queued' AND expires_at>?
      AND NOT EXISTS(SELECT 1 FROM spray_schedules WHERE id=pump_runs.id) RETURNING id,mode,seconds`)
    .bind(now, now, now + PUMP_LEASE_MS, now)]);
  const run = results.at(-1).results[0];
  return run ? { action: "start", ...run } : { action: "idle" };
}
