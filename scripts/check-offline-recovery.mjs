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
import { randomUUID } from 'node:crypto';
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
async function login(page, id, loginCode = code) {
  await page.locator('#staff-id').fill(id); await page.locator('#staff-code').fill(loginCode);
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
  // Change real server authorization via the administrator API while the browser is offline.
  const admin = async (path, body, expected = 200) => {
    const response = await fetch(base + path, { method: body ? 'POST' : 'GET',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      ...(body ? { body: JSON.stringify(body) } : {}) });
    assert.equal(response.status, expected, path);
    return response.json();
  };
  const changeStaff = async (action, fields = {}) => {
    const { revision } = await admin('/api/staff');
    return admin('/api/staff', { action, id: 'field-a', expected: revision, request: randomUUID(), ...fields });
  };
  const other = await admin('/api/trainings', { name: '架空権限確認イベント' }, 201);
  await context.close(); context = null; page = await launch(base);
  await page.locator('#issue').waitFor({ state: 'visible' });
  await page.waitForFunction(id => [...document.querySelector('#training').options].some(option => option.value === id), other.id);
  await page.locator('#training').selectOption(training);
  await context.setOffline(true); await issue(page);
  await waitUntil(async () => (await pending(page)).length === 1, 'record before scope removal');
  const revokedRecord = (await pending(page))[0];
  await page.locator('#training').selectOption(other.id); await issue(page);
  await waitUntil(async () => (await pending(page)).length === 2, 'second event record');
  const allowedRecord = (await pending(page)).find(entry => entry.training === other.id);
  await changeStaff('scope', { trainings: [other.id] });
  await context.setOffline(false);
  // A stale client submission must also be rejected, even if online refresh already updated the UI.
  assert.equal(await page.evaluate(async entry => (await fetch('/api/events', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify([entry])
  })).status, revokedRecord), 403);
  await page.locator('#retry').click();
  await page.waitForFunction(id => ![...document.querySelector('#training').options].some(option => option.value === id), training);
  await page.locator('#retry').click();
  await waitUntil(async () => (await pending(page)).length === 1, 'allowed event synchronizes while revoked event is held');
  assert.deepEqual(await pending(page), [revokedRecord]);
  assert.equal(query('SELECT COUNT(*) n FROM events WHERE id=?', revokedRecord.id)[0].n, 0);
  assert.equal(query('SELECT COUNT(*) n FROM events WHERE id=?', allowedRecord.id)[0].n, 1);
  await page.locator('#sync-status').filter({ hasText: 'この権限では送信できない記録 1件' }).waitFor();
  // Restart preserves the blocked record. Re-grant and re-authenticate the original owner.
  await context.close(); context = null; page = await launch(base);
  await page.locator('#issue').waitFor({ state: 'visible' });
  assert.deepEqual(await pending(page), [revokedRecord]);
  await changeStaff('scope', { trainings: null });
  await page.locator('#logout').click(); await login(page, 'field-a');
  await waitUntil(async () => (await pending(page)).length === 0, 're-granted record acknowledged');
  for (const entry of [revokedRecord, allowedRecord]) {
    const stored = query('SELECT * FROM events WHERE id=?', entry.id)[0];
    for (const key of ['training', 'staff', 'recorded', 'device', 'device_name']) assert.equal(stored[key], entry[key]);
  }
  await page.locator('#training').selectOption(training);
  // Deterministically pause before server authorization, then revoke the event grant.
  await context.setOffline(true); await issue(page);
  await waitUntil(async () => (await pending(page)).length === 1, 'record before in-flight revocation');
  const inFlight = (await pending(page))[0];
  let intercepted = false, releaseRequest;
  const requestGate = new Promise(resolve => { releaseRequest = resolve; });
  await page.route('**/api/events', async route => {
    if (intercepted) return route.abort();
    intercepted = true; await requestGate;
    const response = await route.fetch();
    assert.equal(response.status(), 403);
    await route.fulfill({ response });
  });
  await context.setOffline(false);
  await waitUntil(() => intercepted, 'upload intercepted before authorization');
  await changeStaff('scope', { trainings: [other.id] });
  const refused = page.waitForResponse(response => response.url() === base + '/api/events' && response.status() === 403);
  releaseRequest(); await refused;
  await page.waitForFunction(id => ![...document.querySelector('#training').options].some(option => option.value === id), training);
  assert.deepEqual(await pending(page), [inFlight]);
  assert.equal(query('SELECT COUNT(*) n FROM events WHERE id=?', inFlight.id)[0].n, 0);
  await page.unroute('**/api/events');
  await changeStaff('scope', { trainings: null });
  await page.locator('#logout').click(); await login(page, 'field-a');
  await waitUntil(async () => (await pending(page)).length === 0, 'in-flight rejection recovers after grant');

  // Revoke after the server commits but before its acknowledgement reaches the browser.
  await page.locator('#training').selectOption(training);
  await context.setOffline(true); await issue(page);
  await waitUntil(async () => (await pending(page)).length === 1, 'record before delayed acknowledgement');
  const committed = (await pending(page))[0];
  let committedResponse = false, releaseAck;
  const ackGate = new Promise(resolve => { releaseAck = resolve; });
  await page.route('**/api/events', async route => {
    if (committedResponse) return route.abort();
    const response = await route.fetch(); assert.equal(response.status(), 200);
    committedResponse = true; await ackGate; await route.fulfill({ response });
  });
  await context.setOffline(false);
  await waitUntil(() => committedResponse, 'server committed before delayed acknowledgement');
  assert.deepEqual(await pending(page), [committed]);
  assert.equal(query('SELECT COUNT(*) n FROM events WHERE id=?', committed.id)[0].n, 1);
  await changeStaff('scope', { trainings: [other.id] });
  releaseAck();
  await waitUntil(async () => (await pending(page)).length === 0, 'valid acknowledgement clears committed record');
  await page.unroute('**/api/events');
  await changeStaff('scope', { trainings: null });
  await page.locator('#logout').click(); await login(page, 'field-a');

  // Two tabs read the same IndexedDB queue before either receives an acknowledgement.
  await page.locator('#training').selectOption(training);
  const second = await context.newPage();
  second.on('pageerror', error => errors.push(error.message));
  await second.goto(base); await second.locator('#issue').waitFor({ state: 'visible' });
  await context.setOffline(true); await issue(page);
  await waitUntil(async () => (await pending(page)).length === 1, 'record shared by two tabs');
  const shared = (await pending(page))[0];
  const requests = [], responses = [];
  let releaseTabs;
  const tabsGate = new Promise(resolve => { releaseTabs = resolve; });
  const tabRoute = async route => {
    requests.push(route.request().postDataJSON());
    const index = requests.length;
    if (index > 2) return route.abort();
    await tabsGate;
    const response = await route.fetch(); responses.push(response.status());
    if (index === 1) await route.abort(); // Lose one reply; the other tab receives a valid acknowledgement.
    else await route.fulfill({ response });
  };
  await page.route('**/api/events', tabRoute); await second.route('**/api/events', tabRoute);
  await context.setOffline(false);
  await waitUntil(() => requests.length === 2, 'both tabs submitted the shared record');
  for (const batch of requests) assert.deepEqual(batch, [shared]);
  assert.deepEqual(await pending(page), [shared]);
  releaseTabs();
  await waitUntil(async () => responses.length === 2 && (await pending(page)).length === 0, 'concurrent tabs acknowledge without duplicates');
  assert.deepEqual(responses, [200, 200]);
  await page.unroute('**/api/events'); await second.close();
  for (const entry of [inFlight, committed, shared]) {
    const stored = query('SELECT * FROM events WHERE id=?', entry.id);
    assert.equal(stored.length, 1);
    for (const key of ['training', 'staff', 'recorded', 'device', 'device_name']) assert.equal(stored[0][key], entry[key]);
  }
  await page.locator('#retry').click();
  // Switching the shared login in another tab must not send A's records as B.
  await context.setOffline(true); await issue(page);
  await waitUntil(async () => (await pending(page)).length === 1, 'A record before cross-tab switch');
  const switchedRecord = (await pending(page))[0];
  let switchIntercepted = false, releaseSwitch, switchStatus;
  const switchGate = new Promise(resolve => { releaseSwitch = resolve; });
  await page.route('**/api/events', async route => {
    if (switchIntercepted) return route.abort();
    switchIntercepted = true; await switchGate;
    const response = await route.fetch(); switchStatus = response.status();
    await route.fulfill({ response });
  });
  await context.setOffline(false);
  await waitUntil(() => switchIntercepted, 'A upload held while another tab changes login');
  const operatorTab = await context.newPage();
  operatorTab.on('pageerror', error => errors.push(error.message));
  await operatorTab.route('**/api/events', route => route.abort());
  await operatorTab.goto(base); await operatorTab.locator('#issue').waitFor({ state: 'visible' });
  await operatorTab.locator('#logout').click(); await login(operatorTab, 'field-b');
  await page.waitForFunction(() => document.querySelector('#signed-in-as').textContent.includes('field-b'));
  releaseSwitch();
  await waitUntil(() => switchStatus !== undefined, 'old session response after switch');
  assert.equal(switchStatus, 401);
  assert.deepEqual(await pending(page), [switchedRecord]);
  assert.equal(query('SELECT COUNT(*) n FROM events WHERE id=?', switchedRecord.id)[0].n, 0);
  assert.ok((await page.locator('#signed-in-as').innerText()).includes('field-b'));
  await page.unroute('**/api/events');
  await operatorTab.locator('#logout').click(); await login(operatorTab, 'field-a');
  await page.waitForFunction(() => document.querySelector('#signed-in-as').textContent.includes('field-a'));
  await waitUntil(async () => (await pending(page)).length === 0, 'A returns and recovers its record');

  // An already committed A acknowledgement can arrive after B records a new item.
  await context.setOffline(true); await issue(page);
  await waitUntil(async () => (await pending(page)).length === 1, 'A record before delayed cross-tab acknowledgement');
  const switchedAck = (await pending(page))[0];
  let switchCommitted = false, releaseSwitchAck;
  const switchAckGate = new Promise(resolve => { releaseSwitchAck = resolve; });
  await page.route('**/api/events', async route => {
    if (switchCommitted) return route.abort();
    const response = await route.fetch(); assert.equal(response.status(), 200);
    switchCommitted = true; await switchAckGate; await route.fulfill({ response });
  });
  await context.setOffline(false);
  await waitUntil(() => switchCommitted, 'A committed before switching to B');
  await operatorTab.locator('#logout').click(); await login(operatorTab, 'field-b');
  await page.waitForFunction(() => document.querySelector('#signed-in-as').textContent.includes('field-b'));
  await issue(operatorTab);
  await waitUntil(async () => (await pending(page)).length === 2, 'B queues new record before A acknowledgement');
  const bRecord = (await pending(page)).find(entry => entry.staff === 'field-b');
  assert.ok(bRecord);
  releaseSwitchAck();
  await waitUntil(async () => (await pending(page)).length === 1, 'A acknowledgement clears only A record');
  assert.deepEqual(await pending(page), [bRecord]);
  await page.unroute('**/api/events'); await operatorTab.unroute('**/api/events');
  await operatorTab.locator('#retry').click();
  await waitUntil(async () => (await pending(page)).length === 0, 'B record recovers independently');
  for (const entry of [switchedRecord, switchedAck, bRecord]) {
    const stored = query('SELECT * FROM events WHERE id=?', entry.id);
    assert.equal(stored.length, 1);
    for (const key of ['training', 'staff', 'recorded', 'device', 'device_name']) assert.equal(stored[0][key], entry[key]);
  }
  await operatorTab.locator('#logout').click(); await login(operatorTab, 'field-a');
  await page.waitForFunction(() => document.querySelector('#signed-in-as').textContent.includes('field-a'));
  await operatorTab.close();
  await context.setOffline(true); await issue(page);
  await waitUntil(async () => (await pending(page)).length === 1, 'record before code rotation');
  const rotatedRecords = await pending(page);
  const rotated = await changeStaff('rotate');
  const unauthorized = page.waitForResponse(response => ['/api/events', '/api/session'].some(path => response.url() === base + path) && response.status() === 401);
  await context.setOffline(false); await unauthorized;
  await page.locator('#sign-in').waitFor({ state: 'visible' });
  assert.deepEqual(await pending(page), rotatedRecords);
  assert.equal(query('SELECT COUNT(*) n FROM events WHERE id=?', rotatedRecords[0].id)[0].n, 0);
  await login(page, 'field-a', rotated.code);
  await waitUntil(async () => (await pending(page)).length === 0, 'new credential recovers original owner records');
  const rotatedStored = query('SELECT * FROM events WHERE id=?', rotatedRecords[0].id)[0];
  for (const key of ['training', 'staff', 'recorded', 'device', 'device_name']) assert.equal(rotatedStored[key], rotatedRecords[0][key]);
  await page.locator('#retry').click();
  assert.equal(query('SELECT COUNT(*) n FROM events WHERE id=?', rotatedRecords[0].id)[0].n, 1);
  await context.setOffline(true); await issue(page);
  await waitUntil(async () => (await pending(page)).length === 1, 'record before account disabled');
  const disabledRecords = await pending(page);
  await changeStaff('disable');
  const disabled = page.waitForResponse(response => ['/api/events', '/api/session'].some(path => response.url() === base + path) && response.status() === 401);
  await context.setOffline(false); await disabled;
  await page.locator('#sign-in').waitFor({ state: 'visible' });
  assert.deepEqual(await pending(page), disabledRecords);
  await page.locator('#staff-id').fill('field-a'); await page.locator('#staff-code').fill(rotated.code);
  const rejectedLogin = page.waitForResponse(response => response.url() === base + '/api/login' && response.status() === 401);
  await page.locator('#login-form button').click(); await rejectedLogin;
  assert.deepEqual(await pending(page), disabledRecords);
  assert.equal(query('SELECT COUNT(*) n FROM events WHERE id=?', disabledRecords[0].id)[0].n, 0);
  await context.close(); context = null; page = await launch(base);
  await page.locator('#sign-in').waitFor({ state: 'visible' });
  assert.deepEqual(await pending(page), disabledRecords);
  assert.equal(query('SELECT COUNT(*) n FROM events')[0].n, 13);
  assert.equal(query('SELECT COUNT(DISTINCT id) n FROM events')[0].n, 13);
  assert.deepEqual(errors, []);
  console.log('PASS: browser restart, simulated 24h/73h, retained checkpoint/device/staff/training/time, staff handoff, lost acknowledgement, idempotent resend, original-staff recovery, scope removal/re-grant with mixed-event queues, code rotation and account disable; in-flight revocation before authorization and after commit, concurrent tabs with a lost reply; cross-tab A→B→A handoff before authorization and after commit; 13 acknowledged records and 1 disabled-account record retained, no loss or double count.');
} finally {
  await context?.close();
  if (server && server.exitCode === null && server.signalCode === null) { const stopped = once(server, 'exit'); server.kill(); await stopped; }
  await rm(dir, { recursive: true, force: true });
}
