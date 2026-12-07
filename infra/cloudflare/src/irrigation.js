import Knowledge from "../knowledge/plant-knowledge.cjs";
import { calibrationValid, wetIndex } from "./observation-alerts.js";

const FRESH_MS = 120000;
const COOLDOWN_MS = 300000;
const ACTIVE = "('queued','claimed','running','stopping')";
const FIELDS = {
  soil_raw: [6,4089],
  air_humidity_pct: [20,90],
  temperature_c: [0,50],
};
const between = (value, min, max) => Number.isFinite(value) && value >= min && value <= max;
const fruitPests = Object.values(Knowledge.pests).filter(pest => pest.fruit).map(pest => pest.name);

async function snapshot(db, now) {
  const [profile, ...samples] = await db.batch([
    db.prepare(`SELECT p.crop_id,p.revision AS profile_revision,p.activated_at,
      s.enabled,s.revision,s.updated_at,s.parameters,
      r.revision AS soil_revision,r.updated_at AS calibrated_at,r.parameters AS calibration
      FROM observation_profile p LEFT JOIN irrigation_settings s ON s.crop_id=p.crop_id
      JOIN observation_rules r ON r.crop_id=p.crop_id AND r.id='soil_wet' WHERE p.id=1`),
    ...Object.keys(FIELDS).map(field => db.prepare(`SELECT observed_at,
      json_extract(measurements,'$.${field}') AS value FROM telemetry
      WHERE observed_at BETWEEN ? AND ? AND received_at-observed_at BETWEEN 0 AND ?
      AND json_type(measurements,'$.${field}') IS NOT NULL
      ORDER BY observed_at DESC,received_at DESC,message_id DESC LIMIT 1`)
      .bind(now-FRESH_MS,now,FRESH_MS)),
  ]);
  const p = profile.results[0];
  if (!p) return null;
  const metrics = Object.fromEntries(Object.entries(FIELDS).map(([field,[min,max]],i) => {
    const row = samples[i].results[0];
    return [field, row && between(row.value,min,max) ? row : null];
  }));
  const calibration = JSON.parse(p.calibration);
  const soil = metrics.soil_raw ? wetIndex(metrics.soil_raw.value,calibration) : null;
  const settings = p.parameters ? JSON.parse(p.parameters) : null;
  return { ...p, enabled: p.enabled === 1, calibration, soil, metrics, settings };
}

function status(data) {
  if (!Knowledge.isFruitCrop(data.crop_id) || !data.settings) return "choose_crop";
  if (!data.enabled) return "manual";
  if (!calibrationValid(data.calibration)) return "calibration";
  const { soil_raw,air_humidity_pct,temperature_c } = data.metrics;
  const cutoff = Math.max(data.activated_at,data.updated_at,data.calibrated_at);
  if ([soil_raw,air_humidity_pct,temperature_c].some(metric => !metric || metric.observed_at < cutoff)) {
    return "missing";
  }
  const s = data.settings;
  if (!between(air_humidity_pct.value,s.humidity_min,s.humidity_max) ||
      !between(temperature_c.value,s.temperature_min,s.temperature_max)) return "outside";
  if (data.soil >= s.soil_stop) return "wet";
  return data.soil <= s.soil_start ? "dry" : "hold";
}

export async function readIrrigation(db) {
  const data = await snapshot(db, Date.now());
  return {
    crops: Knowledge.fruitCrops.map(({id,name}) => ({
      id,name,pests:fruitPests,
    })),
    crop_id: data.crop_id, profile_revision: data.profile_revision,
    revision: data.revision, soil_revision: data.soil_revision,
    enabled:data.enabled, settings:data.settings, status:status(data),
    metrics:{...data.metrics,soil_percent:data.soil===null?null:Math.round(data.soil*10)/10},
    calibration:{dry_raw:data.calibration.dry_raw,wet_raw:data.calibration.wet_raw},
  };
}

