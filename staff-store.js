import { DatabaseSync } from 'node:sqlite';
import { existsSync } from 'node:fs';
import { readStaff } from './staff.js';

// The JSON file is a bootstrap input only. Once imported, SQLite is authoritative.
export function prepareStaffStore(db, bootstrap = readStaff) {
  db.exec(`CREATE TABLE IF NOT EXISTS staff_accounts (id TEXT PRIMARY KEY, payload TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS staff_registry (id INTEGER PRIMARY KEY CHECK(id=1), revision INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS staff_requests (id TEXT PRIMARY KEY, actor TEXT NOT NULL, request TEXT NOT NULL, status INTEGER NOT NULL)`);
  const rows = db.prepare('SELECT payload FROM staff_accounts ORDER BY id');
  const put = db.prepare('INSERT INTO staff_accounts VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET payload=excluded.payload');
  const revision = () => db.prepare('SELECT revision FROM staff_registry WHERE id=1').get()?.revision ?? 0;
  db.exec('BEGIN IMMEDIATE');
  try {
    if (!db.prepare('SELECT 1 FROM staff_registry WHERE id=1').get()) {
      const accounts = bootstrap();
      if (accounts.size) {
        for (const account of accounts.values()) db.prepare('INSERT INTO staff_accounts VALUES (?, ?)').run(account.id, JSON.stringify(account));
        db.exec('INSERT INTO staff_registry VALUES (1,0)');
      }
    }
    db.exec('COMMIT');
  } catch (error) { db.exec('ROLLBACK'); throw error; }
  return {
    read: () => new Map(rows.all().map(({ payload }) => { const account = JSON.parse(payload); return [account.id, account]; })),
    revision,
    put: account => put.run(account.id, JSON.stringify(account)),
  };
}

export function hasStoredStaff(path = process.env.TRANS_DB ?? new URL('./data/training.sqlite', import.meta.url)) {
  if (!existsSync(path)) return false;
  const db = new DatabaseSync(path, { readOnly: true });
  try { return Boolean(db.prepare("SELECT 1 FROM sqlite_schema WHERE name='staff_registry'").get()
    && db.prepare('SELECT 1 FROM staff_registry WHERE id=1').get()); }
  finally { db.close(); }
}
