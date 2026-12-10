export function prepareAudit(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS audit_entries (
      id INTEGER PRIMARY KEY, training TEXT NOT NULL REFERENCES trainings(id),
      action TEXT NOT NULL, staff TEXT NOT NULL, tag TEXT, at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS audit_training ON audit_entries(training, id);
  `);
  const insert = db.prepare('INSERT INTO audit_entries (training, action, staff, tag, at) VALUES (?, ?, ?, ?, ?)');
  const scopes = { hq: ['csv-export', 'attendance-view', 'training-close', 'training-reopen'] };
  const lists = new Map(Object.entries(scopes).map(([role, actions]) => [role, {
    actions,
    query: db.prepare(`
      SELECT action, staff, tag, at FROM audit_entries
      WHERE training = ? AND action IN (${actions.map(() => '?').join(',')})
      ORDER BY id DESC LIMIT 100
    `),
  }]));
  return {
    record(training, action, staff, tag = null) {
      insert.run(training, action, staff, tag, Date.now());
    },
    list(training, role) {
      const scope = lists.get(role);
      return scope?.query.all(training, ...scope.actions);
    },
  };
}