export async function saveIrrigation(db, body, fail) {
  const s = body?.settings;
  const c = body?.calibration;
  const valid = s && [s.soil_start,s.soil_stop].every(n=>Number.isInteger(n)&&between(n,0,100))
    && s.soil_stop-s.soil_start>=5 && between(s.humidity_min,20,90) && between(s.humidity_max,20,90)
    && s.humidity_min<=s.humidity_max && between(s.temperature_min,0,50) && between(s.temperature_max,0,50)
    && s.temperature_min<=s.temperature_max && Number.isInteger(s.seconds)&&between(s.seconds,1,30);
  if (!valid || typeof body.enabled !== "boolean" || !c ||
      !(calibrationValid(c) || (!body.enabled && c.dry_raw===null && c.wet_raw===null)) ||
      !Knowledge.isFruitCrop(body.crop_id) ||
      ![body.profile_revision,body.revision,body.soil_revision].every(Number.isSafeInteger)) {
    throw fail(422,"Kiểm tra hai mốc ADC, hai ngưỡng đất chênh ít nhất 5% và các khoảng nhiệt độ, độ ẩm.");
  }
  const now=Date.now();
  const [result]=await db.batch([
    db.prepare(`UPDATE irrigation_settings SET enabled=?,parameters=?,revision=revision+1,updated_at=?
      WHERE crop_id=? AND revision=? AND EXISTS(SELECT 1 FROM observation_profile p
      JOIN observation_rules r ON r.crop_id=p.crop_id AND r.id='soil_wet'
      WHERE p.id=1 AND p.crop_id=? AND p.revision=? AND r.revision=?) RETURNING revision`)
      .bind(+body.enabled,JSON.stringify(s),now,body.crop_id,body.revision,body.crop_id,body.profile_revision,body.soil_revision),
    db.prepare(`UPDATE observation_rules SET parameters=json_set(parameters,'$.dry_raw',?,'$.wet_raw',?),
      updated_at=?,revision=revision+1 WHERE changes()>0 AND crop_id=? AND id='soil_wet'
      AND (json_extract(parameters,'$.dry_raw') IS NOT ? OR json_extract(parameters,'$.wet_raw') IS NOT ?)`)
      .bind(c.dry_raw,c.wet_raw,now,body.crop_id,c.dry_raw,c.wet_raw),
  ]);
  if (!result.results.length) throw fail(409,"Cây hoặc thiết lập đã đổi. Tải lại trước khi lưu.");
  return readIrrigation(db);
}

export async function noteIrrigationTelemetry(db, now=Date.now()) {
  const data=await snapshot(db,now);
  if (!data) return;
  const stage=status(data);
  if (data.settings && data.enabled) {
    const stageName = { dry:"Đất dưới ngưỡng tưới", outside:"Nhiệt độ hoặc độ ẩm không khí ngoài ngưỡng tưới",
      wet:"Đất đã đạt ngưỡng dừng tưới" }[stage];
    await db.batch([
      ...(stageName ? [db.prepare(`INSERT INTO plant_health_alerts
        (id,event_key,kind,disease_id,stage,title,message,details,triggered_at,next_attempt_at)
        SELECT ?,?,'climate','irrigation',?,?,?,?,?,?
        WHERE NOT EXISTS(SELECT 1 FROM irrigation_alert_state WHERE id=1 AND crop_id=? AND revision=? AND state=?)
        AND NOT EXISTS(SELECT 1 FROM plant_health_alerts WHERE disease_id='irrigation' AND stage=?
          AND triggered_at>? AND json_extract(details,'$.crop_id')=?)
        AND EXISTS(SELECT 1 FROM irrigation_settings s JOIN observation_profile p ON p.crop_id=s.crop_id
          WHERE s.crop_id=? AND s.revision=? AND s.enabled=1 AND p.revision=?)`).bind(
        crypto.randomUUID(),`irrigation:${crypto.randomUUID()}`,stage,stageName,
        `${Knowledge.crops[data.crop_id].name} · Đất ${data.soil.toFixed(1)}% · RH ${data.metrics.air_humidity_pct.value}% · Nhiệt độ ${data.metrics.temperature_c.value}°C.`,
        JSON.stringify({crop_id:data.crop_id,rule_id:"irrigation"}),now,now,data.crop_id,data.revision,stage,
        stage,now-COOLDOWN_MS,data.crop_id,
        data.crop_id,data.revision,data.profile_revision)] : []),
      db.prepare(`INSERT INTO irrigation_alert_state SELECT 1,?,?,? WHERE EXISTS(
        SELECT 1 FROM irrigation_settings s JOIN observation_profile p ON p.crop_id=s.crop_id
          WHERE s.crop_id=? AND s.revision=? AND s.enabled=1 AND p.revision=?)
        ON CONFLICT(id) DO UPDATE SET crop_id=excluded.crop_id,revision=excluded.revision,state=excluded.state
        WHERE crop_id<>excluded.crop_id OR revision<>excluded.revision OR state<>excluded.state`)
        .bind(data.crop_id,data.revision,stage,data.crop_id,data.revision,data.profile_revision),
    ]);
  }
}

