import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

const categories = {
 '受付・通過': ['attendance_roster','attendance_settings','attendance_changes','events','passage_cancellations','checkpoints','device_contacts'],
 '移動': ['transport_trips','trip_transfers'],
 'タグ管理': ['tag_links','tag_link_undos'],
 '監査': ['audit_entries'],
};
const parents = {passage_cancellations:['event_id','events'],tag_link_undos:['link','tag_links']};
const shared = ['staff_accounts', 'staff_registry', 'staff_requests', 'trainings', 'staff_sessions', 'staff_management_audit', 'training_purges'];
const counted = Object.values(categories).flat();

function checkTables(db) {
  const tables = new Set(db.prepare(
    "SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT LIKE 'sqlite_%'",
  ).all().map(row => row.name));
  const unknown = [...tables].filter(name => !counted.includes(name) && !shared.includes(name));
  if (unknown.length) throw new Error(`未分類のテーブルがあります。対象を見直してください（${unknown.join(', ')}）`);
  return tables;
}

function predicate(table) {
  const parent = parents[table];
  return parent ? `${parent[0]} IN (SELECT id FROM ${parent[1]} WHERE training = ?)` : 'training = ?';
}

function inventory(db, id) {
  db.exec('PRAGMA query_only = ON; BEGIN');
  try {
    const tables = checkTables(db);
    const training = db.prepare('SELECT id, name FROM trainings WHERE id = ?').get(id);
    if (!training) throw new Error('指定したイベントが見つかりません');
    const groups = Object.entries(categories).map(([category, names]) => ({
      category,
      tables: names.map(table => {
        if (!tables.has(table)) return { table, records: null };
        const { records } = db.prepare(`SELECT COUNT(*) AS records FROM ${table} WHERE ${predicate(table)}`).get(id);
        return { table, records };
      }),
    }));
    const missing = counted.filter(table => !tables.has(table));
    return { training, groups, missing, checkedAt: new Date().toISOString() };
  } finally {
    db.exec('ROLLBACK');
  }
}

function purge(db, id) {
  db.exec('PRAGMA busy_timeout = 5000; PRAGMA foreign_keys = ON; PRAGMA secure_delete = ON; BEGIN IMMEDIATE');
  try {
    const tables = checkTables(db);
    if ([...counted, ...shared].some(table => !tables.has(table))) {
      throw new Error('現在のTransCheckerで起動してから、全サーバーを停止してください');
    }
    const existed = db.prepare('SELECT purged FROM training_purges WHERE training = ?').get(id);
    if (existed) {
      db.exec('COMMIT');
      return { training: id, purged: existed.purged, alreadyPurged: true };
    }
    const training = db.prepare('SELECT closed FROM trainings WHERE id = ?').get(id);
    if (!training?.closed) throw new Error('終了済みのイベントを指定してください');
    const dependents = [...Object.keys(parents), 'trip_transfers'];
    const ownTables = counted.filter(table => !dependents.includes(table));
    for (const table of [...dependents, ...ownTables]) {
      db.prepare(`DELETE FROM ${table} WHERE ${predicate(table)}`).run(id);
    }
    db.prepare('DELETE FROM trainings WHERE id = ?').run(id);
    const purged = Date.now();
    db.prepare('INSERT INTO training_purges VALUES (?, ?)').run(id, purged);
    if (db.prepare('PRAGMA foreign_key_check').get()) throw new Error('参照整合性を確認できません');
    db.exec('COMMIT');
    return { training: id, purged };
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

const [command, id, flag, confirmation, ...extra] = process.argv.slice(2);
try {
  const validId = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
  const receiptsOnly = command === 'receipts' && id === undefined;
  if (!receiptsOnly && (extra.length || !validId.test(id ?? '') || !['preview', 'purge'].includes(command)
    || (command === 'purge' ? flag !== '--confirm' || confirmation !== id : flag !== undefined))) {
    throw new Error('使い方: retention:preview、retention:purge、retention:receipts をREADMEの手順で実行してください');
  }
  const path = process.env.TRANS_DB ?? fileURLToPath(new URL('./data/training.sqlite', import.meta.url));
  if (path === ':memory:') throw new Error('ファイルのデータベースを指定してください');
  if (command === 'purge') {
    const existing = new DatabaseSync(path, { readOnly: true });
    existing.close();
  }
  const db = new DatabaseSync(path, { readOnly: command !== 'purge' });
  try {
    const result = receiptsOnly ? db.prepare('SELECT training, purged FROM training_purges ORDER BY purged, training').all()
      : command === 'preview' ? inventory(db, id) : purge(db, id);
    console.log(JSON.stringify(result, null, 2));
  } finally {
    db.close();
  }
} catch (error) {
  console.error(`処理に失敗しました。 ${error.message}`);
  process.exitCode = 1;
}
