import { randomUUID } from 'node:crypto';

export function prepareAttendance(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS attendance_roster (
      training TEXT NOT NULL REFERENCES trainings(id), person TEXT NOT NULL,
      label TEXT NOT NULL, staff TEXT NOT NULL, created INTEGER NOT NULL,
      PRIMARY KEY(training, person), UNIQUE(training, label)
    );
  `);
  const columns = db.prepare('PRAGMA table_info(attendance_roster)').all();
  if (!columns.some(column => column.name === 'removed')) db.exec('ALTER TABLE attendance_roster ADD COLUMN removed INTEGER');
  if (!columns.some(column => column.name === 'revision')) db.exec('ALTER TABLE attendance_roster ADD COLUMN revision INTEGER NOT NULL DEFAULT 0');
  db.exec(`
    CREATE TABLE IF NOT EXISTS attendance_settings (
      training TEXT PRIMARY KEY REFERENCES trainings(id), checkpoint TEXT REFERENCES checkpoints(id),
      revision INTEGER NOT NULL, staff TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS attendance_changes (
      id INTEGER PRIMARY KEY, training TEXT NOT NULL REFERENCES trainings(id),
      person TEXT, action TEXT NOT NULL, staff TEXT NOT NULL, at INTEGER NOT NULL
    );
  `);
  const log = db.prepare('INSERT INTO attendance_changes(training, person, action, staff, at) VALUES (?, ?, ?, ?, ?)');
  const history = db.prepare('SELECT person, action, staff, at FROM attendance_changes WHERE training = ? ORDER BY id DESC LIMIT 100');
  const settings = db.prepare('SELECT checkpoint, revision FROM attendance_settings WHERE training = ?');
  const saveSettings = db.prepare(`INSERT INTO attendance_settings VALUES (?, ?, ?, ?)
    ON CONFLICT(training) DO UPDATE SET checkpoint = excluded.checkpoint, revision = excluded.revision, staff = excluded.staff`);
  const member = db.prepare('SELECT * FROM attendance_roster WHERE training = ? AND person = ?');
  const update = db.prepare('UPDATE attendance_roster SET label = ?, removed = ?, revision = revision + 1 WHERE training = ? AND person = ?');
  const checkpoint = db.prepare('SELECT id FROM checkpoints WHERE training = ? AND id = ?');
  const insert = db.prepare('INSERT INTO attendance_roster(training, person, label, staff, created) VALUES (?, ?, ?, ?, ?)');
  const exists = db.prepare('SELECT 1 FROM attendance_roster WHERE training = ? AND label = ?');
  const issue = db.prepare(`INSERT INTO events (id, person, kind, device, recorded, received, training, staff)
    VALUES (?, ?, 'issue', ?, ?, ?, ?, ?)`);
  const rows = db.prepare(`
    SELECT roster.person, label, roster.removed, roster.revision, MIN(CASE WHEN events.kind = 'passage' AND (NOT EXISTS (
      SELECT 1 FROM attendance_settings WHERE training = roster.training AND checkpoint IS NOT NULL
    ) OR events.checkpoint = (SELECT checkpoint FROM attendance_settings WHERE training = roster.training)) THEN events.recorded END) AS checked
    FROM attendance_roster roster
    LEFT JOIN tag_roots member ON member.training = roster.training AND member.tag = roster.person
    LEFT JOIN events ON events.training = roster.training AND
      COALESCE((SELECT root FROM tag_roots WHERE training = events.training AND tag = events.person), events.person)
      = COALESCE(member.root, roster.person)
      AND NOT EXISTS (SELECT 1 FROM passage_cancellations WHERE event_id = events.id)
    WHERE roster.training = ? GROUP BY roster.person ORDER BY label, roster.person
  `);
  return {
    list: training => rows.all(training),
    settings: training => settings.get(training) ?? { checkpoint: null, revision: 0 },
    history: training => history.all(training),
    change(training, body, staff) {
      const { action, expected } = body;
      if (!['rename', 'remove', 'restore', 'checkpoint'].includes(action)
        || !Number.isSafeInteger(expected) || expected < 0) return 400;
      db.exec('BEGIN IMMEDIATE');
      try {
        let status = 200;
        if (action === 'checkpoint') {
          if (body.checkpoint !== null && (typeof body.checkpoint !== 'string' || !checkpoint.get(training, body.checkpoint))) status = 400;
          else if ((settings.get(training)?.revision ?? 0) !== expected) status = 409;
          else saveSettings.run(training, body.checkpoint, expected + 1, staff);
        } else {
          const row = typeof body.person === 'string' ? member.get(training, body.person) : undefined;
          const label = action === 'rename' && typeof body.label === 'string' ? body.label.trim() : row?.label;
          if (!row) status = 404;
          else if (row.revision !== expected) status = 409;
          else if (!label || label.length > 80) status = 400;
          else if (label !== row.label && exists.get(training, label)) status = 409;
          else update.run(label, action === 'remove' ? Date.now() : action === 'restore' ? null : row.removed, training, row.person);
        }
        if (status === 200) log.run(training, body.person ?? null, action, staff, Date.now());
        db.exec('COMMIT');
        return status;
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    },
    add(training, labels, device, staff) {
      if (!Array.isArray(labels) || !labels.length || labels.length > 100
        || labels.some(label => typeof label !== 'string' || !label.trim() || label.trim().length > 80)) return 400;
      const normalized = labels.map(label => label.trim());
      if (new Set(normalized).size !== normalized.length) return 409;
      db.exec('BEGIN IMMEDIATE');
      try {
        if (normalized.some(label => exists.get(training, label))) {
          db.exec('ROLLBACK');
          return 409;
        }
        const now = Date.now();
        for (const label of normalized) {
          const person = randomUUID();
          insert.run(training, person, label, staff, now);
          issue.run(randomUUID(), person, device, now, now, training, staff);
        }
        db.exec('COMMIT');
        return 201;
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    },
  };
}
