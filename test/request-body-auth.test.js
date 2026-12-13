import assert from 'node:assert/strict';
import { test } from 'node:test';
import { request as httpRequest } from 'node:http';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { digest, secret } from '../staff.js';

test('authorization is refreshed after receiving a slow request body', { timeout: 20000 }, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'transchecker-body-'));
  const code = secret(), dbPath = join(dir, 'test.sqlite');
  let server;
  t.after(async () => {
    if (server && server.exitCode === null) { const stopped = once(server, 'exit'); server.kill(); await stopped; }
    await rm(dir, { recursive: true, force: true });
  });
  await writeFile(join(dir, 'staff.json'), JSON.stringify(['hq', 'field'].map(id => ({ id, role: id, hash: digest(code) }))));
  server = spawn(process.execPath, ['server.js'], {
    cwd: new URL('..', import.meta.url), env: { ...process.env, PORT: '0', TRANS_HOST: '127.0.0.1',
      TRANS_TLS_CERT: '', TRANS_TLS_KEY: '', TRANS_DB: dbPath, TRANS_STAFF_FILE: join(dir, 'staff.json') },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  let errors = ''; server.stderr.on('data', data => { errors += data; });
  const lines = createInterface({ input: server.stdout });
  const base = await new Promise((resolve, reject) => {
    lines.on('line', line => { const match = line.match(/^TransChecker: (http:\/\/127\.0\.0\.1:\d+)$/); if (match) resolve(match[1]); });
    server.once('error', reject); server.once('exit', () => reject(new Error(errors)));
  });
  const api = async (path, cookie, body, status = 200) => {
    const response = await fetch(base + path, { method: body === undefined ? 'GET' : 'POST',
      headers: { ...(cookie ? { Cookie: cookie } : {}), 'Content-Type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal: AbortSignal.timeout(5000) });
    assert.equal(response.status, status, path);
    return response;
  };
  const login = async loginCode => (await api('/api/login', null, { id: 'field', code: loginCode })).headers.get('set-cookie').split(';')[0];
  const hq = (await api('/api/login', null, { id: 'hq', code })).headers.get('set-cookie').split(';')[0];
  let field = await login(code);
  const training = '00000000-0000-4000-8000-000000000000';
  const other = await (await api('/api/trainings', hq, { name: '架空の別イベント' }, 201)).json();
  const change = async (action, fields = {}) => {
    const { revision } = await (await api('/api/staff', hq)).json();
    return (await api('/api/staff', hq, { action, id: 'field', expected: revision, request: randomUUID(), ...fields })).json();
  };
  const event = training => ({ id: randomUUID(), person: randomUUID(), device: randomUUID(),
    kind: 'issue', recorded: Date.now(), staff: 'field', training });
  // 100 Continue confirms the server has received headers. Send only a prefix, change
  // authorization through another connection, then finish the body on the original socket.
  const slow = (events, cookie, changeWhileReceiving, path = '/api/events') => new Promise((resolve, reject) => {
    const body = JSON.stringify(events), split = Math.floor(body.length / 2);
    const req = httpRequest(base + path, { method: 'POST', headers: {
      Cookie: cookie, 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body), Expect: '100-continue'
    } }, response => { response.resume(); response.on('end', () => resolve(response.statusCode)); });
    req.setTimeout(5000, () => req.destroy(new Error('Slow request timed out')));
    req.on('error', reject);
    req.once('continue', async () => {
      try { req.write(body.slice(0, split)); await changeWhileReceiving(); req.end(body.slice(split)); }
      catch (error) { req.destroy(error); }
    });
    req.flushHeaders();
  });
  const rows = () => {
    const db = new DatabaseSync(dbPath);
    try { return db.prepare('SELECT id FROM events').all().map(row => row.id).sort(); } finally { db.close(); }
  };
  const denied = [event(training), event(other.id)];
  assert.equal(await slow(denied, field, () => change('scope', { trainings: [other.id] })), 403);
  assert.deepEqual(rows(), []); // A mixed batch cannot partially commit its allowed event.
  await change('scope', { trainings: null });
  await api('/api/events', field, denied);
  const accepted = denied.map(row => row.id).sort(); assert.deepEqual(rows(), accepted);
  const rotatedEvent = event(training);
  let rotated;
  assert.equal(await slow([rotatedEvent], field, async () => { rotated = await change('rotate'); }), 401);
  assert.deepEqual(rows(), accepted);
  field = await login(rotated.code);
  await api('/api/events', field, [rotatedEvent]); accepted.push(rotatedEvent.id); accepted.sort();
  assert.equal(await slow([event(training)], field, () => api('/api/logout', field, {})), 401);
  assert.deepEqual(rows(), accepted);
  field = await login(rotated.code);
  assert.equal(await slow([event(training)], field, async () => {
    const db = new DatabaseSync(dbPath);
    try { db.prepare('UPDATE staff_sessions SET expires=? WHERE staff=?').run(Date.now() - 1, 'field'); } finally { db.close(); }
  }), 401);
  assert.deepEqual(rows(), accepted);
  field = await login(rotated.code);
  assert.equal(await slow([event(training)], field, () => change('disable')), 401);
  assert.deepEqual(rows(), accepted);
  const snapshot = await (await api('/api/staff', hq)).json();
  assert.equal(await slow({ action: 'create', id: 'late-account', role: 'field', trainings: null,
    expected: snapshot.revision, request: randomUUID() }, hq, () => api('/api/logout', hq, {}), '/api/staff'), 401);
  const renewedHq = (await api('/api/login', null, { id: 'hq', code })).headers.get('set-cookie').split(';')[0];
  const after = await (await api('/api/staff', renewedHq)).json();
  assert.equal(after.revision, snapshot.revision);
  assert.deepEqual(after.accounts, snapshot.accounts);
  assert.deepEqual(after.audit, snapshot.audit);
});
