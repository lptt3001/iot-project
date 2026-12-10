import assert from "node:assert/strict";
import { generateKeyPairSync, timingSafeEqual, verify } from "node:crypto";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import worker from "../infra/cloudflare/src/worker.js";
import { deliverMobileAlerts } from "../infra/cloudflare/src/mobile-push.js";
import { runAutomaticSpray } from "../infra/cloudflare/src/spray-policy.js";
import { runSchedules } from "../infra/cloudflare/src/device-schedules.js";
import { ledCommand } from "../infra/cloudflare/src/led-control.js";

function fixture(t) {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  db.exec("PRAGMA foreign_keys=ON");
  for (const file of [
    "schema", "alerts", "auth", "register", "plant-health", "pwa", "mobile-push", "spray-policy",
    "pump-water-safety", "rain-do-active-low", "rain-check-on-spray", "pump-runtime-estimates", "led", "device-schedules", "led-schedule-sync", "spray-history-samples", "camera-requests", "automation", "telegram", "telegram-pairing",
    "station-startups", "telegram-recipients",
  ]) {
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
  async function call(path, { method = "GET", cookie, body, csrf = true, token } = {}) {
    const headers = new Headers();
    if (csrf && method !== "GET") headers.set("X-Garden-Request", "1");
    if (cookie) headers.set("Cookie", cookie);
    if (token) headers.set("Authorization", "Bearer " + token);
    if (body) headers.set("Content-Type", "application/json");
    const pending = [];
    const result = await worker.fetch(new Request("https://garden.example" + path, {
      method, headers, body: body ? JSON.stringify(body) : undefined,
    }), env, { waitUntil: promise => pending.push(promise) });
    await Promise.all(pending);
    return result;
  }
  async function login(body) {
    const result = await call("/api/login", { method: "POST", body });
    assert.equal(result.status, 200, await result.clone().text());
    return result.headers.get("Set-Cookie").split(";")[0];
  }
  function pest(id, source = "hardware", at = Date.now(), received = at) {
    db.prepare("INSERT INTO images(image_id,received_at,jpeg,source) VALUES(?,?,x'ffd8ffd9',?)")
      .run(id, received, source);
    db.prepare(`INSERT INTO plant_health_alerts(id,event_key,kind,image_id,title,message,details,triggered_at,next_attempt_at)
      VALUES(?,?,'pest',?,'Sâu hại','Kiểm tra ảnh','{}',?,?)`).run(id, "pest:" + id, id, at, at);
  }
  return { db, env, call, login, pest };
}

async function pumpFixture(t) {
  const { db, env, call, login, pest } = fixture(t);
  let clock = Date.now();
  t.mock.method(Date, "now", () => clock);
  Object.assign(env, { DEVICE_TOKEN: "sample-station", PUMP_DEVICE_TOKEN: "sample-pump", SPRAY_WATER_DEMO: "1" });
  const cookie = await login({ username: "garden", password: env.DASHBOARD_PASSWORD });
  const api = (path, body, method = "POST") => call(path, body ? { cookie, body, method } : { cookie });
  const station = "/device/v1/station-001";
  const poll = async body => {
    const response = await call(station + "/pumps/poll", { method: "POST", body, token: env.PUMP_DEVICE_TOKEN });
    assert.equal(response.status, 200, await response.clone().text());
    return response.json();
  };
  const sample = async (rain, at = clock, id = crypto.randomUUID(), polarity = "rain_do_active_low") => {
    const response = await call(station + "/telemetry", { method: "POST", token: env.DEVICE_TOKEN, body: {
      schema_version: 1, farm_id: "farm-demo", device_id: "station-001", message_id: id,
      observed_at: new Date(at).toISOString(),
      measurements: { temperature_c: 23, ...(rain === undefined ? {} : { rain_do: rain }) },
      ...(polarity ? { [polarity]: true } : {}),
    } });
    assert.equal(response.status, 200, await response.clone().text());
    return response.json();
  };
  const pumps = async () => {
    const response = await api("/api/pumps");
    assert.equal(response.status, 200, await response.clone().text());
    return response.json();
  };
  const start = (mode = "spray", seconds = 5) =>
    api("/api/pumps/" + mode, { action: "start", confirmed: true, seconds });
  const decide = (id, decision = "approve") => api("/api/alerts/" + id + "/spray", { decision, water_confirmed: true });
  const refill = (data = {}) => api("/api/pumps/water/refill", {
    request_id: crypto.randomUUID(), initial_ml: 1100, low_ml: 100, shared: false, ...data,
  });
  const calibrate = (data = {}) => api("/api/pumps/water/calibration", {
    request_id: crypto.randomUUID(), mode: "spray", standard_ms: 5000, samples_ml: [48, 50, 52], linear: true, ...data,
  });
  await poll({ state: "idle" });
  const controller = await pumps();
  assert.equal(controller.online, true);
  assert.equal(controller.seen_at, clock);
  return { db, env, call, api, pest, poll, sample, start, decide, pumps, refill, calibrate,
    advance: ms => { clock += ms; return clock; } };
}

async function code(response, status, expected) {
  const data = await response.json();
  assert.equal(response.status, status, JSON.stringify(data));
  assert.equal(data.code, expected);
  assert.ok(data.detail);
}

test("Latest station sample gates manual, alert and automatic starts while stop and reject remain available", async t => {
  const f = await pumpFixture(t);
  f.pest("unknown-weather");
  await code(await f.decide("unknown-weather"), 409, "RAIN_UNKNOWN");
  f.advance(1000);
  await f.sample(1, undefined, undefined, null);
  await code(await f.decide("unknown-weather"), 409, "RAIN_UNKNOWN");
  await f.decide("unknown-weather", "reject");
  assert.equal((await (await f.api("/api/dashboard")).json()).devices[0].rain_do, null);
  f.advance(1000);
  await f.sample(0, undefined, undefined, "rain_do_active_high");
  assert.equal((await f.pumps()).spray_guard.state, "unchecked");
  assert.equal((await (await f.api("/api/dashboard")).json()).devices[0].rain_do, 1);
  assert.equal((await f.api("/api/spray/settings", { automatic: true, water_confirmed: true }, "PUT")).status, 200);
  f.advance(1000);
  await f.sample(1);
  f.pest("approved-once");
  const approvals = await Promise.all([f.decide("approved-once"), f.decide("approved-once")]);
  const [first, second] = await Promise.all(approvals.map(response => response.json()));
  assert.equal(first.decision, "approved");
  assert.equal(second.run_id, first.run_id);
  assert.equal(first.seconds, 5);
  assert.equal((await f.start("irrigation")).status, 409);
  assert.equal((await f.api("/api/pumps/spray", { action: "stop" })).status, 200);
  f.advance(1000);
  f.pest("notified-while-dry");
  assert.equal((await (await f.api("/api/alerts/notified-while-dry/spray")).json()).spray_guard.state, "unchecked");
  f.advance(1000);
  await f.sample(0);
  await code(await f.start(), 409, "RAIN_WET");
  await code(await f.decide("notified-while-dry"), 409, "RAIN_WET");
  await runAutomaticSpray(f.env);
  await runAutomaticSpray(f.env);
  const blocked = await (await f.api("/api/alerts/notified-while-dry/spray")).json();
  assert.equal(blocked.eligible, 1);
  assert.equal(blocked.decision, null);
  assert.equal(blocked.automatic_block_reason, "RAIN_WET");
  assert.equal(f.db.prepare("SELECT count(*) n FROM spray_block_log WHERE source='automatic'").get().n, 1);
  f.pest("reject-while-wet");
  assert.equal((await (await f.decide("reject-while-wet", "reject")).json()).decision, "rejected");
  assert.equal((await f.start("irrigation")).status, 200);
  assert.equal((await f.api("/api/pumps/irrigation", { action: "stop" })).status, 200);
  assert.equal((await f.pumps()).spray.length, 1);
  f.advance(1000);
  await f.sample(1);
  await runAutomaticSpray(f.env);
  assert.equal((await f.pumps()).spray.length, 1);
  assert.equal((await (await f.decide("notified-while-dry")).json()).decision, "approved");
  f.env.SPRAY_WATER_DEMO = "0";
  await code(await f.start(), 409, "DEMO_DISABLED");
  assert.equal((await f.api("/api/pumps/spray", { action: "stop" })).status, 200);
});

test("Rain age is measured at the station, with a 30-second inclusive boundary and no fallback to stale dry data", async t => {
  const f = await pumpFixture(t);
  const at = f.advance(0);
  const id = crypto.randomUUID();
  await f.sample(1, at, id);
  f.advance(30000);
  await f.poll({ state: "idle" });
  assert.equal((await f.start()).status, 200);
  await f.api("/api/pumps/spray", { action: "stop" });
  f.advance(1);
  assert.equal((await f.sample(1, at, id)).duplicate, true);
  await code(await f.start(), 409, "RAIN_STALE");
  const late = await f.sample(1, at - 1000);
  assert.equal(late.duplicate, false);
  await code(await f.start(), 409, "RAIN_STALE");
  f.pest("no-fallback-to-old-dry");
  await f.sample(undefined);
  await code(await f.decide("no-fallback-to-old-dry"), 409, "RAIN_UNKNOWN");
  f.advance(1000);
  await f.sample("1");
  await code(await f.decide("no-fallback-to-old-dry"), 409, "RAIN_UNKNOWN");
  await f.sample(1, f.advance(0) + 1000);
  await code(await f.decide("no-fallback-to-old-dry"), 409, "RAIN_UNKNOWN");
});

test("Status, telemetry and idle or irrigation polling do not evaluate the spray rain view", async t => {
  const f = await pumpFixture(t);
  let reads = 0;
  f.db.function("count_rain_read", value => { reads++; return value; });
  const view = f.db.prepare("SELECT sql FROM sqlite_master WHERE name='spray_latest_sample'").get().sql;
  f.db.exec("DROP VIEW spray_latest_sample;" +
    view.replace("CASE WHEN", "count_rain_read(CASE WHEN").replace("END AS rain_do", "END) AS rain_do"));

  await f.sample(0);
  f.pest("browsed-alert");
  assert.equal((await f.pumps()).spray_guard.state, "unchecked");
  const alert = await (await f.api("/api/alerts/browsed-alert/spray")).json();
  assert.equal(alert.spray_guard.state, "unchecked");
  await runAutomaticSpray(f.env);
  assert.deepEqual(await f.poll({ state: "idle" }), { action: "idle" });
  assert.equal((await f.start("irrigation")).status, 200);
  const irrigation = await f.poll({ state: "idle" });
  assert.equal(irrigation.mode, "irrigation");
  assert.equal((await f.poll({ state: "running", id: irrigation.id })).action, "continue");
  await f.poll({ state: "completed", id: irrigation.id });
  assert.equal(reads, 0);

  await code(await f.start(), 409, "RAIN_WET");
  assert.ok(reads > 0);
});

test("Only manual spray can start without a rain reading and a recent wet reading still blocks", async t => {
  const f = await pumpFixture(t);
  const guard = (await f.pumps()).spray_guard;
  assert.equal(guard.state, "unchecked");
  assert.equal(guard.allows_start, true);
  assert.equal((await f.start()).status, 200);
  const run = await f.poll({ state: "idle" });
  assert.equal(run.action, "start");
  assert.equal((await f.poll({ state: "running", id: run.id })).action, "continue");
  f.advance(1000);
  await f.sample(0);
  assert.deepEqual(await f.poll({ state: "running", id: run.id }), { action: "stop", reason_code: "RAIN_WET" });
  await f.poll({ state: "stopped", id: run.id, actual_on_ms: 1000 });
  f.advance(1000);
  await f.sample(undefined);
  await code(await f.start(), 409, "RAIN_WET");
  f.advance(1000);
  await f.sample(1);
  f.pest("approved-then-unknown");
  assert.equal((await (await f.decide("approved-then-unknown")).json()).decision, "approved");
  f.advance(1000);
  await f.sample(undefined);
  assert.deepEqual(await f.poll({ state: "idle" }), { action: "idle" });
  assert.equal((await f.pumps()).spray[0].reason_code, "RAIN_UNKNOWN");
});

test("A new wet sample cancels queued spray and requests a stop after delivery with physical outcome kept separate", async t => {
  const f = await pumpFixture(t);
  const dryAt = f.advance(0);
  await f.sample(1);
  const queued = (await (await f.start()).json()).spray[0];
  f.advance(1000);
  await f.sample(0);
  assert.deepEqual(await f.poll({ state: "idle" }), { action: "idle" });
  const canceled = (await f.pumps()).spray.find(run => run.id === queued.id);
  assert.equal(canceled.state, "stopped");
  assert.equal(canceled.claimed_at, null);
  assert.equal(canceled.device_outcome, null);
  assert.equal(canceled.water_ml, 0);
  assert.equal(canceled.reason_code, "RAIN_WET");
  const recovered = f.advance(1000);
  await f.sample(1);
  assert.equal((await f.start("spray", 15)).status, 200);
  const run = await f.poll({ state: "idle" });
  assert.equal(run.action, "start");
  assert.equal((await f.poll({ state: "running", id: run.id })).action, "continue");
  await f.sample(0, dryAt - 1);
  assert.equal((await f.poll({ state: "running", id: run.id })).action, "continue");
  f.advance(1000);
  const wet = await f.sample(0);
  assert.equal((await f.sample(0, f.advance(0), wet.message_id)).duplicate, true);
  const waiting = (await f.pumps()).spray[0];
  assert.equal(waiting.state, "stopping");
  assert.equal(waiting.device_outcome, null);
  assert.ok(waiting.stop_requested_at > recovered);
  assert.equal(waiting.rain_message_id, wet.message_id);
  assert.equal((await f.poll({ state: "running", id: run.id })).action, "stop");
  await f.poll({ state: "completed", id: run.id, actual_on_ms: 15000 });
  await f.poll({ state: "stopped", id: run.id, actual_on_ms: 1200, reason_code: "LOCAL_RAIN" });
  const done = (await f.pumps()).spray[0];
  assert.equal(done.state, "completed");
  assert.equal(done.device_outcome, "completed");
  assert.equal(done.actual_on_ms, 15000);
  assert.equal(done.reason_code, "RAIN_WET");
  assert.equal(f.db.prepare("SELECT count(*) n FROM pump_events WHERE id=?").get("stop-" + run.id).n, 1);
});

test("Poll rechecks expiry of rain during a run and late confirmation stays linked to the old refill", async t => {
  const f = await pumpFixture(t);
  assert.equal((await f.pumps()).water.remaining_runs, null);
  await f.calibrate();
  await f.refill({ initial_ml: 400, low_ml: 200 });
  const dryAt = f.advance(0);
  await f.sample(1, dryAt - 26000);
  assert.equal((await f.start("spray", 20)).status, 200);
  const { id } = await f.poll({ state: "idle" });
  await f.poll({ state: "running", id });
  assert.equal((await f.refill()).status, 409);
  f.advance(4001);
  assert.deepEqual(await f.poll({ state: "running", id }), { action: "stop", reason_code: "RAIN_STALE" });
  f.advance(26000);
  const expired = await f.pumps();
  assert.equal(expired.spray[0].state, "expired");
  assert.equal(expired.spray[0].device_outcome, null);
  assert.equal(expired.water.needs_reconciliation, true);
  const oldRefill = expired.water.refill.id;
  await f.refill();
  await f.poll({ state: "stopped", id, actual_on_ms: 2500, reason_code: "POLL_FAILED" });
  await f.poll({ state: "stopped", id, actual_on_ms: 2500, reason_code: "POLL_FAILED" });
  const late = await f.pumps();
  assert.equal(late.spray[0].state, "expired");
  assert.equal(late.spray[0].device_outcome, "stopped");
  assert.equal(late.water.remaining_ml, 1100);
  assert.deepEqual(
    { ...f.db.prepare("SELECT refill_id,used_ml FROM pump_water_usage WHERE run_id=?").get(id) },
    { refill_id: oldRefill, used_ml: 25 },
  );
});

test("Water ledger uses measured relay time, tracks shared tanks and deduplicates low-water across more than 20 runs", async t => {
  const f = await pumpFixture(t);
  await f.calibrate();
  const recorded = crypto.randomUUID();
  await f.refill({ request_id: recorded, shared: true });
  await f.calibrate({ mode: "irrigation", samples_ml: [10, 10, 10] });
  await f.sample(1);
  assert.equal((await f.start("irrigation")).status, 200);
  const irrigation = await f.poll({ state: "idle" });
  await f.poll({ state: "completed", id: irrigation.id, actual_on_ms: 5000 });
  for (let index = 0; index < 21; index++) {
    f.advance(1);
    await f.sample(1);
    assert.equal((await f.start()).status, 200);
    f.advance(3000);
    const { id } = await f.poll({ state: "idle" });
    f.advance(5000);
    await f.poll({ state: "completed", id, actual_on_ms: 5000 });
    await f.poll({ state: "completed", id, actual_on_ms: 5000 });
  }
  const data = await f.pumps();
  assert.equal(data.spray.length, 20);
  assert.equal(data.water.refill.known_used_ml, 1060);
  assert.equal(data.water.remaining_ml, 40);
  assert.equal(data.water.remaining_runs, 0);
  assert.equal(data.water.low, true);
  assert.equal(f.db.prepare("SELECT count(*) n FROM pump_events WHERE id LIKE 'refill-%'").get().n, 1);
  await f.refill({ request_id: recorded, shared: true });
  assert.equal((await f.pumps()).water.remaining_ml, 40);
  await f.refill({ initial_ml: 500, shared: false });
  assert.equal((await f.pumps()).water.remaining_runs, 10);
  await f.calibrate({ linear: false });
  assert.equal((await f.start()).status, 200);
  const { id } = await f.poll({ state: "idle" });
  await f.poll({ state: "stopped", id, actual_on_ms: 1000, reason_code: "LOCAL_RAIN" });
  let water = (await f.pumps()).water;
  assert.equal(water.needs_reconciliation, true);
  assert.equal(water.refill.known_used_ml, 0);
  assert.equal((await f.start()).status, 200);
  const legacy = await f.poll({ state: "idle" });
  await f.poll({ state: "completed", id: legacy.id });
  water = (await f.pumps()).water;
  assert.equal(water.refill.unresolved_runs, 2);
});

test("A missing pump report deducts measured progress and a late report replaces the estimate", async t => {
  const f = await pumpFixture(t);
  await f.refill({ initial_ml: 500, low_ml: 400 });
  await f.calibrate({ standard_ms: 10000, samples_ml: [100] });
  await f.sample(1);
  assert.equal((await f.start("spray", 30)).status, 200);
  const { id } = await f.poll({ state: "idle" });
  const invalid = await f.call("/device/v1/station-001/pumps/poll", {
    token: f.env.PUMP_DEVICE_TOKEN, method: "POST", body: { state: "running", id, elapsed_on_ms: -1 },
  });
  assert.equal(invalid.status, 422);
  f.advance(12000);
  await f.poll({ state: "running", id, elapsed_on_ms: 12000 });
  await f.poll({ state: "running", id, elapsed_on_ms: 11000 });
  assert.equal((await f.pumps()).water.remaining_ml, 500);

  f.advance(29000);
  await f.poll({ state: "idle" });
  const expired = await f.pumps();
  assert.equal(expired.spray[0].state, "expired");
  assert.equal(expired.spray[0].observed_on_ms, 12000);
  assert.equal(expired.spray[0].water_ml, null);
  assert.equal(expired.spray[0].estimated_water_ml, 120);
  assert.equal(expired.water.remaining_ml, 380);
  assert.equal(expired.water.needs_reconciliation, true);
  assert.equal(f.db.prepare("SELECT count(*) AS total FROM pump_events").get().total, 1);

  await f.poll({ state: "stopped", id, actual_on_ms: 18000, reason_code: "POLL_FAILED" });
  await f.poll({ state: "stopped", id, actual_on_ms: 18000, reason_code: "POLL_FAILED" });
  const final = await f.pumps();
  assert.equal(final.spray[0].water_ml, 180);
  assert.equal(final.spray[0].estimated_water_ml, null);
  assert.equal(final.water.remaining_ml, 320);
  assert.equal(final.water.needs_reconciliation, false);
  assert.equal(f.db.prepare("SELECT count(*) AS total FROM pump_events").get().total, 1);
});

test("Manual bottle levels accept 0–500 mL, keep tank settings and set the basis for future usage", async t => {
  const f = await pumpFixture(t);
  const level = (remaining_ml, request_id = crypto.randomUUID()) =>
    f.api("/api/pumps/water/level", { request_id, remaining_ml });
  assert.equal((await level(501)).status, 422);
  assert.equal((await level(-1)).status, 422);
  const first = await (await level(500)).json();
  assert.equal(first.remaining_ml, 500);
  assert.equal(first.refill.low_ml, 0);
  assert.equal(first.refill.shared, 0);

  await f.refill({ initial_ml: 440, low_ml: 80, shared: true });
  const calibration = await f.calibrate({ standard_ms: 10000, samples_ml: [100] });
  assert.equal(calibration.status, 200);
  assert.equal((await calibration.json()).calibration.average_ml, 100);
  await f.sample(1);
  assert.equal((await f.start("spray", 10)).status, 200);
  assert.equal((await level(0)).status, 409);
  const run = await f.poll({ state: "idle" });
  await f.poll({ state: "completed", id: run.id, actual_on_ms: 10000 });
  assert.equal((await f.pumps()).water.remaining_ml, 340);

  const adjustment = crypto.randomUUID();
  const empty = await (await level(0, adjustment)).json();
  assert.equal(empty.remaining_ml, 0);
  assert.equal(empty.low, true);
  assert.equal(empty.refill.low_ml, 80);
  assert.equal(empty.refill.shared, 1);
  assert.equal((await level(300, adjustment)).status, 409);

  const next = await (await level(500)).json();
  assert.equal(next.remaining_ml, 500);
  assert.equal((await (await level(0, adjustment)).json()).remaining_ml, 500);
  assert.equal((await f.start("spray", 10)).status, 200);
  const latest = await f.poll({ state: "idle" });
  await f.poll({ state: "completed", id: latest.id, actual_on_ms: 10000 });
  const data = await f.pumps();
  assert.equal(data.water.remaining_ml, 400);
  assert.equal(data.spray.find(item => item.id === run.id).water_ml, 100);
});

test("Daily LED scheduling handles midnight, manual overrides and firmware compatibility", async t => {
  const f = await pumpFixture(t);
  const before = Date.UTC(2026, 11, 9, 16, 58); // 23:58 Vietnam
  f.advance(before - Date.now());
  const saved = await f.api("/api/schedules/led", { enabled: true, on: "23:59", off: "00:01" }, "PUT");
  assert.equal(saved.status, 200);
  const { led } = await saved.json();
  assert.equal(led.next_at, before + 60000);
  assert.equal(led.synced_to_station, 0);
  const ledPath = "/device/v1/station-001/led";
  const station = { token: f.env.DEVICE_TOKEN };
  const readDevice = async () => {
    const response = await f.call(ledPath + "?schedule=2", station);
    assert.equal(response.status, 200);
    const body = await response.text();
    assert.ok(body.length <= 128, "response fits the firmware buffer");
    return JSON.parse(body);
  };
  const confirm = body => f.call(ledPath, { ...station, method: "POST", body });
  const readLedSchedule = async () => (await (await f.api("/api/schedules")).json()).led;
  const firstCommand = await readDevice();
  assert.deepEqual(firstCommand.schedule, { revision: led.revision, enabled: 1, on_min: 1439, off_min: 1 });
  assert.equal(firstCommand.at, before / 1000);
  assert.equal((await confirm({ revision: firstCommand.revision, on: firstCommand.on })).status, 200);
  assert.equal((await readLedSchedule()).synced_to_station, 0);
  assert.equal((await confirm({ revision: firstCommand.revision, on: firstCommand.on,
    schedule_revision: led.revision })).status, 200);
  assert.equal((await readLedSchedule()).synced_to_station, 1);
  await runSchedules(f.env);
  assert.equal(f.db.prepare("SELECT desired_on FROM led_control").get().desired_on, 0);
  f.advance(60000);
  await runSchedules(f.env);
  const on = f.db.prepare("SELECT desired_on,revision FROM led_control").get();
  assert.equal(on.desired_on, 1);
  await runSchedules(f.env);
  assert.equal(f.db.prepare("SELECT revision FROM led_control").get().revision, on.revision);
  assert.deepEqual(await ledCommand(f.env.DB), { revision: on.revision, on: 1 });
  assert.deepEqual((await ledCommand(f.env.DB, 1)).schedule, { on_min: 1439, off_min: 1 });
  await f.api("/api/led", { on: false, revision: on.revision }, "PUT");
  f.advance(60000);
  await runSchedules(f.env);
  assert.equal(f.db.prepare("SELECT desired_on FROM led_control").get().desired_on, 0);
  f.advance(60000);
  await runSchedules(f.env);
  assert.equal(f.db.prepare("SELECT desired_on FROM led_control").get().desired_on, 0);

  const disabled = await f.api("/api/schedules/led", { enabled: false, on: "23:59", off: "00:01" }, "PUT");
  assert.equal(disabled.status, 200);
  const disabledCommand = await readDevice();
  assert.equal(disabledCommand.schedule.enabled, 0);
  assert.equal(disabledCommand.schedule.revision, led.revision + 1);
  assert.equal((await ledCommand(f.env.DB, 1)).schedule, null);
  const ack = { revision: disabledCommand.revision, on: disabledCommand.on };
  assert.equal((await confirm({ ...ack, schedule_revision: 0.5 })).status, 422);
  assert.equal((await confirm({ ...ack, schedule_revision: led.revision })).status, 409);
  assert.equal((await readLedSchedule()).synced_to_station, 0);
  assert.equal((await confirm({ ...ack, schedule_revision: disabledCommand.schedule.revision })).status, 200);
  assert.equal((await readLedSchedule()).synced_to_station, 1);

  // Saving a schedule during its on window takes effect on the next device poll.
  const active = await f.api("/api/schedules/led", { enabled: true, on: "23:59", off: "00:04" }, "PUT");
  assert.equal(active.status, 200);
  const activeCommand = await readDevice();
  assert.equal(activeCommand.on, 1);
  assert.equal(activeCommand.schedule.off_min, 4);
  assert.equal((await readLedSchedule()).synced_to_station, 0);
  f.db.exec(`UPDATE led_control SET revision=2147483647, updated_at=4294967295000;
    UPDATE led_schedule SET revision=4294967295, on_min=1438, off_min=1439;`);
  assert.equal((await readDevice()).schedule.revision, 4294967295);
});

test("One-time spray checks weather at execution and dispatch without repeating a run", async t => {
  const f = await pumpFixture(t);
  const next = () => Math.floor(Date.now() / 60000) * 60000 + 60000;
  const create = (at, confirmed = true) => f.api("/api/schedules/spray", {
    run_at_local: new Date(at + 7 * 3600000).toISOString().slice(0, 16), seconds: 10, confirmed,
  }, "PUT");
  let at = next();
  assert.equal((await create(at, false)).status, 422);
  assert.equal((await create(at)).status, 200);
  assert.equal((await create(at)).status, 409);
  f.advance(at - Date.now());
  await f.poll({ state: "idle" });
  await f.sample(0);
  await runSchedules(f.env);
  const status = async () => (await (await f.api("/api/schedules")).json()).spray;
  assert.equal((await status()).reason_code, "RAIN_WET");

  at = next();
  assert.equal((await create(at)).status, 200);
  f.advance(at - Date.now());
  await f.poll({ state: "idle" });
  await f.sample(1);
  await Promise.all([runSchedules(f.env), runSchedules(f.env)]);
  const queued = await status();
  assert.equal(queued.pump_state, "queued");
  assert.equal(f.db.prepare("SELECT count(*) AS n FROM pump_runs").get().n, 1);
  f.advance(1000);
  await f.sample(undefined);
  assert.deepEqual(await f.poll({ state: "idle" }), { action: "idle" });
  assert.equal((await status()).pump_reason, "RAIN_UNKNOWN");

  at = next();
  assert.equal((await create(at)).status, 200);
  f.advance(at - Date.now() + 60000);
  await runSchedules(f.env);
  assert.equal((await status()).reason_code, "SCHEDULE_MISSED");

  at = next();
  assert.equal((await create(at)).status, 200);
  f.advance(at - Date.now());
  await f.poll({ state: "idle" });
  await f.sample(1);
  await runSchedules(f.env);
  const { id } = await f.poll({ state: "idle" });
  assert.equal(id, (await status()).id);
  await f.poll({ state: "completed", id, actual_on_ms: 10000 });
  assert.equal((await status()).pump_state, "completed");
  await runSchedules(f.env);
  assert.equal(f.db.prepare("SELECT count(*) AS n FROM pump_runs").get().n, 2);
});

test("A missed pump heartbeat delays a due spray until an idle poll and a fresh dry sample", async t => {
  const f = await pumpFixture(t);
  const runAt = Math.floor(Date.now() / 60000) * 60000 + 120000;
  const create = async at => {
    const response = await f.api("/api/schedules/spray", {
      run_at_local: new Date(at + 7 * 3600000).toISOString().slice(0, 16), seconds: 5, confirmed: true,
    }, "PUT");
    assert.equal(response.status, 200);
    return (await response.json()).spray;
  };
  const saved = await create(runAt);
  const status = async () => (await (await f.api("/api/schedules")).json()).spray;
  assert.equal(saved.actor, "garden");
  assert.equal(saved.run_at, runAt);
  assert.equal(saved.retry_until, runAt + 60000);

  f.advance(runAt - Date.now() - 1);
  assert.deepEqual(await f.poll({ state: "idle" }), { action: "idle" });
  f.advance(10001);
  await runSchedules(f.env);
  assert.equal((await status()).status, "pending");
  assert.equal((await status()).reason_code, "PUMP_OFFLINE");
  assert.deepEqual(await f.poll({ state: "idle" }), { action: "idle" });
  assert.equal((await status()).reason_code, "RAIN_UNKNOWN");

  f.advance(1000);
  await f.sample(1);
  const outcomes = await Promise.all([f.poll({ state: "idle" }), runSchedules(f.env), f.poll({ state: "idle" })]);
  assert.equal(outcomes.filter(outcome => outcome?.action === "start").length, 1);
  assert.deepEqual(outcomes.find(outcome => outcome?.action === "start"), { action: "start", id: saved.id, mode: "spray", seconds: 5 });
  assert.equal((await status()).pump_state, "claimed");
  assert.equal(f.db.prepare("SELECT count(*) AS n FROM pump_runs").get().n, 1);
  await f.poll({ state: "completed", id: saved.id, actual_on_ms: 5000 });
  assert.equal((await status()).pump_state, "completed");

  const missedAt = runAt + 60000;
  const missed = await create(missedAt);
  f.advance(missedAt - Date.now());
  await runSchedules(f.env);
  assert.equal((await status()).reason_code, "PUMP_OFFLINE");
  f.advance(60000);
  await f.sample(1);
  assert.deepEqual(await f.poll({ state: "idle" }), { action: "idle" });
  assert.equal((await status()).status, "skipped");
  assert.equal((await status()).reason_code, "PUMP_OFFLINE");
  assert.equal(f.db.prepare("SELECT count(*) AS n FROM pump_runs WHERE id=?").get(missed.id).n, 0);
});

test("A due spray waits for the irrigation pump and remains cancellable", async t => {
  const f = await pumpFixture(t);
  const at = Math.floor(Date.now() / 60000) * 60000 + 60000;
  const response = await f.api("/api/schedules/spray", {
    run_at_local: new Date(at + 7 * 3600000).toISOString().slice(0, 16), seconds: 5, confirmed: true,
  }, "PUT");
  assert.equal(response.status, 200);
  const { spray } = await response.json();
  f.advance(at - 500 - Date.now());
  await f.poll({ state: "idle" });
  assert.equal((await f.start("irrigation", 5)).status, 200);
  const irrigation = await f.poll({ state: "idle" });
  f.advance(500);
  await f.sample(1);
  await runSchedules(f.env);
  const pending = (await (await f.api("/api/schedules")).json()).spray;
  assert.equal(pending.status, "pending");
  assert.equal(pending.reason_code, "PUMP_BUSY");
  const cancellation = await f.api("/api/schedules/spray", { action: "cancel", id: spray.id }, "PUT");
  assert.equal(cancellation.status, 200);
  assert.equal((await cancellation.json()).spray.status, "cancelled");
  await f.poll({ state: "completed", id: irrigation.id, actual_on_ms: 5000 });
  assert.deepEqual(await f.poll({ state: "idle" }), { action: "idle" });
  assert.equal(f.db.prepare("SELECT count(*) AS n FROM pump_runs WHERE id=?").get(spray.id).n, 0);
});

test("Spray calendar returns real spray usage and increased levels for Vietnam date ranges", async t => {
  const f = await pumpFixture(t);
  const midnight = Date.UTC(2026, 10, 30, 17);
  f.advance(midnight - Date.now() - 5000);
  await f.refill({ initial_ml: 200 });
  await f.calibrate({ standard_ms: 10000, samples_ml: [100] });
  f.advance(6000);
  await f.poll({ state: "idle" });
  await f.sample(1);
  assert.equal((await f.start("spray", 10)).status, 200);
  const { id } = await f.poll({ state: "idle" });
  f.advance(10000);
  await f.poll({ state: "completed", id, actual_on_ms: 10000 });
  await f.api("/api/pumps/water/level", { request_id: crypto.randomUUID(), remaining_ml: 300 });
  f.advance(1000);
  await f.api("/api/pumps/water/level", { request_id: crypto.randomUUID(), remaining_ml: 250 });
  assert.equal((await f.api("/api/spray/calendar?month=2027-13")).status, 422);
  const last = await (await f.api("/api/spray/calendar?month=2026-11")).json();
  assert.deepEqual(last.events.map(row => [row.kind, row.added_ml]), [["refill", 200]]);
  assert.deepEqual(last.samples, []);
  const december = await (await f.api("/api/spray/calendar?month=2026-12")).json();
  assert.deepEqual(december.events.map(row => [row.kind, row.ml, row.added_ml]), [
    ["spray", 100, undefined], ["refill", 300, 200],
  ]);
  assert.equal(december.samples.length, 12);
  assert.equal(december.samples.filter(row => row.kind === "spray").length, 9);
  assert.equal(december.samples.filter(row => row.kind === "refill").length, 3);
  assert.deepEqual(december.samples.filter(row => new Date(row.at + 7 * 3600000).getUTCDate() === 4)
    .map(row => [row.kind, row.volume_ml]), [["refill", 220], ["spray", 90]]);
  const pumps = await f.pumps();
  assert.equal(pumps.spray.length, 1);
  assert.equal(pumps.water.remaining_ml, 250);

  assert.equal((await f.api("/api/spray/calendar?end=2026-02-30")).status, 422);
  const rolling = await (await f.api("/api/spray/calendar?end=2026-12-01")).json();
  assert.equal(rolling.start_day, "2026-11-02");
  assert.equal(rolling.end_day, "2026-12-01");
  assert.deepEqual(rolling.events.map(row => [row.kind, row.ml, row.added_ml]), [
    ["refill", 200, 200], ["spray", 100, undefined], ["refill", 300, 200],
  ]);
  assert.equal(rolling.samples.length, 2);
  const previous = await (await f.api("/api/spray/calendar?end=2026-11-30")).json();
  assert.equal(previous.start_day, "2026-11-01");
  assert.deepEqual(previous.events, last.events);
  assert.deepEqual(previous.samples, []);
});

test("Android account permissions, FCM test, alert delivery and detail", async t => {
  const { db, env, call, login, pest } = fixture(t);
  assert.equal((await call("/api/dashboard")).status, 401);
  assert.equal((await call("/api/mobile-push")).status, 401);
  const demoRedirect = await call("/?spray-demo=1");
  assert.equal(demoRedirect.status, 302);
  assert.equal(demoRedirect.headers.get("Location"), "/login?spray-demo=1");
  assert.equal((await call("/?alert=a123&spray-demo=1")).headers.get("Location"), "/login?alert=a123");
  const admin = await login({ username: "garden", password: env.DASHBOARD_PASSWORD });
  const memberLogin = { username: "gardener", password: "local-test-member-password" };
  assert.equal((await call("/api/register", { method: "POST", body: memberLogin })).status, 201);
  assert.equal((await call("/api/login", { method: "POST", body: memberLogin })).status, 403);
  db.prepare("UPDATE dashboard_accounts SET approved_at=? WHERE username=?").run(Date.now(), memberLogin.username);
  const member = await login(memberLogin);
  assert.equal((await (await call("/api/dashboard", { cookie: admin })).json()).account.role, "admin");
  assert.equal((await (await call("/api/dashboard", { cookie: member })).json()).account.role, "member");
  assert.equal((await call("/api/pumps", { cookie: member })).status, 200);
  const scheduleAt = Math.floor(Date.now() / 60000) * 60000 + 60000;
  const schedule = { method: "PUT", body: {
    run_at_local: new Date(scheduleAt + 7 * 3600000).toISOString().slice(0, 16), seconds: 5, confirmed: true,
  } };
  Object.assign(env, { PUMP_DEVICE_TOKEN: "sample-pump", SPRAY_WATER_DEMO: "1" });
  assert.equal((await call("/api/schedules")).status, 401);
  assert.equal((await call("/api/schedules/spray", { ...schedule, cookie: member })).status, 403);
  const createdSchedule = await call("/api/schedules/spray", { ...schedule, cookie: admin });
  assert.equal(createdSchedule.status, 200);
  const sharedSchedule = (await (await call("/api/schedules", { cookie: member })).json()).spray;
  assert.equal(sharedSchedule.run_at, scheduleAt);
  assert.equal(sharedSchedule.id, (await createdSchedule.json()).spray.id);
  assert.equal((await call("/api/schedules/spray", { method: "PUT", cookie: member,
    body: { action: "cancel", id: sharedSchedule.id } })).status, 403);
  assert.equal((await call("/api/schedules/spray", { method: "PUT", cookie: admin,
    body: { action: "cancel", id: sharedSchedule.id } })).status, 200);
  delete env.SPRAY_WATER_DEMO;
  delete env.PUMP_DEVICE_TOKEN;
  const irrigation = { method: "POST", body: { action: "start", seconds: 5 } };
  assert.equal((await call("/api/pumps/irrigation", { ...irrigation, cookie: member })).status, 403);
  assert.equal((await call("/api/pumps/spray", { ...irrigation, cookie: member,
    body: { ...irrigation.body, confirmed: true } })).status, 403);
  assert.equal((await call("/api/pumps/water/refill", { ...irrigation, cookie: member })).status, 403);
  assert.equal((await call("/api/pumps/water/level", { ...irrigation, cookie: member })).status, 403);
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
  const pumpCount = () => db.prepare("SELECT count(*) n FROM pump_runs WHERE mode='spray'").get().n;
  const approveFirst = () => decide("approval", admin, "approve");
  assert.equal((await settings(admin, true)).status, 409);
  env.SPRAY_WATER_DEMO = "1";
  env.PUMP_DEVICE_TOKEN = "local-pump";
  db.prepare("INSERT INTO telemetry(message_id,observed_at,received_at,measurements) VALUES(?,?,?,?)")
    .run(crypto.randomUUID(), Date.now(), Date.now(), '{"rain_do":1,"rain_do_active_low":true}');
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
  await Promise.all([deliverMobileAlerts(env), deliverMobileAlerts(env)]);
  const pumpEvents = requests.filter(message => message.data.type === "pump");
  assert.equal(pumpEvents.length, 2);
  assert.equal(new Set(pumpEvents.map(message => message.data.eventId)).size, 2);
  assert.ok(pumpEvents.every(message => message.fid === adminDevice.fid));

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
