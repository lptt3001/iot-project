import assert from "node:assert/strict";
import { generateKeyPairSync, timingSafeEqual, verify } from "node:crypto";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import worker from "../infra/cloudflare/src/worker.js";
import { deliverMobileAlerts } from "../infra/cloudflare/src/mobile-push.js";
import { runAutomaticSpray } from "../infra/cloudflare/src/spray-policy.js";

test("Android account permissions, FCM test, alert delivery and detail", async t => {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  db.exec("PRAGMA foreign_keys=ON");
  for (const file of ["schema", "alerts", "auth", "register", "plant-health", "pwa", "mobile-push", "spray-policy", "spray-policy"]) {
    db.exec(readFileSync(new URL(`../infra/cloudflare/${file}.sql`, import.meta.url), "utf8"));
  }
  const env = {
    DASHBOARD_PASSWORD: "local-test-admin-password",
    DASHBOARD_ACCOUNT_PEPPER: "local-test-only-pepper-for-account-verifiers",
    DB: {
      prepare(sql) {
        const statement = db.prepare(sql);
        const make = args => ({
          bind: (...values) => make(values),
          run: () => ({ meta: statement.run(...args) }),
          first: column => {
            const result = statement.get(...args);
            return column ? result?.[column] ?? null : result ?? null;
          },
          all: () => ({ results: statement.all(...args) }),
        });
        return make([]);
      },
      batch(statements) {
        db.exec("BEGIN");
        try {
          const results = statements.map(statement => statement.all());
          db.exec("COMMIT");
          return results;
        } catch (error) {
          db.exec("ROLLBACK");
          throw error;
        }
      },
    },
  };
  // Cloudflare Workers supplies this operation on SubtleCrypto.
  Object.defineProperty(crypto.subtle, "timingSafeEqual", {
    configurable: true, value: (a, b) => timingSafeEqual(new Uint8Array(a), new Uint8Array(b)),
  });
  t.after(() => { delete crypto.subtle.timingSafeEqual; });
  async function call(path, { method = "GET", cookie, body, csrf = true } = {}) {
    const headers = new Headers();
    if (csrf && method !== "GET") headers.set("X-Garden-Request", "1");
    if (cookie) headers.set("Cookie", cookie);
    if (body) headers.set("Content-Type", "application/json");
    return worker.fetch(new Request("https://garden.example" + path, {
      method, headers, body: body ? JSON.stringify(body) : undefined,
    }), env, {});
  }
  async function login(body) {
    const result = await call("/api/login", { method: "POST", body });
    assert.equal(result.status, 200, await result.clone().text());
    return result.headers.get("Set-Cookie").split(";")[0];
  }

  assert.equal((await call("/api/dashboard")).status, 401);
  assert.equal((await call("/api/mobile-push")).status, 401);
  const admin = await login({ username: "garden", password: env.DASHBOARD_PASSWORD });
  const memberLogin = { username: "gardener", password: "local-test-member-password" };
  assert.equal((await call("/api/register", { method: "POST", body: memberLogin })).status, 201);
  assert.equal((await call("/api/login", { method: "POST", body: memberLogin })).status, 403);
  db.prepare("UPDATE dashboard_accounts SET approved_at=? WHERE username=?").run(Date.now(), memberLogin.username);
  const member = await login(memberLogin);
  assert.equal((await (await call("/api/dashboard", { cookie: admin })).json()).account.role, "admin");
  assert.equal((await (await call("/api/dashboard", { cookie: member })).json()).account.role, "member");
  assert.equal((await call("/api/pumps", { cookie: member })).status, 200);
  const irrigation = { method: "POST", body: { action: "start", seconds: 5 } };
  assert.equal((await call("/api/pumps/irrigation", { ...irrigation, cookie: member })).status, 403);
  assert.equal((await call("/api/pumps/irrigation", { ...irrigation, cookie: admin, csrf: false })).status, 403);
  db.prepare("INSERT INTO pump_controller VALUES(1,?)").run(Date.now());
  assert.equal((await call("/api/pumps/spray", { ...irrigation, cookie: admin })).status, 422);
  const started = await call("/api/pumps/irrigation", { ...irrigation, cookie: admin });
  assert.equal((await started.json()).irrigation[0].state, "queued");
  const stopped = await call("/api/pumps/irrigation", {
    method: "POST", body: { action: "stop" }, cookie: admin,
  });
  assert.equal((await stopped.json()).irrigation[0].state, "stopped");

  const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  Object.assign(env, {
    FCM_PROJECT_ID: "local-fcm-test",
    FCM_CLIENT_EMAIL: "worker@test.invalid",
    FCM_PRIVATE_KEY: privateKey.export({ type: "pkcs8", format: "pem" }),
  });
  const requests = [];
  let nextSend;
  t.mock.method(globalThis, "fetch", async (url, options) => {
    if (url === "https://oauth2.googleapis.com/token") {
      const [header, claims, signature] = options.body.get("assertion").split(".");
      assert.equal(JSON.parse(Buffer.from(claims, "base64url")).iss, env.FCM_CLIENT_EMAIL);
      assert(verify("RSA-SHA256", Buffer.from(header + "." + claims), publicKey, Buffer.from(signature, "base64url")));
      return Response.json({ access_token: "test-oauth-token", expires_in: 3600 });
    }
    assert.equal(url, "https://fcm.googleapis.com/v1/projects/local-fcm-test/messages:send");
    assert.equal(options.headers.Authorization, "Bearer test-oauth-token");
    requests.push(JSON.parse(options.body).message);
    return nextSend?.clone() ?? Response.json({ name: "mock-message" });
  });

  const device = { installation_id: "a".repeat(32), fid: "a".repeat(22) };
  assert.equal((await call("/api/mobile-push", { method: "PUT", cookie: member, body: device, csrf: false })).status, 403);
  const register = body => call("/api/mobile-push", { method: "PUT", cookie: member, body });
  assert.equal((await register(device)).status, 200);
  const rotate = { ...device, fid: "b".repeat(22) };
  assert.equal((await register(rotate)).status, 200);
  assert.equal(db.prepare("SELECT count(*) AS n FROM mobile_push_devices").get().n, 1);
  const sendTest = cookie => call("/api/mobile-push/test", { method: "POST", cookie, body: device });
  assert.equal((await sendTest(admin)).status, 409);
  assert.equal((await (await sendTest(member)).json()).status, "accepted");
  assert.equal(requests[0].fid, rotate.fid);
  assert.deepEqual(requests[0].data, { type: "test" });
  assert.equal((await sendTest(member)).status, 409);

  const alert = db.prepare("INSERT INTO cloud_alerts(id,rule_id,title,message,triggered_at) VALUES(?,'temperature',?,?,?)");
  const enabledAt = db.prepare("SELECT enabled_at FROM mobile_push_devices").get().enabled_at;
  alert.run("old-alert", "Cảnh báo cũ", "Đã có trước khi đăng ký", enabledAt - 1);
  alert.run("new-alert", "Nhiệt độ cao", "Nội dung D1", Date.now());
  await Promise.all([deliverMobileAlerts(env), deliverMobileAlerts(env)]);
  assert.deepEqual(requests.map(message => message.data), [
    { type: "test" }, { type: "alert", alertId: "new-alert" },
  ]);
  assert.equal((await (await call("/api/alerts", { cookie: member })).json()).total, 2);
  assert.equal((await (await call("/api/alerts/new-alert", { cookie: member })).json()).message, "Nội dung D1");

  env.SPRAY_ACTION_NOTIFICATIONS = "1";
  const settings = (cookie, automatic) => call("/api/spray/settings", {
    method: "PUT", cookie, body: { automatic, water_confirmed: true },
  });
  const decide = (id, cookie, decision) => call("/api/alerts/" + id + "/spray", {
    method: "POST", cookie, body: { decision, water_confirmed: true },
  });
  function pest(id, source = "hardware", at = Date.now(), received = at) {
    db.prepare("INSERT INTO images(image_id,received_at,jpeg,source) VALUES(?,?,x'ffd8ffd9',?)")
      .run(id, received, source);
    db.prepare(`INSERT INTO plant_health_alerts(id,event_key,kind,image_id,title,message,details,triggered_at,next_attempt_at)
      VALUES(?,?,'pest',?,'Sâu hại','Kiểm tra ảnh','{}',?,?)`).run(id, "pest:" + id, id, at, at);
  }
  const pumpCount = () => db.prepare("SELECT count(*) n FROM pump_runs WHERE mode='spray'").get().n;
  const approveFirst = () => decide("approval", admin, "approve");
  assert.equal((await settings(admin, true)).status, 409);
  env.SPRAY_WATER_DEMO = "1";
  env.PUMP_DEVICE_TOKEN = "local-pump";
  const adapter = (await call("/api/spray/settings", { cookie: member })).json();
  assert.equal((await adapter).automatic, false);
  assert.equal((await settings(member, true)).status, 403);
  assert.equal((await register({ ...rotate, action_notifications: true })).status, 200);
  const adminDevice = { installation_id: "c".repeat(32), fid: "c".repeat(22), action_notifications: true };
  assert.equal((await call("/api/mobile-push", { method: "PUT", cookie: admin, body: adminDevice })).status, 200);
  pest("approval");
  await deliverMobileAlerts(env);
  const actionable = requests.find(r => r.fid === adminDevice.fid);
  assert.equal(actionable.notification, undefined);
  assert.deepEqual(actionable.data, { type: "alert", alertId: "approval", sprayActions: "1" });
  assert.ok(requests.find(r => r.fid === rotate.fid && r.data.alertId === "approval").notification);
  assert.equal((await decide("approval", member, "approve")).status, 403);
  db.prepare("UPDATE pump_controller SET seen_at=?").run(Date.now() - 60000);
  assert.equal((await approveFirst()).status, 409);
  assert.equal(pumpCount(), 0);
  db.prepare("UPDATE pump_controller SET seen_at=?").run(Date.now());
  assert.equal((await (await approveFirst()).json()).decision, "approved");
  assert.equal((await (await approveFirst()).json()).decision, "approved");
  assert.equal(pumpCount(), 1);
  await call("/api/pumps/spray", { method: "POST", cookie: admin, body: { action: "stop" } });
  pest("reject");
  assert.equal((await (await decide("reject", admin, "reject")).json()).decision, "rejected");
  assert.equal((await (await decide("reject", admin, "approve")).json()).decision, "rejected");
  pest("older", "hardware", Date.now() - 30000);
  assert.equal((await settings(admin, true)).status, 200);
  pest("uploaded", "upload");
  pest("old-photo", "hardware", Date.now(), Date.now() - 600000);
  await runAutomaticSpray(env);
  assert.equal(pumpCount(), 1);
  pest("new-hardware");
  await Promise.all([runAutomaticSpray(env), runAutomaticSpray(env)]);
  assert.equal(pumpCount(), 2);
  assert.equal((await (await call("/api/alerts/new-hardware/spray", { cookie: admin })).json()).decision, "automatic");
  assert.equal((await settings(admin, false)).status, 200);
  assert.equal(db.prepare("SELECT state FROM pump_runs WHERE requested_by='automatic'").get().state, "stopped");

  nextSend = Response.json({ error: { details: [{
    "@type": "type.googleapis.com/google.firebase.fcm.v1.FcmError", errorCode: "UNREGISTERED",
  }] } }, { status: 404 });
  alert.run("expired-device-alert", "Nhiệt độ cao", "Nội dung D1", Date.now());
  await deliverMobileAlerts(env);
  assert.equal(db.prepare("SELECT count(*) AS n FROM mobile_push_devices").get().n, 0);
  assert.equal(db.prepare("SELECT count(*) AS n FROM mobile_push_deliveries").get().n, 0);
  assert.equal((await call("/api/logout", { method: "POST", cookie: member })).status, 200);
  assert.equal((await call("/api/alerts/new-alert", { cookie: member })).status, 401);
});
