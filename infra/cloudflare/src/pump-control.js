const ACTIVE = "('queued','claimed','running','stopping')";
const LEASE_MS = 10000;

async function expire(db, now) {
  await db.prepare(`UPDATE pump_runs SET state='expired', ended_at=?
    WHERE state IN ${ACTIVE} AND expires_at<=?`).bind(now, now).run();
}

export async function readPumps(db) {
  const now = Date.now();
  await expire(db, now);
  const [controller, irrigation, spray] = await db.batch([
    db.prepare("SELECT seen_at FROM pump_controller WHERE id=1"),
    ...["irrigation", "spray"].map(mode => db.prepare(
      "SELECT * FROM pump_runs WHERE mode=? ORDER BY requested_at DESC LIMIT 20").bind(mode)),
  ]);
  return {
    online: now - (controller.results[0]?.seen_at ?? 0) < LEASE_MS,
    irrigation: irrigation.results,
    spray: spray.results,
  };
}

export async function changePump(db, mode, body, account, fail) {
  const now = Date.now();
  await expire(db, now);
  if (body?.action === "stop") {
    await db.prepare(`UPDATE pump_runs SET
      state=CASE WHEN state='queued' THEN 'stopped' ELSE 'stopping' END,
      ended_at=CASE WHEN state='queued' THEN ? ELSE NULL END
      WHERE mode=? AND state IN ${ACTIVE}`).bind(now, mode).run();
    return readPumps(db);
  }
  if (body?.action !== "start" || !Number.isInteger(body.seconds) || body.seconds < 1 ||
      body.seconds > 30 || (mode === "spray" && body.confirmed !== true)) {
    throw fail(422, "Chọn thời lượng 1–30 giây và xác nhận trước khi phun thử.");
  }
  const result = await db.prepare(`INSERT OR IGNORE INTO pump_runs
    (id,mode,seconds,requested_by,requested_at,state,expires_at)
    SELECT ?,?,?,?,?,'queued',? FROM pump_controller WHERE id=1 AND seen_at>?`)
    .bind(crypto.randomUUID(), mode, body.seconds, account.username, now, now + LEASE_MS, now - LEASE_MS).run();
  if (!result.meta.changes) {
    throw fail(409, "Bộ điều khiển chưa kết nối hoặc đang có lệnh tưới / phun.");
  }
  return readPumps(db);
}

export async function pollPumps(db, body, fail) {
  const now = Date.now();
  if (!body || !["idle","running","completed","stopped"].includes(body.state) ||
      (body.state !== "idle" && !/^[a-f0-9-]{36}$/.test(body.id ?? ""))) {
    throw fail(422, "Phản hồi bộ điều khiển không hợp lệ.");
  }
  await expire(db, now);
  await db.prepare(`INSERT INTO pump_controller(id,seen_at) VALUES(1,?)
    ON CONFLICT(id) DO UPDATE SET seen_at=excluded.seen_at`).bind(now).run();
  if (body.state === "running") {
    const run = await db.prepare(`UPDATE pump_runs SET state='running'
      WHERE id=? AND state IN ('claimed','running') AND expires_at>? RETURNING id`)
      .bind(body.id, now).first();
    return { action: run ? "continue" : "stop" };
  }
  if (body.state !== "idle") {
    await db.prepare(`UPDATE pump_runs SET state=?,ended_at=?
      WHERE id=? AND state IN ('claimed','running','stopping')`)
      .bind(body.state, now, body.id).run();
    return { action: "idle" };
  }
  const run = await db.prepare(`UPDATE pump_runs SET
    state='claimed', expires_at=?+seconds*1000
    WHERE state='queued' AND expires_at>? RETURNING id,mode,seconds`)
    .bind(now + LEASE_MS, now).first();
  return run ? { action: "start", ...run } : { action: "idle" };
}
