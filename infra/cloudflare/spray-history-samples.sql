CREATE TABLE IF NOT EXISTS spray_history_samples (
  at INTEGER PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('refill','spray')),
  volume_ml INTEGER NOT NULL CHECK (volume_ml > 0),
  seconds INTEGER CHECK (seconds BETWEEN 1 AND 30),
  CHECK ((kind='spray' AND seconds IS NOT NULL) OR (kind='refill' AND seconds IS NULL))
) STRICT;

INSERT OR IGNORE INTO spray_history_samples(at,kind,volume_ml,seconds) VALUES
  (unixepoch('2026-12-01T07:15:00+07:00') * 1000,'refill',400,NULL),
  (unixepoch('2026-12-01T17:20:00+07:00') * 1000,'spray',70,7),
  (unixepoch('2026-12-02T07:35:00+07:00') * 1000,'spray',120,12),
  (unixepoch('2026-12-03T18:10:00+07:00') * 1000,'spray',60,6),
  (unixepoch('2026-12-04T07:45:00+07:00') * 1000,'refill',220,NULL),
  (unixepoch('2026-12-04T17:30:00+07:00') * 1000,'spray',90,9),
  (unixepoch('2026-12-05T16:50:00+07:00') * 1000,'spray',50,5),
  (unixepoch('2026-12-06T08:00:00+07:00') * 1000,'refill',270,NULL),
  (unixepoch('2026-12-07T07:10:00+07:00') * 1000,'spray',80,8),
  (unixepoch('2026-12-07T17:15:00+07:00') * 1000,'spray',50,5),
  (unixepoch('2026-12-08T17:40:00+07:00') * 1000,'spray',110,11),
  (unixepoch('2026-12-09T07:30:00+07:00') * 1000,'spray',60,6);