export async function reconcileIrrigation(db, now=Date.now()) {
  const needed = await db.prepare(`SELECT
    EXISTS(SELECT 1 FROM observation_profile p JOIN irrigation_settings s ON s.crop_id=p.crop_id
      WHERE p.id=1 AND s.enabled=1)
    OR EXISTS(SELECT 1 FROM pump_runs r JOIN irrigation_run_context c ON c.run_id=r.id
      WHERE r.state IN ('queued','claimed','running') AND r.expires_at>?) AS needed`).bind(now).first();
  if (!needed?.needed) return;
  const data = await snapshot(db, now);
  if (!data) return;
  const stage = status(data);
  const current= [data.crop_id,data.profile_revision,data.revision,data.soil_revision];
  const matches = "crop_id=? AND profile_revision=? AND settings_revision=? AND soil_revision=?";
  const active = db.prepare(`UPDATE pump_runs SET state=CASE WHEN state='queued' THEN 'stopped' ELSE 'stopping' END,
    ended_at=CASE WHEN state='queued' THEN ? ELSE ended_at END
    WHERE mode='irrigation' AND state IN ('queued','claimed','running')
    AND id IN(SELECT run_id FROM irrigation_run_context WHERE ?=0 OR NOT (${matches}))`)
    .bind(now,+["dry","hold"].includes(stage),...current);
  if(stage!=="dry"){
    await active.run();
    return;
  }
  const id=crypto.randomUUID();
  await db.batch([
    active,
    db.prepare(`INSERT OR IGNORE INTO pump_runs(id,mode,seconds,requested_by,requested_at,state,expires_at)
      SELECT ?,'irrigation',?,'automatic-irrigation',?,'queued',?
      WHERE EXISTS(SELECT 1 FROM observation_profile p
        JOIN irrigation_settings s ON s.crop_id=p.crop_id
        JOIN observation_rules r ON r.crop_id=p.crop_id AND r.id='soil_wet'
        WHERE p.id=1 AND p.crop_id=? AND p.revision=? AND s.revision=? AND r.revision=? AND s.enabled=1)
      AND NOT EXISTS(SELECT 1 FROM pump_runs WHERE state IN ${ACTIVE}
        OR (mode='irrigation' AND coalesce(ended_at,requested_at)>?))`)
      .bind(id,data.settings.seconds,now,now+10000,...current,now-COOLDOWN_MS),
    db.prepare(`INSERT INTO irrigation_run_context(run_id,crop_id,profile_revision,settings_revision,soil_revision)
      SELECT id,?,?,?,? FROM pump_runs WHERE id=?`).bind(...current,id),
  ]);
}
