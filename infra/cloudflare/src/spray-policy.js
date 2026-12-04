const FRESH_MS = 5 * 60000;
const COOLDOWN_MS = 15 * 60000;
const QUEUE_MS = 10000;
const SECONDS = 5;
const ELIGIBLE = "a.kind='pest' AND a.triggered_at BETWEEN ? AND ? AND i.deleted_at IS NULL";

function enabledOnServer(env) {
  return env.SPRAY_WATER_DEMO === "1" && Boolean(env.PUMP_DEVICE_TOKEN);
}

export async function spraySettings(env, account) {
  const row = await env.DB.prepare("SELECT automatic FROM spray_settings WHERE id=1").first();
  return { automatic: row.automatic === 1, available: enabledOnServer(env),
    can_manage: account.role === "admin", seconds: SECONDS, cooldown_minutes: COOLDOWN_MS / 60000 };
}

export async function setSpraySettings(env, account, body, fail) {
  if (typeof body?.automatic !== "boolean" || (body.automatic && body.water_confirmed !== true)) {
    throw fail(422, "Xác nhận bộ phun thử đang sử dụng nước sạch.");
  }
  if (body.automatic && !enabledOnServer(env)) throw fail(409, "Chế độ phun nước tự động chưa được mở trên máy chủ.");
  const db = env.DB;
  const now = Date.now();
  const changes = [db.prepare("UPDATE spray_settings SET automatic=?,changed_at=? WHERE id=1 AND automatic<>?")
    .bind(+body.automatic, now, +body.automatic)];
  if (!body.automatic) {
    changes.push(db.prepare(`UPDATE pump_runs SET
      state=CASE WHEN state='queued' THEN 'stopped' ELSE 'stopping' END,
      ended_at=CASE WHEN state='queued' THEN ? ELSE NULL END
      WHERE state IN ('queued','claimed','running') AND id IN
        (SELECT run_id FROM spray_decisions WHERE decision='automatic')`).bind(now));
  }
  await db.batch(changes);
  return spraySettings(env, account);
}

export async function sprayDecision(env, id, account) {
  const now = Date.now();
  const alert = await env.DB.prepare(`SELECT
    CASE WHEN i.deleted_at IS NULL THEN i.image_id END AS image_id,
    (${ELIGIBLE} AND i.image_id IS NOT NULL) AS eligible,
    d.decision,d.decided_at,d.decided_by,d.run_id,
    CASE WHEN r.state IN ('queued','claimed','running','stopping') AND r.expires_at<=?
      THEN 'expired' ELSE r.state END AS run_state
    FROM plant_health_alerts a LEFT JOIN images i ON i.image_id=a.image_id
    LEFT JOIN spray_decisions d ON d.alert_id=a.id LEFT JOIN pump_runs r ON r.id=d.run_id
    WHERE a.id=? AND a.kind='pest'`).bind(now - FRESH_MS, now, now, id).first();
  if (!alert) return null;
  return { ...alert, can_manage: account.role === "admin", seconds: SECONDS };
}

async function enqueue(env, { id, actor, automatic, now }) {
  const db = env.DB;
  const runId = crypto.randomUUID();
  const policy = automatic ? `AND i.source='hardware' AND i.received_at>=? AND EXISTS(SELECT 1 FROM spray_settings
    WHERE id=1 AND automatic=1 AND changed_at<=a.triggered_at)
    AND NOT EXISTS(SELECT 1 FROM spray_decisions WHERE decision='automatic' AND decided_at>?)` : "AND a.id=?";
  const decision = automatic ? "automatic" : "approved";
  await db.batch([
    db.prepare(`UPDATE pump_runs SET state='expired',ended_at=?
      WHERE state IN ('queued','claimed','running','stopping') AND expires_at<=?`).bind(now, now),
    db.prepare(`INSERT OR IGNORE INTO spray_decisions(alert_id,decision,decided_by,decided_at,run_id)
      SELECT a.id,?,?,?,? FROM plant_health_alerts a JOIN images i ON i.image_id=a.image_id
      WHERE ${ELIGIBLE} ${policy}
      AND NOT EXISTS(SELECT 1 FROM spray_decisions d WHERE d.alert_id=a.id)
      AND EXISTS(SELECT 1 FROM pump_controller WHERE id=1 AND seen_at>?)
      AND NOT EXISTS(SELECT 1 FROM pump_runs WHERE state IN ('queued','claimed','running','stopping'))
      ORDER BY a.triggered_at DESC,a.id LIMIT 1`)
      .bind(decision, actor, now, runId, now - FRESH_MS, now,
        ...(automatic ? [now - FRESH_MS, now - COOLDOWN_MS] : [id]), now - QUEUE_MS),
    db.prepare(`INSERT INTO pump_runs(id,mode,seconds,requested_by,requested_at,state,expires_at)
      SELECT run_id,'spray',?,?,?,'queued',? FROM spray_decisions WHERE run_id=?`)
      .bind(SECONDS, actor, now, now + QUEUE_MS, runId),
  ]);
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
    if (!enabledOnServer(env)) throw fail(409, "Bộ phun nước thử chưa được cấu hình trên máy chủ.");
    await enqueue(env, { id, actor: account.username, automatic: false, now });
  }
  const result = await sprayDecision(env, id, account);
  if (!result.decision) throw fail(409, "Bộ điều khiển đang bận hoặc ngoại tuyến. Chưa tạo lệnh phun.");
  return result;
}

export async function runAutomaticSpray(env) {
  if (!enabledOnServer(env)) return;
  await enqueue(env, { actor: "automatic", automatic: true, now: Date.now() });
}
