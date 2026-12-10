import assert from 'node:assert/strict';
import { test } from 'node:test';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { cp, mkdtemp, readdir, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { randomUUID } from 'node:crypto';
import { demoAccounts, demoCode } from '../demo/seed.js';
const root = new URL('..', import.meta.url);

test('submission demo initializes separately, all roles work, seeded totals match and restart preserves edits', { timeout: 30000 }, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'transchecker-demo-test-'));
  let child;
  async function stop() { if (child && child.exitCode === null && child.signalCode === null) { const end = once(child, 'exit'); child.kill(); await end; } }
  t.after(async () => { await stop(); await rm(dir, { recursive: true, force: true }); });
  for (const file of (await readdir(root)).filter(file => file.endsWith('.js') || file === 'package.json')) await cp(new URL(file, root), join(dir, file));
  for (const folder of ['public', 'demo']) await cp(new URL(folder, root), join(dir, folder), { recursive: true });
  for (const name of ['jsqr', 'qrcode-generator']) await cp(new URL('node_modules/' + name, root), join(dir, 'node_modules', name), { recursive: true });
  const untouched = join(dir, 'not-demo.sqlite'); await writeFile(untouched, 'do not touch');
  async function start() {
    child = spawn(process.execPath, ['demo-launch.js', '--no-open', '--port=0'], { cwd: dir,
      env: { ...process.env, TRANS_DB: untouched, TRANS_STAFF_FILE: join(dir, 'not-demo-staff.json'), TRANS_TLS_CERT: 'not-used', TRANS_TLS_KEY: 'not-used' }, stdio: ['ignore', 'pipe', 'pipe'] });
    let errors = ''; child.stderr.on('data', chunk => errors += chunk);
    return new Promise((resolve, reject) => {
      const lines = createInterface({ input: child.stdout });
      lines.on('line', line => { const match = line.match(/^デモ案内: (http:\/\/127\.0\.0\.1:\d+)\/demo$/); if (match) resolve(match[1]); });
      child.once('error', reject); child.once('exit', () => reject(new Error(errors)));
    });
  }
  let base = await start();
  const fetchJSON = async (path, cookie, body, expected = 200) => {
    const response = await fetch(base + path, { method: body === undefined ? 'GET' : 'POST',
      headers: { ...(cookie ? { Cookie: cookie } : {}), ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
      body: body === undefined ? undefined : JSON.stringify(body) });
    assert.equal(response.status, expected, path); return response.json();
  };
  async function login(id) {
    const response = await fetch(base + '/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id, code: demoCode }) });
    assert.equal(response.status, 200, id); const account = await response.json();
    return { cookie: response.headers.get('set-cookie').split(';')[0], account };
  }
  const state = await fetchJSON('/api/demo'); assert.equal(state.participants.length, 6);
  const accounts = new Map();
  for (const { id, role } of demoAccounts) { const logged = await login(id); assert.equal(logged.account.role, role); accounts.set(id, logged.cookie); }
  const overview = await fetchJSON(`/api/summary?training=${state.training}`,accounts.get('demo-hq'));
  assert.equal(overview.rows.length,6);assert.equal(overview.trips[0].arrived,1);
  const roster = await fetchJSON(`/api/attendance?training=${state.training}`, accounts.get('demo-hq'));
  assert.equal(roster.rows.filter(row => row.checked !== null).length, 2);
  const event = { id: randomUUID(), person: randomUUID(), training: state.training, device: randomUUID(), recorded: Date.now(), staff: 'demo-field', kind: 'issue' };
  await fetchJSON('/api/events', accounts.get('demo-field'), [event]);
  assert.equal(await readFile(untouched, 'utf8'), 'do not touch');
  await stop(); base = await start();
  assert.deepEqual(await fetchJSON('/api/demo'), state);
  const hq = await login('demo-hq');
  assert.equal((await fetchJSON(`/api/summary?training=${state.training}`, hq.cookie)).rows.length, 7);
  assert.equal((await fetchJSON(`/api/attendance?training=${state.training}`, hq.cookie)).rows.length, 6);
  // Incomplete initialization must not reset or overwrite existing data.
  await stop(); await rm(join(dir, 'demo-data', 'demo-state.json'));
  await assert.rejects(start(), /初期化が未完了/);
  assert.equal(await readFile(untouched, 'utf8'), 'do not touch');
});
