import { PUMP_LEASE_MS, requestStop, RUN_WATER_ML } from "./pump-control.js";
import { ACTIVE_PUMP_STATES, expirePumps } from "./pump-water.js";
import { demoEnabled, DRY, logManualBlock, RAIN_GUARD, rainReason, uncheckedRain } from "./spray-guard.js";

const FRESH_MS = 5 * 60000;
const COOLDOWN_MS = 15 * 60000;
const SECONDS = 5;
const ELIGIBLE = "a.kind='pest' AND a.triggered_at BETWEEN ? AND ? AND i.deleted_at IS NULL";
const AUTO_ELIGIBLE = `i.source='hardware' AND i.received_at BETWEEN ? AND ?
  AND EXISTS(SELECT 1 FROM spray_settings WHERE id=1 AND automatic=1 AND changed_at<=a.triggered_at)`;

export async function spraySettings(env, account) {
  const row = await env.DB.prepare("SELECT automatic FROM spray_settings WHERE id=1").first();
  return { automatic: row.automatic === 1, available: demoEnabled(env),
    can_manage: account.role === "admin", seconds: SECONDS, cooldown_minutes: COOLDOWN_MS / 60000 };
}

export async function setSpraySettings(env, account, body, fail) {
  if (typeof body?.automatic !== "boolean" || (body.automatic && body.water_confirmed !== true)) {
    throw fail(422, "Xác nhận bộ phun thử đang sử dụng nước sạch.");
  }
  if (body.automatic && !demoEnabled(env)) throw fail(409, "Chế độ phun nước tự động chưa được mở trên máy chủ.");
  const db = env.DB;
  const now = Date.now();
  const changes = [expirePumps(db, now), db.prepare("UPDATE spray_settings SET automatic=?,changed_at=? WHERE id=1 AND automatic<>?")
    .bind(+body.automatic, now, +body.automatic)];
  if (!body.automatic) {
    changes.push(requestStop(db, "id IN (SELECT run_id FROM spray_decisions WHERE decision='automatic')",
      now, "AUTOMATIC_DISABLED"));
  }
  await db.batch(changes);
  return spraySettings(env, account);
}

export async function sprayDecision(env, id, account) {
  const now = Date.now();
  const db = env.DB;
  const [, alerts] = await db.batch([expirePumps(db, now), db.prepare(`SELECT
    CASE WHEN i.deleted_at IS NULL THEN i.image_id END AS image_id,
    CAST((${ELIGIBLE} AND i.image_id IS NOT NULL) AS INTEGER) AS eligible,
    d.decision,d.decided_at,d.decided_by,d.run_id,
    r.state AS run_state,r.claimed_at,r.started_at,r.stop_requested_at,r.ended_at,r.reason_code,
    r.rain_message_id,r.actual_on_ms,r.observed_on_ms,r.device_outcome,r.device_reason_code,r.device_reported_at,
    ${RUN_WATER_ML} AS water_ml,
    CASE WHEN u.used_ml IS NULL THEN u.estimated_ml END AS estimated_water_ml,
    b.reason_code AS automatic_block_reason
    FROM plant_health_alerts a LEFT JOIN images i ON i.image_id=a.image_id
    LEFT JOIN spray_decisions d ON d.alert_id=a.id LEFT JOIN pump_runs r ON r.id=d.run_id
    LEFT JOIN pump_water_usage u ON u.run_id=r.id
    LEFT JOIN spray_block_log b ON b.alert_id=a.id AND b.source='automatic'
    WHERE a.id=? AND a.kind='pest'`).bind(now - FRESH_MS, now, id),
  ]);
  const alert = alerts.results[0];
  if (!alert) return null;
  return { ...alert, can_manage: account.role === "admin", seconds: SECONDS,
    spray_demo_available: demoEnabled(env), spray_guard: uncheckedRain };
}

