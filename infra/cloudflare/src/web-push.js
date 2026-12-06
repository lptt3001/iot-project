import webpush from "web-push";
import { ADMIN_USERNAME } from "./dashboard-auth.js";

export function pushConfigured(env) {
  return Boolean(env.VAPID_PUBLIC_KEY && env.VAPID_PRIVATE_KEY && env.VAPID_SUBJECT);
}

function endpointOf(value) {
  if (typeof value !== "string" || value.length > 1800) return null;
  let url;
  try { url = new URL(value); } catch { return null; }
  const provider = url.hostname === "fcm.googleapis.com" ||
    url.hostname === "web.push.apple.com" || url.hostname.endsWith(".push.apple.com") ||
    url.hostname === "updates.push.services.mozilla.com" ||
    url.hostname.endsWith(".notify.windows.com");
  return provider && url.protocol === "https:" && !url.port && !url.username &&
    !url.password && !url.hash ? url.href : null;
}

export async function pushAction(env, account, action, body, fail) {
  const endpoint = endpointOf(body?.endpoint);
  if (!endpoint) throw fail(422, "Địa chỉ Web Push không hợp lệ.");
  const db = env.DB;
  if (action === "DELETE") {
    await db.prepare("DELETE FROM push_subscriptions WHERE endpoint=? AND owner=?")
      .bind(endpoint, account.username).run();
    return { subscribed: false };
  }
  if (action === "status") {
    return { subscribed: Boolean(await db.prepare(
      "SELECT 1 FROM push_subscriptions WHERE endpoint=? AND owner=?")
      .bind(endpoint, account.username).first()) };
  }
  if (!pushConfigured(env)) throw fail(503, "Máy chủ chưa cấu hình Web Push.");
  const now = Date.now();
  if (action === "POST") {
    const { p256dh, auth } = body?.keys ?? {};
    if (typeof p256dh !== "string" || typeof auth !== "string" ||
        !/^[A-Za-z0-9_-]{87}$/.test(p256dh) || !/^[A-Za-z0-9_-]{22}$/.test(auth)) {
      throw fail(422, "Khóa đăng ký Web Push không hợp lệ.");
    }
    await db.batch([
      db.prepare("DELETE FROM push_subscriptions WHERE endpoint=? AND owner<>?").bind(endpoint, account.username),
      db.prepare(`INSERT INTO push_subscriptions(endpoint,owner,p256dh,auth,enabled_at)
        VALUES(?,?,?,?,?) ON CONFLICT(endpoint) DO UPDATE SET p256dh=excluded.p256dh,auth=excluded.auth`)
        .bind(endpoint, account.username, p256dh, auth, now),
    ]);
    return { subscribed: true };
  }
  const key = "test:" + Math.floor(now / 30000);
  const result = await db.prepare(`INSERT OR IGNORE INTO push_deliveries
    (event_key,endpoint,title,created_at,next_attempt_at)
    SELECT ?,endpoint,'Thông báo thử PTIT Garden',?,? FROM push_subscriptions
    WHERE endpoint=? AND owner=?`).bind(key, now, now, endpoint, account.username).run();
  if (!result.meta.changes) throw fail(409, "Hãy bật nhận thông báo hoặc chờ 30 giây trước khi gửi lại.");
  return { status: await sendPush(env, endpoint, key) };
}

async function sendPush(env, endpoint, eventKey) {
  const db = env.DB;
  const now = Date.now();
  const claim = crypto.randomUUID();
  const row = await db.prepare(`UPDATE push_deliveries SET
    claim=?, attempts=attempts+1, next_attempt_at=?
    WHERE endpoint=? AND event_key=? AND next_attempt_at<=? AND sent_at IS NULL
      AND failed_at IS NULL AND attempts<4 RETURNING *`)
    .bind(claim, now + 60000, endpoint, eventKey, now).first();
  if (!row) return "pending";
  const subscription = await db.prepare("SELECT * FROM push_subscriptions WHERE endpoint=?").bind(endpoint).first();
  if (!subscription) return "removed";
  let status = 0;
  try {
    const data = webpush.generateRequestDetails(
      { endpoint, keys: { p256dh: subscription.p256dh, auth: subscription.auth } },
      JSON.stringify({ title: "PTIT Garden",
        body: row.event_key.startsWith("alert:") ? "Có cảnh báo mới trong vườn." : row.title, alertId: row.alert_id }),
      { TTL: 300, vapidDetails: {
        subject: env.VAPID_SUBJECT, publicKey: env.VAPID_PUBLIC_KEY, privateKey: env.VAPID_PRIVATE_KEY,
      } },
    );
    const response = await fetch(data.endpoint, { method: "POST", headers: data.headers,
      body: data.body, redirect: "manual", signal: AbortSignal.timeout(8000) });
    status = response.status;
    await response.body?.cancel();
  } catch (error) {
    console.error("Web Push request failed", error?.name);
  }
  const accepted = status >= 200 && status < 300;
  const retry = status === 0 || status === 429 || status >= 500;
  if (status === 404 || status === 410) {
    await db.prepare("DELETE FROM push_subscriptions WHERE endpoint=? AND enabled_at=?")
      .bind(endpoint, subscription.enabled_at).run();
  }
  await db.prepare(`UPDATE push_deliveries SET claim=NULL,sent_at=?,failed_at=?,next_attempt_at=?
    WHERE endpoint=? AND event_key=? AND claim=?`).bind(
    accepted ? now : null, accepted || (retry && row.attempts < 4) ? null : now,
    now + 60000 * row.attempts, endpoint, eventKey, claim).run();
  return accepted ? "accepted" : retry && row.attempts < 4 ? "pending" : "failed";
}

export async function deliverGardenPush(env) {
  if (!pushConfigured(env)) return;
  const now = Date.now();
  const db = env.DB;
  await db.batch([
    db.prepare("DELETE FROM push_deliveries WHERE created_at<?").bind(now - 86400000),
    db.prepare(`INSERT OR IGNORE INTO push_deliveries(event_key,endpoint,title,alert_id,created_at,next_attempt_at)
      SELECT 'alert:'||a.id,s.endpoint,a.title,a.id,a.triggered_at,?
      FROM garden_alerts a JOIN push_subscriptions s ON s.enabled_at<=a.triggered_at
      WHERE a.triggered_at BETWEEN ? AND ?`).bind(now, now - 86400000, now),
    db.prepare(`INSERT OR IGNORE INTO push_deliveries(event_key,endpoint,title,alert_id,created_at,next_attempt_at)
      SELECT 'pump:'||e.id,s.endpoint,e.title,e.alert_id,e.triggered_at,? FROM pump_events e
      JOIN push_subscriptions s ON s.enabled_at<=e.triggered_at AND s.owner=?
      WHERE e.triggered_at BETWEEN ? AND ?`).bind(now, ADMIN_USERNAME, now - 86400000, now),
  ]);
  const { results } = await db.prepare(`SELECT endpoint,event_key FROM push_deliveries
    WHERE sent_at IS NULL AND failed_at IS NULL AND attempts<4 AND next_attempt_at<=?
    ORDER BY next_attempt_at LIMIT 6`).bind(now).all();
  await Promise.all(results.map(row => sendPush(env, row.endpoint, row.event_key)));
}
