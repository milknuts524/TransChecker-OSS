import { assertSupportedSchema } from './database-schema.js';
import { createHash } from 'node:crypto';
import { constants, createReadStream, existsSync } from 'node:fs';
import { chmod, copyFile, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { readStaff, staffFile } from './staff.js';
const databaseName = 'training.sqlite';
const staffName = 'staff.json';
const manifestName = 'manifest.json';
const dataFiles = [databaseName, staffName];
const version = 1;
const operatingDatabase = process.env.TRANS_DB ?? fileURLToPath(new URL('./data/training.sqlite', import.meta.url));
async function sha256(path) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest('hex');
}
function checkDatabase(db) {
  assertSupportedSchema(db);
  const integrity = db.prepare('PRAGMA quick_check').all();
  if (integrity.length !== 1 || integrity[0].quick_check !== 'ok') {
    throw new Error('SQLiteの整合性チェックに失敗しました');
  }
  const {
    count
  } = db.prepare("SELECT COUNT(*) AS count FROM sqlite_schema WHERE type = 'table' AND name IN ('trainings', 'events')").get();
  if (count !== 2) throw new Error('TransCheckerのデータベースを指定してください');
}
async function createDirectory(path, operation) {
  try {
    await mkdir(path, {
      mode: 0o700
    });
  } catch (error) {
    if (error.code === 'EEXIST') throw new Error('出力先はすでに存在します。新しいフォルダ名を指定してください');
    throw error;
  }
  try {
    await operation();
  } catch (error) {
    await rm(path, {
      recursive: true,
      force: true
    });
    throw error;
  }
}
async function backup(destination) {
  const source = operatingDatabase;
  if (source === ':memory:') throw new Error('メモリ上のデータベースはバックアップできません');
  await createDirectory(destination, async () => {
    const database = join(destination, databaseName);
    const sourceDb = new DatabaseSync(source, {
      readOnly: true
    });
    try {
      sourceDb.prepare('VACUUM INTO ?').run(database);
    } finally {
      sourceDb.close();
    }
    await chmod(database, 0o600);
    const snapshot = new DatabaseSync(database);
    let accounts;
    try {
      checkDatabase(snapshot);
      if (snapshot.prepare("SELECT 1 FROM sqlite_schema WHERE name='staff_registry'").get() && snapshot.prepare('SELECT 1 FROM staff_registry WHERE id=1').get()) {
        accounts = snapshot.prepare('SELECT payload FROM staff_accounts ORDER BY id').all().map(row => JSON.parse(row.payload));
      }
      const sessions = snapshot.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'staff_sessions'").get();
      if (sessions) snapshot.exec('PRAGMA secure_delete = ON; DELETE FROM staff_sessions;');
    } finally {
      snapshot.close();
    }
    const staff = join(destination, staffName);
    if (accounts) await writeFile(staff, JSON.stringify(accounts, null, 2) + '\n', {
      flag: 'wx',
      mode: 0o600
    });else await copyFile(staffFile, staff, constants.COPYFILE_EXCL);
    await chmod(staff, 0o600);
    if (!readStaff(staff).size) throw new Error('担当者設定が空です');
    const files = Object.fromEntries(await Promise.all(dataFiles.map(async name => [name, await sha256(join(destination, name))])));
    await writeFile(join(destination, manifestName), JSON.stringify({
      version,
      created: new Date().toISOString(),
      files
    }, null, 2) + '\n', {
      flag: 'wx',
      mode: 0o600
    });
  });
}
function purgeReceipts(db) {
  if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'training_purges'").get()) return [];
  if (db.prepare('SELECT 1 FROM training_purges JOIN trainings ON trainings.id = training_purges.training LIMIT 1').get()) {
    throw new Error('削除済みイベントのデータが残っています');
  }
  return db.prepare('SELECT training, purged FROM training_purges').all();
}
async function requiredPurgeReceipts() {
  const receipts = [];
  if (existsSync(operatingDatabase)) {
    const current = new DatabaseSync(operatingDatabase, {
      readOnly: true
    });
    try {
      receipts.push(...purgeReceipts(current));
    } finally {
      current.close();
    }
  }
  if (process.env.TRANS_PURGE_RECEIPTS) {
    const saved = JSON.parse(await readFile(process.env.TRANS_PURGE_RECEIPTS, 'utf8'));
    const id = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
    if (!Array.isArray(saved) || !saved.every(row => typeof row?.training === 'string' && id.test(row.training) && Number.isSafeInteger(row.purged) && row.purged > 0)) {
      throw new Error('削除記録ファイルの形式を確認してください');
    }
    receipts.push(...saved);
  }
  return receipts;
}
async function restore(source, destination) {
  const manifest = JSON.parse(await readFile(join(source, manifestName), 'utf8'));
  if (manifest?.version !== version || !dataFiles.every(name => /^[0-9a-f]{64}$/.test(manifest.files?.[name] ?? ''))) {
    throw new Error('対応するバックアップの一覧ファイルを確認してください');
  }
  const required = await requiredPurgeReceipts();
  await createDirectory(destination, async () => {
    for (const name of dataFiles) {
      const output = join(destination, name);
      await copyFile(join(source, name), output, constants.COPYFILE_EXCL);
      await chmod(output, 0o600);
      if ((await sha256(output)) !== manifest.files[name]) throw new Error(`バックアップが破損しています（${name}）`);
    }
    const database = new DatabaseSync(join(destination, databaseName), {
      readOnly: true
    });
    try {
      checkDatabase(database);
      if (database.prepare("SELECT 1 FROM sqlite_schema WHERE name='staff_registry'").get() && database.prepare('SELECT 1 FROM staff_registry WHERE id=1').get()) {
        const stored = database.prepare('SELECT id, payload FROM staff_accounts ORDER BY id').all();
        const exported = readStaff(join(destination, staffName));
        if (stored.length !== exported.size || stored.some(row => JSON.stringify(JSON.parse(row.payload)) !== JSON.stringify(exported.get(row.id)))) {
          throw new Error('担当者設定とSQLiteの内容が一致しません');
        }
      }
      const included = new Map(purgeReceipts(database).map(row => [row.training, row.purged]));
      if (required.some(row => (included.get(row.training) ?? 0) < row.purged)) {
        throw new Error('削除記録が欠けています。削除済みイベントが復元されるおそれがあります');
      }
    } finally {
      database.close();
    }
    if (!readStaff(join(destination, staffName)).size) throw new Error('担当者設定が空です');
  });
}
const [command, ...paths] = process.argv.slice(2);
try {
  if (command === 'backup' && paths.length === 1) await backup(resolve(paths[0]));else if (command === 'restore' && paths.length === 2) await restore(resolve(paths[0]), resolve(paths[1]));else throw new Error('使い方: npm run backup -- <新規フォルダ> または npm run restore -- <バックアップ> <新規フォルダ>');
  console.log(`完了: ${resolve(paths.at(-1))}`);
} catch (error) {
  console.error(`処理に失敗しました。 ${error.message}`);
  process.exitCode = 1;
}
