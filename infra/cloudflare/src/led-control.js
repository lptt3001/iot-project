export class LedControlError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

export async function ledStatus(db) {
  const row = await db.prepare('SELECT * FROM led_control WHERE id = 1').first();
  const online = row.confirmed_at !== null && row.confirmed_at > Date.now() - 45_000;
  return {
    pin: 12, desired_on: Boolean(row.desired_on), revision: row.revision,
    applied_on: row.applied_on === null ? null : Boolean(row.applied_on),
    confirmed_at: row.confirmed_at, online,
    pending: row.revision !== row.applied_revision || row.desired_on !== row.applied_on,
  };
}

export async function setLed(db, body) {
  if (!body || typeof body.on !== 'boolean' || !Number.isInteger(body.revision) ||
      body.revision < 0 || body.revision >= 2147483647) {
    throw new LedControlError(422, 'Lệnh đèn không hợp lệ.');
  }
  const result = await db.prepare(`UPDATE led_control SET desired_on = ?,
    revision = revision + 1, updated_at = ? WHERE id = 1 AND revision = ? RETURNING revision`)
    .bind(Number(body.on), Date.now(), body.revision).all();
  if (!result.results.length) {
    throw new LedControlError(409, 'Trạng thái đèn đã thay đổi. Hãy kiểm tra lại rồi chọn bật hoặc tắt.');
  }
  return ledStatus(db);
}

// Numeric on/off and stable field order keep the firmware response small and easy to validate.
export async function ledCommand(db, scheduleVersion = 0) {
  if (scheduleVersion === 2) {
    const row = await db.prepare(`SELECT c.revision,c.desired_on,c.updated_at,
      s.revision AS schedule_revision,s.enabled,s.on_min,s.off_min
      FROM led_control c JOIN led_schedule s ON s.id=1 WHERE c.id=1`).first();
    return { revision: row.revision, on: row.desired_on,
      at: Math.floor((row.updated_at ?? 0) / 1000),
      schedule: { revision: row.schedule_revision, enabled: row.enabled, on_min: row.on_min, off_min: row.off_min } };
  }
  if (scheduleVersion === 1) {
    const row = await db.prepare(`SELECT c.revision,c.desired_on,s.on_min,s.off_min
      FROM led_control c LEFT JOIN led_schedule s ON s.id=1 AND s.enabled=1 WHERE c.id=1`).first();
    return { revision: row.revision, on: row.desired_on, schedule: row.on_min === null
      ? null : { on_min: row.on_min, off_min: row.off_min } };
  }
  const row = await db.prepare('SELECT revision, desired_on FROM led_control WHERE id = 1').first();
  return { revision: row.revision, on: row.desired_on };
}

export async function confirmLed(db, body) {
  if (!body || !Number.isInteger(body.revision) || body.revision < 0 || body.revision > 2147483647 ||
      (body.on !== 0 && body.on !== 1)) {
    throw new LedControlError(422, 'Xác nhận đèn không hợp lệ.');
  }
  const syncedRevision = body.schedule_revision;
  if (syncedRevision !== undefined && (!Number.isInteger(syncedRevision) || syncedRevision < 0 || syncedRevision > 4294967295)) {
    throw new LedControlError(422, 'Mã lịch đèn không hợp lệ.');
  }
  const command = db.prepare(`UPDATE led_control SET applied_on = ?, applied_revision = ?, confirmed_at = ?
    WHERE id = 1 AND revision = ? AND desired_on = ? RETURNING id`)
    .bind(body.on, body.revision, Date.now(), body.revision, body.on);
  if (syncedRevision === undefined) {
    if (!(await command.all()).results.length) throw new LedControlError(409, 'Lệnh đèn đã thay đổi.');
    return { ok: true };
  }
  const [result, schedule] = await db.batch([
    command,
    db.prepare(`INSERT INTO led_schedule_sync(id, revision)
      SELECT id,revision FROM led_schedule WHERE id=1 AND revision=?
      ON CONFLICT(id) DO UPDATE SET revision=excluded.revision RETURNING revision`).bind(syncedRevision),
  ]);
  if (!result.results.length || !schedule.results.length) {
    throw new LedControlError(409, 'Lệnh hoặc lịch đèn đã thay đổi.');
  }
  return { ok: true };
}
