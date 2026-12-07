import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { noteIrrigationTelemetry, readIrrigation, reconcileIrrigation, saveIrrigation } from "../infra/cloudflare/src/irrigation.js";
import { observationConfig, setObservationCrop } from "../infra/cloudflare/src/observation-alerts.js";

test("Crop irrigation uses fresh calibrated readings, prevents double runs and stops on invalid conditions", async t => {
  const sql = new DatabaseSync(":memory:");
  t.after(()=>sql.close());
  sql.exec("PRAGMA foreign_keys=ON; CREATE TABLE telegram_deliveries(failed_at, lease_token, sent_at, kind, event_key);");
  for (const name of ["schema","alerts","plant-health","pwa","spray-policy","observation-alerts","garden-irrigation","garden-irrigation","pump-water-safety"]) {
    sql.exec(readFileSync(new URL(`../infra/cloudflare/${name}.sql`,import.meta.url),"utf-8"));
  }
  const db = {
    prepare(query) {
      const statement=sql.prepare(query);
      const bind=(...args)=>({bind,first:()=>statement.get(...args),
        all:()=>({results:statement.all(...args)}),run:()=>statement.run(...args)});
      return bind();
    },
    batch(statements) {
      sql.exec("BEGIN");
      try {
        const result=statements.map(statement=>statement.all());
        sql.exec("COMMIT");
        return result;
      } catch(error) {
        sql.exec("ROLLBACK");
        throw error;
      }
    },
  };
  const now=Date.now();
  sql.prepare("UPDATE observation_profile SET crop_id='rice',activated_at=? WHERE id=1").run(now-1000);
  const fruitMigration = readFileSync(new URL("../infra/cloudflare/fruit-irrigation.sql", import.meta.url), "utf8");
  sql.exec(fruitMigration);
  sql.exec(fruitMigration);
  const fruitNames = ["Ổi","Lựu","Sầu riêng","Lê"];
  assert.deepEqual((await readIrrigation(db)).crops.map(c=>c.name), fruitNames);
  assert.deepEqual((await observationConfig(db)).crops.map(c=>c.name), fruitNames);
  assert.equal(sql.prepare("SELECT count(*) n FROM irrigation_settings WHERE crop_id='rice'").get().n, 1);
  assert.equal(sql.prepare("SELECT count(*) n FROM observation_rules WHERE crop_id='rice'").get().n, 3);
  const saved=await readIrrigation(db);
  assert.equal(saved.crop_id, "guava");
  assert.equal(saved.profile_revision, 2);
  assert.equal(saved.enabled, false);
  await assert.rejects(setObservationCrop(db, { crop_id: "cabbage", revision: saved.profile_revision }), { status: 422 });
  const payload={
    crop_id:saved.crop_id,profile_revision:saved.profile_revision,soil_revision:saved.soil_revision,
    revision:saved.revision,enabled:true,settings:saved.settings,calibration:{dry_raw:3500,wet_raw:1500},
  };
  const fail=(status,message)=>Object.assign(new Error(message),{status});
  await assert.rejects(saveIrrigation(db,{...payload,crop_id:"cucumber"},fail),{status:422});
  await assert.rejects(saveIrrigation(db,{...payload,calibration:{dry_raw:3500,wet_raw:3490}},fail),{status:422});
  const configured=await saveIrrigation(db,payload,fail);
  assert.equal(configured.enabled,true);
  await assert.rejects(saveIrrigation(db,payload,fail),{status:409});
  const sample=(id,time,values)=>sql.prepare("INSERT INTO telemetry(message_id,observed_at,received_at,measurements) VALUES(?,?,?,?)")
    .run(id,time,time,JSON.stringify(values));
  const n=Date.now()+1000;
  sample("temp",n,{temperature_c:28,air_humidity_pct:60});
  await reconcileIrrigation(db,n);
  assert.equal(sql.prepare("SELECT count(*) n FROM pump_runs").get().n,0);
  sample("dry",n,{soil_raw:3300});
  await noteIrrigationTelemetry(db,n);
  await reconcileIrrigation(db,n);
  await reconcileIrrigation(db,n);
  const run=sql.prepare("SELECT * FROM pump_runs").get();
  assert.equal(run.state,"queued");
  assert.equal(run.requested_by,"automatic-irrigation");
  assert.equal(sql.prepare("SELECT count(*) n FROM pump_runs").get().n,1);
  assert.equal(sql.prepare("SELECT count(*) n FROM plant_health_alerts WHERE disease_id='irrigation'").get().n,1);
  sample("wet",n+1000,{soil_raw:2000});
  await reconcileIrrigation(db,n+1000);
  assert.equal(sql.prepare("SELECT state FROM pump_runs WHERE id=?").get(run.id).state,"stopped");
  sample("dry-later",n+2000,{soil_raw:3350});
  await reconcileIrrigation(db,n+2000);
  assert.equal(sql.prepare("SELECT count(*) n FROM pump_runs").get().n,1);
  sample("old-soil",n+310000,{soil_raw:3400});
  await reconcileIrrigation(db,n+310000);
  assert.equal(sql.prepare("SELECT count(*) n FROM pump_runs").get().n,1);
  sample("good-climate",n+311000,{temperature_c:28,air_humidity_pct:61});
  await reconcileIrrigation(db,n+311000);
  const latest=sql.prepare("SELECT * FROM pump_runs ORDER BY requested_at DESC").get();
  sql.prepare("UPDATE pump_runs SET state='running' WHERE id=?").run(latest.id);
  sample("too-hot",n+312000,{temperature_c:48});
  await reconcileIrrigation(db,n+312000);
  assert.equal(sql.prepare("SELECT state FROM pump_runs WHERE id=?").get(latest.id).state,"stopping");
});