async function enqueue(env, { id, actor, automatic, now }) {
  const db = env.DB;
  const runId = crypto.randomUUID();
  const policy = automatic ? `AND ${AUTO_ELIGIBLE}
    AND NOT EXISTS(SELECT 1 FROM spray_block_log WHERE alert_id=a.id AND source='automatic')
    AND NOT EXISTS(SELECT 1 FROM spray_decisions WHERE decision='automatic' AND decided_at>?)` : "AND a.id=?";
  const decision = automatic ? "automatic" : "approved";
  const block = automatic ? db.prepare(`${RAIN_GUARD} INSERT OR IGNORE INTO spray_block_log
    (source,alert_id,actor,blocked_at,reason_code,rain_message_id)
    SELECT 'automatic',a.id,'automatic',?,g.reason_code,g.message_id
    FROM plant_health_alerts a JOIN images i ON i.image_id=a.image_id CROSS JOIN guard g
    WHERE ${ELIGIBLE} AND ${AUTO_ELIGIBLE} AND g.reason_code IS NOT NULL
      AND NOT EXISTS(SELECT 1 FROM spray_decisions WHERE alert_id=a.id)
    RETURNING reason_code`).bind(now, now, now - FRESH_MS, now, now - FRESH_MS, now)
    : logManualBlock(db, now, "approval", id, actor);
  const [, blocked] = await db.batch([
    expirePumps(db, now),
    block,
    db.prepare(`${RAIN_GUARD} INSERT OR IGNORE INTO spray_decisions(alert_id,decision,decided_by,decided_at,run_id)
      SELECT a.id,?,?,?,? FROM plant_health_alerts a JOIN images i ON i.image_id=a.image_id
      WHERE ${ELIGIBLE} ${policy} AND ${DRY}
      AND NOT EXISTS(SELECT 1 FROM spray_decisions d WHERE d.alert_id=a.id)
      AND EXISTS(SELECT 1 FROM pump_controller WHERE id=1 AND seen_at>?)
      AND NOT EXISTS(SELECT 1 FROM pump_runs WHERE state IN ${ACTIVE_PUMP_STATES})
      ORDER BY a.triggered_at DESC,a.id LIMIT 1`)
      .bind(now, decision, actor, now, runId, now - FRESH_MS, now,
        ...(automatic ? [now - FRESH_MS, now, now - COOLDOWN_MS] : [id]), now - PUMP_LEASE_MS),
    db.prepare(`${RAIN_GUARD} INSERT INTO pump_runs
      (id,mode,seconds,requested_by,requested_at,state,expires_at,rain_message_id)
      SELECT run_id,'spray',?,?,?,'queued',?,(SELECT message_id FROM guard) FROM spray_decisions WHERE run_id=?`)
      .bind(now, SECONDS, actor, now, now + PUMP_LEASE_MS, runId),
  ]);
  return blocked.results[0]?.reason_code;
}

export async function decideSpray(env, id, account, body, fail) {
  const current = await sprayDecision(env, id, account);
  if (!current) throw fail(404, "Không tìm thấy cảnh báo sâu hại.");
  if (body?.decision !== "reject" && (body?.decision !== "approve" || body.water_confirmed !== true)) {
    throw fail(422, "Chọn từ chối hoặc xác nhận phun thử bằng nước sạch.");
  }
  if (current.decision) return current;
  const now = Date.now();
  if (body.decision === "reject") {
    await env.DB.prepare(`INSERT OR IGNORE INTO spray_decisions(alert_id,decision,decided_by,decided_at)
      VALUES(?,'rejected',?,?)`).bind(id, account.username, now).run();
  } else {
    if (!current.eligible) throw fail(409, "Cảnh báo đã quá 5 phút hoặc ảnh không còn khả dụng.");
    if (!demoEnabled(env)) throw fail(409, "Bộ phun nước thử chưa được cấu hình trên máy chủ.", "DEMO_DISABLED");
    const code = await enqueue(env, { id, actor: account.username, automatic: false, now });
    if (code) throw fail(409, rainReason[code], code);
  }
  const result = await sprayDecision(env, id, account);
  if (!result.decision) throw fail(409, "Bộ điều khiển đang bận hoặc ngoại tuyến. Chưa tạo lệnh phun.");
  return result;
}

export async function runAutomaticSpray(env) {
  if (!demoEnabled(env)) return;
  const settings = await env.DB.prepare("SELECT automatic FROM spray_settings WHERE id=1").first();
  if (settings?.automatic !== 1) return;
  const now = Date.now();
  const candidate = await env.DB.prepare(`SELECT 1
    FROM plant_health_alerts a JOIN images i ON i.image_id=a.image_id
    WHERE ${ELIGIBLE} AND ${AUTO_ELIGIBLE}
      AND NOT EXISTS(SELECT 1 FROM spray_decisions WHERE alert_id=a.id)
      AND NOT EXISTS(SELECT 1 FROM spray_block_log WHERE alert_id=a.id AND source='automatic')
    LIMIT 1`).bind(now - FRESH_MS, now, now - FRESH_MS, now).first();
  if (!candidate) return;
  await enqueue(env, { actor: "automatic", automatic: true, now });
}
