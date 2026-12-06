import { ADMIN_USERNAME } from "./dashboard-auth.js";

const DAY = 86400000;
const TOKEN_URL = "https://oauth2.googleapis.com/token";
const encoder = new TextEncoder();
let accessToken;

export function mobilePushConfigured(env) {
  return Boolean(env.FCM_PROJECT_ID && env.FCM_CLIENT_EMAIL && env.FCM_PRIVATE_KEY);
}

function base64Url(bytes) {
  return btoa(String.fromCharCode(...bytes)).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}

async function refreshAccessToken(env) {
  const now = Math.floor(Date.now() / 1000);
  const unsigned = [
    { alg: "RS256", typ: "JWT" },
    { iss: env.FCM_CLIENT_EMAIL, aud: TOKEN_URL, iat: now, exp: now + 3600,
      scope: "https://www.googleapis.com/auth/firebase.messaging" },
  ].map(value => base64Url(encoder.encode(JSON.stringify(value)))).join(".");
  const pem = env.FCM_PRIVATE_KEY.replace(/-----[^-]+-----|\s|\\n/g, "");
  const key = await crypto.subtle.importKey("pkcs8", Uint8Array.from(atob(pem), char => char.charCodeAt(0)),
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["sign"]);
  const signature = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, encoder.encode(unsigned));
  const response = await fetch(TOKEN_URL, {
    method: "POST",
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion: unsigned + "." + base64Url(new Uint8Array(signature)),
    }),
    signal: AbortSignal.timeout(8000),
  });
  const data = await response.json();
  if (!response.ok || !data.access_token) throw new Error("FCM authorization failed");
  return { value: data.access_token, expiresAt: Date.now() + data.expires_in * 1000 };
}

async function getAccessToken(env) {
  if (accessToken?.email === env.FCM_CLIENT_EMAIL && accessToken.expiresAt > Date.now() + 60000) {
    return accessToken.value;
  }
  const token = await refreshAccessToken(env);
  accessToken = { ...token, email: env.FCM_CLIENT_EMAIL };
  return token.value;
}

async function send(env, device, alertId, actionable = false, batchToken, pumpEvent) {
  let outcome = "retry";
  try {
    const body = pumpEvent?.title ?? (alertId ? "Có cảnh báo mới trong vườn." : "Bạn đã nhận được thông báo thử.");
    const data = pumpEvent
      ? { type: "pump", eventId: pumpEvent.id, body, ...(pumpEvent.alert_id && { alertId: pumpEvent.alert_id }) }
      : alertId ? { type: "alert", alertId, ...(actionable && { sprayActions: "1" }) } : { type: "test" };
    const response = await fetch(
      `https://fcm.googleapis.com/v1/projects/${encodeURIComponent(env.FCM_PROJECT_ID)}/messages:send`, {
        method: "POST",
        headers: { Authorization: "Bearer " + (batchToken ?? await getAccessToken(env)), "Content-Type": "application/json" },
        body: JSON.stringify({ message: {
          fid: device.fid,
          ...(!actionable && { notification: { title: "PTIT Garden", body } }),
          data,
          android: { ttl: "300s", priority: "high",
            ...(!actionable && { notification: { tag: pumpEvent?.id ?? alertId ?? "test" } }) },
        } }),
        signal: AbortSignal.timeout(8000),
      },
    );
    if (response.ok) {
      await response.body?.cancel();
      return "accepted";
    }
    const failure = await response.json().catch(() => ({}));
    const code = failure.error?.details?.find(detail =>
      detail["@type"] === "type.googleapis.com/google.firebase.fcm.v1.FcmError")?.errorCode;
    if (code === "UNREGISTERED") {
      await env.DB.prepare("DELETE FROM mobile_push_devices WHERE id=? AND fid=?")
        .bind(device.id, device.fid).run();
      return "removed";
    }
    console.warn("FCM rejected message", response.status, failure.error?.status ?? "unknown");
    if (![401, 403, 429].includes(response.status) && response.status < 500) outcome = "failed";
    if (response.status === 401) accessToken = undefined;
  } catch (error) {
    console.error("FCM delivery request failed", error?.name);
  }
  return outcome;
}

