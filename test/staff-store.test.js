import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { prepareStaffStore } from '../staff-store.js';
import { prepareStaffManagement } from '../staff-management.js';
import { digest, readStaff } from '../staff.js';
const accounts = new Map([['hq', { id: 'hq', role: 'hq', hash: digest('manager') }], ['field', { id: 'field', role: 'field', hash: digest('original') }]]);
const worker = `
import { DatabaseSync } from 'node:sqlite';
import { prepareStaffStore } from './staff-store.js';
import { prepareStaffManagement } from './staff-management.js';
const db=new DatabaseSync(process.env.STAFF_TEST_DB);db.exec('PRAGMA busy_timeout=5000');
const store=prepareStaffStore(db,()=>{throw new Error('unexpected reimport')});
const manager=prepareStaffManagement(db,{get:()=>true},store);
const point=process.env.STAFF_TEST_POINT;
if(point&&point!=='commit') {
 db.function('crash',()=>process.kill(process.pid,'SIGKILL'));
 const target=point==='audit'?'BEFORE INSERT ON staff_management_audit':point==='account'?'AFTER UPDATE ON staff_accounts':'AFTER INSERT ON staff_requests';
 db.exec('CREATE TEMP TRIGGER crash_staff '+target+' BEGIN SELECT crash(); END');
}
const result=manager.change(JSON.parse(process.env.STAFF_TEST_BODY),store.read().get('hq'));
if(point==='commit')process.kill(process.pid,'SIGKILL');
console.log(JSON.stringify({status:result.status,replayed:result.replayed}));db.close();`;
function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'transchecker-staff-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, 'staff.sqlite');
  const db = new DatabaseSync(path); const store = prepareStaffStore(db, () => accounts);
  const management = prepareStaffManagement(db, { get: () => true }, store);
  return { db, store, management, path };
}
const body = () => ({ id: 'field', action: 'rotate', expected: 0, request: randomUUID() });
const environment = (path, request, point = '') => ({ ...process.env, STAFF_TEST_DB: path, STAFF_TEST_BODY: JSON.stringify(request), STAFF_TEST_POINT: point });

test('bootstrap is atomic and runs once; audit failure rolls back credentials, revision and retry receipt', t => {
  const { db, store, management } = fixture(t);
  try {
    assert.equal(prepareStaffStore(db, () => { throw new Error('must not read changed JSON'); }).read().size, 2);
    db.exec("CREATE TRIGGER fail_staff_audit BEFORE INSERT ON staff_management_audit BEGIN SELECT RAISE(ABORT,'audit failure'); END");
    assert.throws(() => management.change(body(), accounts.get('hq')), /audit failure/);
    assert.equal(store.read().get('field').hash, digest('original')); assert.equal(store.revision(), 0);
    assert.equal(db.prepare('SELECT COUNT(*) n FROM staff_requests').get().n, 0);
    db.exec('DROP TRIGGER fail_staff_audit');
    const command = body(), first = management.change(command, accounts.get('hq'));
    assert.equal(first.status, 200); assert.ok(first.code);
    assert.deepEqual(management.change(command, accounts.get('hq')), { status: 200, replayed: true });
    assert.equal(management.change({ ...command, action: 'disable' }, accounts.get('hq')).status, 409);
    assert.equal(management.audit().length, 1); assert.equal(store.revision(), 1);
    assert.ok(!JSON.stringify(db.prepare('SELECT * FROM staff_requests').all()).includes(first.code));
  } finally { db.close(); }
  const broken = new DatabaseSync(':memory:');
  try {
    assert.throws(() => prepareStaffStore(broken, () => new Map([
      ['a', { id: 'same', role: 'hq' }], ['b', { id: 'same', role: 'field' }],
    ])), /UNIQUE/);
    assert.equal(broken.prepare('SELECT COUNT(*) n FROM staff_accounts').get().n, 0);
    assert.equal(broken.prepare('SELECT COUNT(*) n FROM staff_registry').get().n, 0);
  } finally { broken.close(); }
});

test('process termination before commit leaves no partial change; after commit a retry never rotates twice', t => {
  for (const point of ['audit', 'account', 'receipt', 'commit']) {
    const { db, path, store, management } = fixture(t), command = body();
    const child = spawnSync(process.execPath, ['--input-type=module', '-e', worker], { env: environment(path, command, point), encoding: 'utf8', timeout: 5000 });
    assert.equal(child.signal, 'SIGKILL', child.stderr);
    const committed = point === 'commit';
    assert.equal(store.revision(), committed ? 1 : 0);
    assert.equal(management.audit().length, committed ? 1 : 0);
    assert.equal(store.read().get('field').hash === digest('original'), !committed);
    assert.equal(db.prepare('SELECT COUNT(*) n FROM staff_requests').get().n, committed ? 1 : 0);
    if (committed) assert.deepEqual(management.change(command, accounts.get('hq')), { status: 200, replayed: true });
    db.close();
  }
});

test('separate processes editing the same revision commit exactly one credential and audit update', async t => {
  const { db, path, store, management } = fixture(t);
  try {
    const run = command => new Promise((resolve, reject) => {
      const child = spawn(process.execPath, ['--input-type=module', '-e', worker], { env: environment(path, command), stdio: ['ignore', 'pipe', 'pipe'] });
      let output = '', errors = ''; child.stdout.on('data', data => output += data); child.stderr.on('data', data => errors += data);
      child.on('error', reject); child.on('close', code => code === 0 ? resolve(JSON.parse(output)) : reject(new Error(errors)));
    });
    const results = await Promise.all([run(body()), run(body())]);
    assert.deepEqual(results.map(result => result.status).sort(), [200, 409]);
    assert.equal(store.revision(), 1); assert.equal(management.audit().length, 1);
  } finally { db.close(); }
});


test('legacy JSON plus SQLite backup restores and imports without changing existing credentials or grants', t => {
  const dir = mkdtempSync(join(tmpdir(), 'transchecker-staff-legacy-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, 'legacy.sqlite'), staffPath = join(dir, 'legacy.json');
  const db = new DatabaseSync(path);
  db.exec('CREATE TABLE trainings(id TEXT PRIMARY KEY); CREATE TABLE events(id TEXT PRIMARY KEY)'); db.close();
  writeFileSync(staffPath, JSON.stringify([...accounts.values()]));
  const env = { ...process.env, TRANS_DB: path, TRANS_STAFF_FILE: staffPath };
  const backup = join(dir, 'backup'), restored = join(dir, 'restored');
  for (const args of [['backup', backup], ['restore', backup, restored]]) {
    const result = spawnSync(process.execPath, ['backup.js', ...args], { env, encoding: 'utf8', timeout: 5000 });
    assert.equal(result.status, 0, result.stderr);
  }
  const imported = new DatabaseSync(join(restored, 'training.sqlite'));
  try {
    const store = prepareStaffStore(imported, () => readStaff(join(restored, 'staff.json')));
    assert.deepEqual([...store.read().values()], [...accounts.values()].sort((a,b)=>a.id.localeCompare(b.id)));
    assert.equal(store.revision(), 0);
  } finally { imported.close(); }
});
