-- Apply after observation-alerts.sql and pwa.sql. Keep the previous profiles,
-- rules and camera snapshots so older alerts can still be interpreted.
DROP TRIGGER IF EXISTS image_crop_context_on_camera_image;

CREATE TABLE observation_profile_next (
  id INTEGER PRIMARY KEY CHECK(id=1), crop_id TEXT NOT NULL,
  activated_at INTEGER NOT NULL, revision INTEGER NOT NULL DEFAULT 1
) STRICT;
INSERT INTO observation_profile_next SELECT * FROM observation_profile;
DROP TABLE observation_profile;
ALTER TABLE observation_profile_next RENAME TO observation_profile;

CREATE TABLE observation_rules_next (
  crop_id TEXT NOT NULL, id TEXT NOT NULL CHECK(id IN ('soil_wet','humid_environment','pest_image')),
  enabled INTEGER NOT NULL DEFAULT 1 CHECK(enabled IN (0,1)),
  parameters TEXT NOT NULL CHECK(json_valid(parameters)),
  updated_at INTEGER NOT NULL DEFAULT 0, revision INTEGER NOT NULL DEFAULT 1,
  PRIMARY KEY(crop_id,id)
) STRICT;
INSERT INTO observation_rules_next SELECT * FROM observation_rules;
DROP TABLE observation_rules;
ALTER TABLE observation_rules_next RENAME TO observation_rules;

CREATE TABLE image_crop_context_next (
  image_id TEXT PRIMARY KEY REFERENCES images(image_id) ON DELETE CASCADE, crop_id TEXT NOT NULL
) STRICT;
INSERT INTO image_crop_context_next SELECT * FROM image_crop_context;
DROP TABLE image_crop_context;
ALTER TABLE image_crop_context_next RENAME TO image_crop_context;
CREATE TRIGGER image_crop_context_on_camera_image AFTER INSERT ON images
WHEN NEW.source='hardware'
BEGIN
  INSERT OR IGNORE INTO image_crop_context(image_id,crop_id)
    SELECT NEW.image_id,crop_id FROM observation_profile WHERE id=1;
END;

INSERT OR IGNORE INTO observation_rules(crop_id,id,parameters)
SELECT value,'soil_wet','{"dry_raw":null,"wet_raw":null,"wet_index":85,"hold_minutes":120,"cooldown_minutes":360}'
FROM json_each('["rice","cabbage","maize","cucumber"]');
INSERT OR IGNORE INTO observation_rules(crop_id,id,parameters)
SELECT value,'humid_environment','{"temperature_min":25,"temperature_max":35,"humidity_min":85,"hold_minutes":60,"cooldown_minutes":360}'
FROM json_each('["rice","cabbage","maize","cucumber"]');
INSERT OR IGNORE INTO observation_rules(crop_id,id,parameters) VALUES
 ('rice','pest_image','{"species_thresholds":{"Cnaphalocrocis_medinalis":1,"Scotinophara_coarctata":1,"unknown":null}}'),
 ('cabbage','pest_image','{"species_thresholds":{"Plutella_xylostella":1,"unknown":null}}'),
 ('maize','pest_image','{"species_thresholds":{"Ostrinia_furnacalis":1,"unknown":null}}'),
 ('cucumber','pest_image','{"species_thresholds":{"Diaphania_indica":1,"unknown":null}}');

CREATE TABLE IF NOT EXISTS irrigation_settings (
  crop_id TEXT PRIMARY KEY,
  enabled INTEGER NOT NULL DEFAULT 0 CHECK(enabled IN(0,1)),
  parameters TEXT NOT NULL CHECK(json_valid(parameters)),
  revision INTEGER NOT NULL DEFAULT 1,
  updated_at INTEGER NOT NULL DEFAULT 0
) STRICT;
INSERT OR IGNORE INTO irrigation_settings(crop_id,parameters)
SELECT value,'{"soil_start":30,"soil_stop":55,"humidity_min":20,"humidity_max":90,"temperature_min":5,"temperature_max":40,"seconds":5}'
FROM json_each('["rice","cabbage","maize","cucumber"]');
CREATE TABLE IF NOT EXISTS irrigation_run_context (
  run_id TEXT PRIMARY KEY REFERENCES pump_runs(id) ON DELETE CASCADE,
  crop_id TEXT NOT NULL,
  profile_revision INTEGER NOT NULL,
  settings_revision INTEGER NOT NULL,
  soil_revision INTEGER NOT NULL
) STRICT;
CREATE TABLE IF NOT EXISTS irrigation_alert_state (
  id INTEGER PRIMARY KEY CHECK(id=1), crop_id TEXT NOT NULL, revision INTEGER NOT NULL, state TEXT NOT NULL
) STRICT;