export async function mobilePushAction(env, account, method, body, fail) {
  const configured = mobilePushConfigured(env);
  if (method === "GET") return { configured };
  const installationId = body?.installation_id;
  if (typeof installationId !== "string" || !/^[a-f0-9]{32}$/.test(installationId)) {
    throw fail(422, "Mã cài đặt không hợp lệ.");
  }
  const db = env.DB;
  if (method === "DELETE") {
    await db.prepare("DELETE FROM mobile_push_devices WHERE installation_id=? AND owner=?")
      .bind(installationId, account.username).run();
    return { subscribed: false };
  }
  if (!configured) throw fail(503, "Máy chủ chưa cấu hình Firebase.");
  const now = Date.now();
  if (method === "PUT") {
    const fid = body?.fid;
    if (typeof fid !== "string" || !/^[A-Za-z0-9_-]{22}$/.test(fid)) {
      throw fail(422, "Mã nhận FCM không hợp lệ.");
    }
    await db.batch([
      db.prepare(`DELETE FROM mobile_push_devices WHERE
        (installation_id=? AND owner<>?) OR (fid=? AND installation_id<>?)`)
        .bind(installationId, account.username, fid, installationId),
      db.prepare(`INSERT INTO mobile_push_devices(id,installation_id,owner,fid,enabled_at)
        VALUES(?,?,?,?,?) ON CONFLICT(installation_id) DO UPDATE SET fid=excluded.fid`)
        .bind(crypto.randomUUID(), installationId, account.username, fid, now),
      ...(env.SPRAY_ACTION_NOTIFICATIONS === "1" ? [
        body.action_notifications === true && account.role === "admin"
          ? db.prepare("INSERT OR IGNORE INTO mobile_spray_actions VALUES(?)").bind(installationId)
          : db.prepare("DELETE FROM mobile_spray_actions WHERE installation_id=?").bind(installationId),
      ] : []),
    ]);
    return { subscribed: true };
  }
  const device = await db.prepare(`UPDATE mobile_push_devices SET test_at=?
    WHERE installation_id=? AND owner=? AND (test_at IS NULL OR test_at<=?) RETURNING id,fid`)
    .bind(now, installationId, account.username, now - 30000).first();
  if (!device) throw fail(409, "Hãy bật thông báo hoặc chờ 30 giây để thử lại.");
  const status = await send(env, device, null);
  console.info("FCM test outcome", status);
  return { status };
}

async function deliverAlert(env, row, now, token) {
  const claim = crypto.randomUUID();
  const db = env.DB;
  const job = await db.prepare(`UPDATE mobile_push_deliveries
    SET claim=?,attempts=attempts+1,next_attempt_at=?
    WHERE device_id=? AND alert_id=? AND completed_at IS NULL AND next_attempt_at<=?
    RETURNING attempts`).bind(claim, now + 60000, row.device_id, row.alert_id, now).first();
  if (!job) return;
  const device = await db.prepare("SELECT id,fid,installation_id FROM mobile_push_devices WHERE id=?").bind(row.device_id).first();
  if (!device) return;
  const pumpEvent = row.alert_id.startsWith("pump:") ? await db.prepare(
    "SELECT id,alert_id,title FROM pump_events WHERE id=?").bind(row.alert_id.slice(5)).first() : null;
  const actionable = !pumpEvent && env.SPRAY_ACTION_NOTIFICATIONS === "1" && Boolean(await db.prepare(`
    SELECT 1 FROM mobile_spray_actions WHERE installation_id=?
    AND EXISTS(SELECT 1 FROM plant_health_alerts a JOIN images i ON i.image_id=a.image_id
      WHERE a.id=? AND a.kind='pest' AND i.deleted_at IS NULL
      AND NOT EXISTS(SELECT 1 FROM spray_decisions WHERE alert_id=a.id))`)
    .bind(device.installation_id, row.alert_id).first());
  const outcome = await send(env, device, row.alert_id, actionable, token, pumpEvent);
  await db.prepare(`UPDATE mobile_push_deliveries SET claim=NULL,completed_at=?,next_attempt_at=?
    WHERE device_id=? AND alert_id=? AND claim=?`).bind(
    outcome !== "retry" || job.attempts >= 4 ? Date.now() : null,
    Date.now() + job.attempts * 60000, row.device_id, row.alert_id, claim,
  ).run();
}

export async function deliverMobileAlerts(env) {
  if (!mobilePushConfigured(env)) return;
  const db = env.DB;
  const now = Date.now();
  await db.batch([
    db.prepare("DELETE FROM mobile_push_deliveries WHERE created_at<?").bind(now - DAY),
    db.prepare(`INSERT OR IGNORE INTO mobile_push_deliveries(device_id,alert_id,created_at,next_attempt_at)
      SELECT d.id,a.id,a.triggered_at,?
      FROM garden_alerts a JOIN mobile_push_devices d ON d.enabled_at<=a.triggered_at
      WHERE a.triggered_at BETWEEN ? AND ?`).bind(now, now - DAY, now),
    db.prepare(`INSERT OR IGNORE INTO mobile_push_deliveries(device_id,alert_id,created_at,next_attempt_at)
      SELECT d.id,'pump:'||e.id,e.triggered_at,? FROM pump_events e
      JOIN mobile_push_devices d ON d.enabled_at<=e.triggered_at AND d.owner=?
      WHERE e.triggered_at BETWEEN ? AND ?`).bind(now, ADMIN_USERNAME, now - DAY, now),
  ]);
  const { results } = await db.prepare(`SELECT device_id,alert_id FROM mobile_push_deliveries
    WHERE completed_at IS NULL AND next_attempt_at<=? ORDER BY next_attempt_at LIMIT 8`).bind(now).all();
  if (!results.length) return;
  const token = await getAccessToken(env);
  await Promise.all(results.map(row => deliverAlert(env, row, now, token)));
}
