import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createInterface } from 'node:readline';
import { DatabaseSync } from 'node:sqlite';
import { chromium } from 'playwright-core';
import { digest, secret } from '../staff.js';

// Only fictional accounts, a temporary DB and a disposable persistent browser profile.
const root = fileURLToPath(new URL('..', import.meta.url));
const dir = await mkdtemp(join(tmpdir(), 'transchecker-offline-'));
const dbPath = join(dir, 'training.sqlite');
const code = secret();
const training = '00000000-0000-4000-8000-000000000000';
let server, context, errors = [], serverErrors = '';
const hour = 3600000;
const query = (sql, ...args) => {
  const db = new DatabaseSync(dbPath);
  try { db.exec('PRAGMA busy_timeout=5000'); return db.prepare(sql).all(...args); } finally { db.close(); }
};
const count = staff => query('SELECT COUNT(*) n FROM events WHERE staff=?', staff)[0].n;
async function pending(page) {
  return page.evaluate(() => new Promise((resolve, reject) => {
    const open = indexedDB.open('transchecker-oss-training', 1);
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result, tx = db.transaction('pending', 'readonly'), request = tx.objectStore('pending').getAll();
      tx.oncomplete = () => { resolve(request.result); db.close(); }; tx.onabort = () => reject(tx.error);
    };
  }));
}
async function waitUntil(check, label) {
  const until = Date.now() + 15000;
  while (Date.now() < until) { if (await check()) return; await new Promise(resolve => setTimeout(resolve, 50)); }
  throw new Error(`Timed out: ${label}`);
}
async function launch(base, offset = 0, offline = false) {
  context = await chromium.launchPersistentContext(join(dir, 'profile'), {
    ...(process.env.TRANS_CHROME_PATH ? { executablePath: process.env.TRANS_CHROME_PATH } : { channel: 'chrome' }),
    headless: true, viewport: { width: 430, height: 920 },
  });
  await context.setOffline(offline);
  await context.addInitScript(offset => {
    window.__recoveryRealNow = Date.now;
    Date.now = () => window.__recoveryRealNow() + offset;
  }, offset);
  const page = context.pages()[0] ?? await context.newPage();
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(base);
  return page;
}
async function login(page, id) {
  await page.locator('#staff-id').fill(id); await page.locator('#staff-code').fill(code);
  await page.locator('#login-form button').click();
  await page.locator('#issue').waitFor({ state: 'visible' });
  await page.waitForFunction(id => document.querySelector('#signed-in-as').textContent.includes(id), id);
}
async function issue(page) {
  if (await page.locator('#next-issue').isVisible()) await page.locator('#next-issue').click();
  await page.locator('#issue-button').click();
  await page.locator('#issue-result').filter({ hasText: '受付を端末に保存しました' }).waitFor();
}
try {
  await writeFile(join(dir, 'staff.json'), JSON.stringify(['field-a', 'field-b', 'hq'].map(id => ({
    id, role: id === 'hq' ? 'hq' : 'field', hash: digest(code),
  }))), { mode: 0o600 });
  server = spawn(process.execPath, ['server.js'], { cwd: root, env: { ...process.env,
    TRANS_DB: dbPath, TRANS_STAFF_FILE: join(dir, 'staff.json'), PORT: '0', TRANS_HOST: '127.0.0.1', TRANS_TLS_CERT: '', TRANS_TLS_KEY: '',
  }, stdio: ['ignore', 'pipe', 'pipe'] });
  server.stderr.on('data', chunk => serverErrors += chunk);
  const lines = createInterface({ input: server.stdout });
  const base = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Server startup timed out')), 10000);
    lines.on('line', line => { const match = line.match(/^TransChecker: (http:\/\/127\.0\.0\.1:\d+)$/); if (match) { clearTimeout(timer); resolve(match[1]); } });
    server.once('error', reject); server.once('exit', () => { clearTimeout(timer); reject(new Error('Server exited: ' + serverErrors)); });
  });
  // Prepare a real checkpoint through the HQ API, without modifying the production DB.
  const auth = await fetch(base + '/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: 'hq', code }) });
  const cookie = auth.headers.get('set-cookie').split(';')[0];
  const checkpointResponse = await fetch(base + '/api/checkpoints', { method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: JSON.stringify({ training, name: '架空受付拠点' }) });
  assert.equal(checkpointResponse.status, 201);
  const checkpoint = query('SELECT id FROM checkpoints WHERE training=?', training)[0].id;
  let page = await launch(base);
  await login(page, 'field-a');
  await page.locator('#device-settings summary').click(); await page.locator('#device-name').fill('架空端末A'); await page.locator('#device-form button').click();
  await page.locator('[data-view=passage]').click();
  await page.waitForFunction(checkpoint => [...document.querySelector('#checkpoint').options].some(option => option.value === checkpoint + ':checkpoint'), checkpoint);
  await page.locator('#checkpoint').selectOption(checkpoint + ':checkpoint');
  await page.locator('[data-view=issue]').click();
  await page.waitForFunction(() => navigator.serviceWorker.controller && document.querySelector('#offline-status').textContent.includes('準備済み'));
  await context.setOffline(true); await issue(page);
  await waitUntil(async () => (await pending(page)).length === 1, 'first offline record');
  const original = (await pending(page))[0]; assert.equal(count('field-a'), 0);
  await context.close(); context = null;
  // Restart the entire browser, using the same profile; advance client Date.now, not a real 24-hour soak.
  page = await launch(base, 24 * hour, true);
  await page.locator('#issue').waitFor({ state: 'visible' });
  await page.locator('#auth-status').filter({ hasText: 'ログイン期限後' }).waitFor();
  assert.deepEqual((await pending(page))[0], original);
  await page.locator('[data-view=passage]').click();
  assert.equal(await page.locator('#checkpoint').inputValue(), checkpoint + ':checkpoint');
  await page.locator('#code').fill(original.person); await page.locator('#scan-submit').click();
  await waitUntil(async () => (await pending(page)).length === 2, 'offline passage after restart');
  const saved = await pending(page), passage = saved.find(entry => entry.kind === 'passage');
  assert.equal(passage.checkpoint, checkpoint); assert.equal(passage.staff, 'field-a');
  assert.equal(passage.device_name, '架空端末A'); assert.equal(passage.training, training);
  const db = new DatabaseSync(dbPath); db.prepare('UPDATE staff_sessions SET expires=? WHERE staff=?').run(Date.now() - 1, 'field-a'); db.close();
  await page.evaluate(() => { Date.now = window.__recoveryRealNow; }); await context.setOffline(false);
  await page.locator('#sign-in').waitFor({ state: 'visible' });
  assert.deepEqual(await pending(page), saved);
  await login(page, 'field-b');
  await waitUntil(async () => (await page.locator('#sync-status').innerText()).includes('この権限では送信できない記録 2件'), 'foreign staff records held');
  assert.equal(count('field-a'), 0); assert.deepEqual(await pending(page), saved);
  // Server commits, but the browser loses the acknowledgement: keep the local record.
  let lost = false;
  await page.route('**/api/events', async route => {
    if (!lost) { lost = true; const response = await route.fetch(); assert.equal(response.status(), 200); }
    await route.abort();
  });
  await issue(page);
  await waitUntil(async () => count('field-b') === 1 && (await pending(page)).length === 3, 'lost acknowledgement');
  await page.locator('#sync-status').filter({ hasText: '同期できません' }).waitFor();
  await context.close(); context = null;
  page = await launch(base, 0, true);
  await page.locator('#issue').waitFor({ state: 'visible' }); assert.equal((await pending(page)).length, 3);
  await context.setOffline(false);
  await waitUntil(async () => (await pending(page)).length === 2, 'retry after browser restart');
  assert.equal(count('field-b'), 1); assert.deepEqual(await pending(page), saved);
  await page.locator('#logout').click(); await page.locator('#sign-in').waitFor({ state: 'visible' });
  await login(page, 'field-a');
  await waitUntil(async () => (await pending(page)).length === 0, 'original staff resumes');
  assert.equal(count('field-a'), 2); assert.equal(count('field-b'), 1);
  const storedPassage = query('SELECT * FROM events WHERE id=?', passage.id)[0];
  for (const key of ['training', 'staff', 'checkpoint', 'recorded', 'device', 'device_name']) assert.equal(storedPassage[key], passage[key]);
  // Beyond 72 hours: no new recording, but the pending record survives and can be resent after login.
  await context.setOffline(true); await issue(page);
  await waitUntil(async () => (await pending(page)).length === 1, 'record before expiry');
  const beforeExpiry = await pending(page);
  await context.close(); context = null;
  page = await launch(base, 73 * hour, true);
  await page.locator('#sign-in').waitFor({ state: 'visible' });
  assert.equal(await page.locator('#issue-button').isVisible(), false);
  assert.deepEqual(await pending(page), beforeExpiry);
  await page.evaluate(() => { Date.now = window.__recoveryRealNow; }); await context.setOffline(false);
  await waitUntil(async () => (await page.locator('#sign-in').isVisible()) || (await page.locator('#issue').isVisible()), 'reconnection');
  if (await page.locator('#sign-in').isVisible()) await login(page, 'field-a');
  await page.locator('#retry').click();
  await waitUntil(async () => (await pending(page)).length === 0, 'recovery after recording expiry');
  assert.equal(count('field-a'), 3); assert.equal(count('field-b'), 1);
  assert.equal(query('SELECT COUNT(DISTINCT id) n FROM events')[0].n, 4);
  assert.deepEqual(errors, []);
  console.log('PASS: browser restart, simulated 24h/73h, retained checkpoint/device/staff/training/time, staff handoff, lost acknowledgement, idempotent resend, original-staff recovery; 4 records, no loss or double count.');
} finally {
  await context?.close();
  if (server && server.exitCode === null && server.signalCode === null) { const stopped = once(server, 'exit'); server.kill(); await stopped; }
  await rm(dir, { recursive: true, force: true });
}
