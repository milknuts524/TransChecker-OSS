import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { appendFile, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { digest, secret } from '../staff.js';
test('concurrent recovery, retry, training isolation, and cancellation', {
  timeout: 30000
}, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'transchecker-test-'));
  const accounts = [['field', 'field'], ['hq', 'hq']].map(([id, role]) => ({
    id,
    role,
    code: secret()
  }));
  const staffFile = join(dir, 'staff.json');
  await writeFile(staffFile, JSON.stringify(accounts.map(({
    id,
    role,
    code
  }) => ({
    id,
    role,
    hash: digest(code)
  }))));
  const environment = {
    ...process.env,
    PORT: '0',
    TRANS_HOST: '127.0.0.1',
    TRANS_TLS_CERT: '',
    TRANS_TLS_KEY: '',
    TRANS_DB: join(dir, 'test.sqlite'),
    TRANS_STAFF_FILE: staffFile
  };
  const cwd = new URL('..', import.meta.url);
  let child;
  async function stop() {
    if (child && child.exitCode === null && child.signalCode === null) {
      const closed = once(child, 'close');
      child.kill();
      await closed;
    }
  }
  t.after(async () => {
    await stop();
    await rm(dir, {
      recursive: true,
      force: true
    });
  });
  function start(env) {
    child = spawn(process.execPath, ['server.js'], {
      cwd,
      env,
      stdio: ['ignore', 'pipe', 'pipe']
    });
    let errors = '';
    child.stderr.setEncoding('utf8').on('data', chunk => {
      errors += chunk;
    });
    const lines = createInterface({
      input: child.stdout
    });
    return new Promise((resolve, reject) => {
      lines.on('line', line => {
        const match = line.match(/^TransChecker: (http:\/\/127\.0\.0\.1:\d+)$/);
        if (match) resolve(match[1]);
      });
      child.once('error', reject);
      child.once('close', () => reject(new Error(errors || 'Server exited before startup')));
      t.signal.addEventListener('abort', () => reject(t.signal.reason), {
        once: true
      });
    });
  }
  let base = await start(environment);
  async function request(path, {
    cookie,
    body,
    etag,
    authorization,
    status = 200
  } = {}) {
    const headers = cookie ? {
      Cookie: cookie
    } : {};
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (etag) headers['If-None-Match'] = etag;
    if (authorization) headers.Authorization = 'Bearer ' + authorization;
    const response = await fetch(base + path, {
      headers,
      method: body === undefined ? 'GET' : 'POST',
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(5000)
    });
    assert.equal(response.status, status, path);
    return response;
  }
  const [field, hq] = await Promise.all(accounts.map(async ({
    id,
    code
  }) => {
    const response = await request('/api/login', {
      body: {
        id,
        code
      }
    });
    const cookie = response.headers.get('set-cookie').split(';')[0];
    await response.json();
    return cookie;
  }));
  const post = async (path, cookie, body, status = 200) => {
    if (path === '/api/staff' && body.expected === undefined) {
      const fixtureDb = new DatabaseSync(environment.TRANS_DB);
      const expected = fixtureDb.prepare('SELECT revision FROM staff_registry WHERE id=1').get().revision;
      fixtureDb.close();
      body = {
        ...body,
        expected,
        request: randomUUID()
      };
    }
    return (await request(path, {
      cookie,
      body,
      status
    })).json();
  };
  const get = async (path, cookie = hq) => (await request(path, {
    cookie
  })).json();
  await request('/api/demo', {
    status: 404
  });
  await request('/demo', {
    status: 404
  });
  await request('/demo.js', {
    status: 404
  });
  const older = await post('/api/trainings', hq, {
    name: '模擬移動A'
  }, 201);
  await post('/api/trips', hq, {
    training: older.id,
    name: '1便',
    boarding: '集合場所',
    destination: '到着先'
  }, 201);
  const [trip] = await get(`/api/trips?training=${older.id}`, field);
  const newer = await post('/api/trainings', hq, {
    name: '模擬移動B'
  }, 201);
  const timestamp = Date.now() - 10000;
  const clients = Array.from({
    length: 24
  }, () => randomUUID());
  const histories = clients.map(device => Array.from({
    length: 12
  }, () => {
    const person = randomUUID();
    const common = {
      training: older.id,
      staff: 'field',
      device,
      person
    };
    return [{
      ...common,
      id: randomUUID(),
      kind: 'issue',
      recorded: timestamp
    }, {
      ...common,
      id: randomUUID(),
      kind: 'passage',
      trip: trip.id,
      stage: 'boarding',
      recorded: timestamp + 1000
    }, {
      ...common,
      id: randomUUID(),
      kind: 'passage',
      trip: trip.id,
      stage: 'arrival',
      recorded: timestamp + 2000
    }];
  }));
  const newest = {
    ...histories[0][0][0],
    id: randomUUID(),
    person: randomUUID(),
    training: newer.id
  };
  const summary = training => get(`/api/summary?training=${training.id}`);
  const idle = {
    training: older.id,
    device: randomUUID(),
    name: '通信のみの模擬端末'
  };
  const beforeContact = Date.now();
  await post('/api/device-contact', field, idle);
  await post('/api/device-contact', hq, idle, 403);
  const [idleStatus] = (await summary(older)).devices;
  assert.equal(idleStatus.name, idle.name);
  assert.equal(idleStatus.recorded, null);
  assert.ok(idleStatus.contacted >= beforeContact);
  const send = async batch => {
    const result = await post('/api/events', field, batch);
    assert.deepEqual(result.accepted, batch.map(event => event.id));
  };
  await send([newest]);
  await Promise.all(histories.map(entries => send(entries.map(events => events[2]))));
  const population = clients.length * 12;
  let state = await summary(older);
  assert.equal(state.rows.length, population);
  assert.ok(state.rows.every(row => !row.issued && row.stage === 'arrival'));
  assert.equal(state.trips[0].arrived, population);
  assert.equal(state.trips[0].boarded, 0);
  const batches = histories.map(entries => entries.flat());
  await Promise.all(batches.flatMap(batch => [send(batch), send(batch)]));
  state = await summary(older);
  assert.equal(state.rows.length, population);
  assert.ok(state.rows.every(row => row.issued && row.stage === 'arrival'));
  assert.deepEqual(state.trips.map(({
    boarded,
    arrived,
    awaiting
  }) => [boarded, arrived, awaiting]), [[population, population, 0]]);
  assert.equal(state.devices.length, clients.length + 1);
  assert.ok(state.devices.filter(device => device.device !== idle.device).every(device => device.recorded === timestamp + 2000 && device.contacted >= beforeContact));
  const nextState = await summary(newer);
  assert.deepEqual(nextState.rows.map(row => row.person), [newest.person]);
  assert.deepEqual(nextState.devices.map(device => device.device), [newest.device]);
  assert.equal(nextState.devices[0].recorded, timestamp);
  const [issued, boarded, arrived] = histories[0][0];
  const scope = `training=${older.id}&person=${issued.person}`;
  const history = () => get(`/api/history?${scope}`);
  assert.deepEqual((await history()).events.map(event => event.id), [arrived.id, boarded.id, issued.id]);
  const cancellation = {
    id: arrived.id,
    training: older.id,
    device: clients[0],
    reason: '模擬の誤読取'
  };
  await post('/api/passage-cancellations', hq, cancellation, 201);
  await post('/api/passage-cancellations', hq, cancellation);
  await send([arrived]);
  state = await summary(older);
  assert.equal(state.rows.find(row => row.person === issued.person).stage, 'boarding');
  assert.deepEqual(state.trips.map(({
    boarded,
    arrived,
    awaiting
  }) => [boarded, arrived, awaiting]), [[population, population - 1, 1]]);
  assert.equal((await history()).events[0].cancelledBy, 'hq');
  const csvResponse = await request(`/api/summary.csv?training=${older.id}`, {
    cookie: hq
  });
  const csv = (await csvResponse.text()).trim().split('\r\n');
  assert.equal(csv.length, population + 1);
  assert.ok(csv.find(line => line.includes(issued.person)).includes('"集合場所"'));
  assert.ok(csv.every(line => !line.includes(newest.person)));
  await t.test('CSV preserves Japanese defaults and localizes only system labels', async () => {
    const readCsv = async language => {
      const response = await request(`/api/summary.csv?training=${older.id}&lang=${language}`, { cookie: hq });
      assert.equal(response.status, 200);
      assert.match(response.headers.get('content-type'), /text\/csv/);
      return (await response.text()).trim().split('\r\n');
    };
    assert.deepEqual(await readCsv('ja'), csv);
    const english = await readCsv('en');
    assert.equal(english.length, csv.length);
    assert.equal(english[0], '"Event name","Tag ID","Last confirmed location","Device recorded time (JST)","Server received time (JST)","Reconciliation status","Shuttle trip","Confirmation type","Recording device"');
    const japaneseRow = csv.find(line => line.includes(issued.person));
    const englishRow = english.find(line => line.includes(issued.person));
    assert.equal(englishRow, japaneseRow.replace('"発行済み"', '"Issued"').replace('"乗車"', '"Boarding"'));
    assert.ok(englishRow.includes('"集合場所"'));
    assert.ok(english.some(line => line.includes('"Arrival"')));
    const invalid = await request(`/api/summary.csv?training=${older.id}&lang=fr`, { cookie: hq, status: 400 });
    assert.equal(invalid.status, 400);
  });
  await t.test('CSV timezone changes both timestamp columns without changing other data', async () => {
    const readZone = async (zone, language = 'ja') => {
      const response = await request(`/api/summary.csv?training=${older.id}&lang=${language}&timezone=${encodeURIComponent(zone)}`, { cookie: hq });
      return (await response.text()).trim().split('\r\n');
    };
    assert.deepEqual(await readZone('Asia/Tokyo'), csv);
    for (const language of ['ja', 'en']) {
      const utc = await readZone('UTC', language);
      assert.ok(utc[0].includes(language === 'ja' ? '端末記録時刻（UTC）' : 'Device recorded time (UTC)'));
      assert.ok(utc[0].includes(language === 'ja' ? '中央受信時刻（UTC）' : 'Server received time (UTC)'));
      assert.equal(utc.length, csv.length);
      // Fixtures have no embedded delimiters. Compare all non-time data in Japanese.
      if (language === 'ja') {
        for (let index = 1; index < csv.length; index++) {
          const original = csv[index].split(',');
          const converted = utc[index].split(',');
          for (const column of [0, 1, 2, 5, 6, 7, 8]) assert.equal(converted[column], original[column]);
          for (const column of [3, 4]) {
            const jst = Date.parse(original[column].slice(1, -1).replace(' ', 'T') + '+09:00');
            const utcValue = Date.parse(converted[column].slice(1, -1).replace(' UTC+00:00', 'Z').replace(' ', 'T'));
            assert.equal(utcValue, jst);
          }
        }
      }
    }
    for (const zone of ['', 'Not/AZone', '+09:00']) {
      await request(`/api/summary.csv?training=${older.id}&timezone=${encodeURIComponent(zone)}`, { cookie: hq, status: 400 });
    }
    // Re-exporting the default after other zones leaves the old output unchanged.
    const response = await request(`/api/summary.csv?training=${older.id}`, { cookie: hq });
    assert.deepEqual((await response.text()).trim().split('\r\n'), csv);
  });
  await t.test('reissue, merge, late upload and undo retain original tag IDs', async () => {
    const duplicate = histories[1][0][0].person;
    const change = (action, fields, status = 201) => post('/api/tags', hq, {
      training: older.id,
      action,
      reason: '模擬のタグ管理',
      ...fields
    }, status);
    const {
      person: replacement
    } = await change('reissue', {
      person: issued.person
    });
    assert.notEqual(replacement, issued.person);
    assert.equal((await history()).current, replacement);
    assert.equal((await change('reissue', {
      person: issued.person
    }, 409)).person, undefined);
    assert.equal((await change('merge', {
      person: replacement,
      other: duplicate
    })).person, replacement);
    await change('merge', {
      person: replacement,
      other: newest.person
    }, 404);
    const late = {
      ...boarded,
      id: randomUUID(),
      person: duplicate
    };
    const followup = {
      ...arrived,
      id: randomUUID(),
      person: replacement,
      recorded: timestamp + 3000
    };
    await send([followup, late]);
    await send([late, followup]);
    const merged = await summary(older);
    assert.equal(merged.rows.length, population - 1);
    assert.equal(merged.trips[0].boarded, population - 1);
    assert.equal(merged.trips[0].arrived, population - 1);
    const linked = await history();
    const merge = linked.links.find(link => link.kind === 'merge');
    assert.ok(linked.events.some(event => event.id === late.id && event.person === duplicate));
    assert.equal(linked.events[0].person, replacement);
    const mergedCsv = await (await request(`/api/summary.csv?training=${older.id}`, {
      cookie: hq
    })).text();
    assert.ok(mergedCsv.includes(replacement) && !mergedCsv.includes(duplicate));
    await change('undo', {
      link: merge.id
    }, 200);
    await change('undo', {
      link: merge.id
    }, 200);
    const split = await summary(older);
    assert.equal(split.rows.length, population);
    assert.equal(split.trips[0].boarded, population);
    assert.equal(split.trips[0].arrived, population);
    assert.ok(split.rows.some(row => row.person === replacement));
    assert.ok(split.rows.some(row => row.person === duplicate));
    assert.ok((await history()).links.find(link => link.id === merge.id).undone);
    assert.ok(!(await history()).events.some(event => event.id === late.id));
  });
  await t.test('trip changes preserve confirmations and wait for a real destination scan', async () => {
    await post('/api/trips', hq, {
      training: older.id,
      name: '2便',
      boarding: '乗継地点',
      destination: '別の到着先'
    }, 201);
    await post('/api/trips', hq, {
      training: newer.id,
      name: '別訓練便',
      boarding: '別会場',
      destination: '到着会場'
    }, 201);
    const [, target] = await get(`/api/trips?training=${older.id}`, field);
    const [unrelated] = await get(`/api/trips?training=${newer.id}`, field);
    const [issue, boarding] = histories[0][1];
    await post('/api/passage-cancellations', hq, {
      ...cancellation,
      id: histories[0][1][2].id
    }, 201);
    const transfer = {
      id: randomUUID(),
      training: older.id,
      person: issue.person,
      from: trip.id,
      to: target.id,
      reason: '模擬の到着先変更'
    };
    await post('/api/trip-transfers', field, transfer, 403);
    await post('/api/trip-transfers', hq, {
      ...transfer,
      to: unrelated.id
    }, 404);
    await post('/api/trip-transfers', hq, transfer, 201);
    await post('/api/trip-transfers', hq, transfer);
    await post('/api/trip-transfers', hq, {
      ...transfer,
      id: randomUUID()
    }, 409);
    await send([{
      ...boarding,
      id: randomUUID(),
      recorded: timestamp + 1100
    }]);
    const counts = async () => (await summary(older)).trips.map(({
      boarded,
      arrived,
      awaiting,
      diverted,
      incoming
    }) => [boarded, arrived, awaiting, diverted, incoming]);
    const destinations = async () => (await summary(older)).destinations;
    assert.deepEqual(await counts(), [[population, population - 1, 0, 1, 0], [0, 0, 0, 0, 1]]);
    assert.ok(!(await destinations()).some(row => row.name === '別の到着先'));
    const details = await get(`/api/history?training=${older.id}&person=${issue.person}`);
    assert.equal(details.transfers.length, 1);
    const [change] = details.transfers;
    assert.equal(change.toDestination, '別の到着先');
    assert.ok(details.events.some(event => event.id === boarding.id));
    const transferScan = {
      ...boarding,
      id: randomUUID(),
      trip: target.id,
      recorded: change.changed + 1
    };
    await send([transferScan]);
    assert.deepEqual(await counts(), [[population, population - 1, 0, 1, 0], [1, 0, 1, 0, 0]]);
    const arrival = {
      ...transferScan,
      id: randomUUID(),
      stage: 'arrival',
      recorded: change.changed + 2
    };
    await send([arrival]);
    assert.deepEqual(await counts(), [[population, population - 1, 0, 1, 0], [1, 1, 0, 0, 0]]);
    assert.deepEqual((await destinations()).find(row => row.name === '別の到着先'), {
      name: '別の到着先',
      arrived: 1
    });
    const onward = {
      ...boarding,
      id: randomUUID(),
      recorded: change.changed + 3
    };
    await send([onward]);
    assert.ok(!(await destinations()).some(row => row.name === '別の到着先'));
    await post('/api/passage-cancellations', hq, {
      ...cancellation,
      id: onward.id
    }, 201);
    assert.equal((await destinations()).find(row => row.name === '別の到着先').arrived, 1);
    await post('/api/passage-cancellations', hq, {
      ...cancellation,
      id: arrival.id
    }, 201);
    assert.deepEqual(await counts(), [[population, population - 1, 0, 1, 0], [1, 0, 1, 0, 0]]);
    assert.ok(!(await destinations()).some(row => row.name === '別の到着先'));
  });
  await t.test('event grants reject cross-event requests and mixed batches without partial writes', async () => {
    const fixture = new DatabaseSync(environment.TRANS_DB);
    const prior = fixture.prepare('SELECT payload FROM staff_accounts WHERE id=?').get('field').payload;
    try {
      fixture.prepare('UPDATE staff_accounts SET payload=? WHERE id=?').run(JSON.stringify({...JSON.parse(prior),trainings:[newer.id]}),'field');
      await request(`/api/checkpoints?training=${older.id}`,{cookie:field,status:403});
      const fresh={...newest,id:randomUUID(),person:randomUUID()};
      const blocked={...fresh,id:randomUUID(),training:older.id};
      await post('/api/events',field,[fresh,blocked],403);
      assert.ok(!(await summary(newer)).rows.some(row=>row.person===fresh.person));
      await send([fresh]);assert.ok((await summary(newer)).rows.some(row=>row.person===fresh.person));
    } finally {fixture.prepare('UPDATE staff_accounts SET payload=? WHERE id=?').run(prior,'field');fixture.close();}
  });

  await t.test('staff management creates scoped logins, rotates credentials and revokes existing sessions', async () => {
    const id = 'new-manager';
    const change = (action, fields, status = 200, cookie = hq) => post('/api/staff', cookie, {
      action,
      id,
      ...fields
    }, status);
    const login = async code => {
      const response = await request('/api/login', {
        body: {
          id,
          code
        }
      });
      return response.headers.get('set-cookie').split(';')[0];
    };
    await request('/api/staff', {
      cookie: field,
      status: 403
    });
    await change('create', {
      role: 'hq',
      trainings: [older.id]
    }, 403, field);
    await change('disable', {
      id: 'hq'
    }, 403);
    await change('create', {
      role: 'hq',
      trainings: [randomUUID()]
    }, 400);
    const createCommand = {
      action: 'create',
      id,
      role: 'hq',
      trainings: [older.id],
      expected: (await get('/api/staff')).revision,
      request: randomUUID()
    };
    const {
      code
    } = await post('/api/staff', hq, createCommand, 201);
    assert.deepEqual(await post('/api/staff', hq, createCommand, 201), {
      replayed: true
    });
    await post('/api/staff', hq, {
      ...createCommand,
      action: 'disable'
    }, 409);
    await post('/api/staff', hq, {
      action: 'scope',
      id,
      trainings: [],
      expected: createCommand.expected,
      request: randomUUID()
    }, 409);
    // Bootstrap JSON is no longer a live authorization source after migration.
    await writeFile(staffFile, 'invalid bootstrap file after migration');
    assert.ok((await get('/api/staff')).accounts.some(account => account.id === id));
    const setup = spawnSync(process.execPath, ['setup-staff.js'], {
      cwd,
      env: environment,
      encoding: 'utf8',
      timeout: 5000
    });
    assert.equal(setup.status, 1);
    assert.match(setup.stderr, /SQLite/);
    assert.equal(typeof code, 'string');
    const initialLogin = await login(code);
    await request('/api/staff', {
      cookie: initialLogin,
      status: 403
    });
    assert.deepEqual((await get('/api/trainings', initialLogin)).map(row => row.id), [older.id]);
    const accounts = (await get('/api/staff')).accounts;
    assert.ok(accounts.every(account => !Object.hasOwn(account, 'hash') && !Object.hasOwn(account, 'code')));
    await change('scope', {
      trainings: [newer.id]
    });
    assert.deepEqual((await get('/api/trainings', initialLogin)).map(row => row.id), [newer.id]);
    const rotated = await change('rotate', {});
    assert.notEqual(rotated.code, code);
    await request('/api/session', {
      cookie: initialLogin,
      status: 401
    });
    await request('/api/login', {
      body: {
        id,
        code
      },
      status: 401
    });
    const renewedLogin = await login(rotated.code);
    await change('disable', {});
    await change('disable', {});
    await request('/api/session', {
      cookie: renewedLogin,
      status: 401
    });
    await request('/api/login', {
      body: {
        id,
        code: rotated.code
      },
      status: 401
    });
    await change('create', {
      role: 'hq',
      trainings: null
    }, 409);
    const management = await get('/api/staff');
    assert.equal(management.accounts.find(account => account.id === id).disabled, true);
    assert.deepEqual(management.audit.map(entry => entry.action), ['disable', 'rotate', 'scope', 'create']);
    assert.ok(management.audit.every(entry => entry.actor === 'hq' && entry.target === id && entry.role === 'hq' && Number.isInteger(entry.at)));
    assert.deepEqual(management.audit.map(entry => entry.trainings), [null, null, [newer.id], [older.id]]);
    const auditJson = JSON.stringify(management.audit);
    assert.ok(!auditJson.includes(code) && !auditJson.includes(rotated.code));
    assert.ok(!auditJson.includes(digest(code)) && !auditJson.includes(digest(rotated.code)));
  });
  await t.test('attendance uses real uncancelled passage and keeps roster labels behind HQ access', async () => {
    const body = {
      training: newer.id,
      device: clients[0],
      labels: ['受講者A', '受講者B']
    };
    await post('/api/attendance', field, body, 403);
    await post('/api/attendance', hq, {
      ...body,
      labels: ['重複', '重複']
    }, 409);
    await post('/api/attendance', hq, body, 201);
    await post('/api/attendance', hq, body, 409);
    const path = `/api/attendance?training=${newer.id}`;
    await request(path, {
      cookie: field,
      status: 403
    });
    const roster = (await get(path)).rows;
    assert.equal(roster.length, 2);
    assert.ok(roster.every(row => row.checked === null));
    const event = {
      id: randomUUID(),
      training: newer.id,
      person: roster[0].person,
      device: clients[0],
      kind: 'passage',
      staff: 'field',
      recorded: Date.now()
    };
    await send([event]);
    await send([event]);
    assert.equal((await get(path)).rows[0].checked, event.recorded);
    await post('/api/passage-cancellations', hq, {
      id: event.id,
      training: newer.id,
      device: clients[0],
      reason: '出席読取の誤り'
    }, 201);
    assert.equal((await get(path)).rows[0].checked, null);
    assert.deepEqual((await get(`/api/attendance?training=${older.id}`)).rows, []);
    const anonymous = await request('/tag');
    const shell = await anonymous.text();
    assert.ok(!shell.includes(roster[0].person) && !shell.includes(roster[0].label));
  });
  await t.test('attendance checkpoint selection and roster edits handle cancellation and stale updates', async () => {
    const training = (await post('/api/trainings', hq, {
      name: '出席確認の模擬講習'
    }, 201)).id;
    for (const name of ['講習受付', '休憩所']) await post('/api/checkpoints', hq, {
      training,
      name
    }, 201);
    const checkpoints = await get(`/api/checkpoints?training=${training}`, field);
    const entrance = checkpoints.find(row => row.name === '講習受付').id;
    const rest = checkpoints.find(row => row.name === '休憩所').id;
    const path = `/api/attendance?training=${training}`;
    const current = () => get(path);
    const change = (action, fields, status = 200) => post('/api/attendance', hq, {
      training,
      action,
      ...fields
    }, status);
    await post('/api/attendance', hq, {
      training,
      device: clients[0],
      labels: ['参加者01', '参加者02']
    }, 201);
    const person = (await current()).rows[0].person;
    await change('checkpoint', {
      checkpoint: trip.id,
      expected: 0
    }, 400);
    await change('checkpoint', {
      checkpoint: entrance,
      expected: 0
    });
    await change('checkpoint', {
      checkpoint: rest,
      expected: 0
    }, 409);
    const event = {
      training,
      person,
      device: clients[0],
      staff: 'field',
      kind: 'passage',
      recorded: Date.now(),
      id: randomUUID(),
      checkpoint: rest
    };
    await send([event]);
    assert.equal((await current()).rows[0].checked, null);
    const arrived = {
      ...event,
      id: randomUUID(),
      checkpoint: entrance,
      recorded: event.recorded - 1
    };
    await send([arrived]);
    await send([arrived]);
    assert.equal((await current()).rows[0].checked, arrived.recorded);
    await change('rename', {
      person,
      label: '参加者02',
      expected: 0
    }, 409);
    await change('rename', {
      person,
      label: '参加者01訂正',
      expected: 0
    });
    await change('remove', {
      person,
      expected: 0
    }, 409);
    await change('remove', {
      person,
      expected: 1
    });
    let row = (await current()).rows.find(row => row.person === person);
    assert.ok(row.removed);
    assert.equal(row.label, '参加者01訂正');
    await change('restore', {
      person,
      expected: 2
    });
    row = (await current()).rows.find(row => row.person === person);
    assert.equal(row.removed, null);
    assert.equal(row.checked, arrived.recorded);
    await post('/api/passage-cancellations', hq, {
      id: arrived.id,
      training,
      device: clients[0],
      reason: '模擬の誤読取'
    }, 201);
    assert.equal((await current()).rows.find(row => row.person === person).checked, null);
    const result = await current();
    assert.deepEqual(result.history.map(entry => entry.action), ['restore', 'remove', 'rename', 'checkpoint']);
    assert.ok(result.history.every(entry => entry.staff === 'hq'));
    await post('/api/attendance', field, {
      training,
      action: 'remove',
      person,
      expected: 3
    }, 403);
  });
  await t.test('retention preview counts only the selected training without changing the database', async () => {
    const before = await summary(older);
    const preview = training => spawnSync(process.execPath, ['retention.js', 'preview', training], {
      cwd,
      env: environment,
      encoding: 'utf8',
      timeout: 5000
    });
    const result = preview(older.id);
    assert.equal(result.status, 0, result.stderr);
    const inventory = JSON.parse(result.stdout);
    assert.equal(inventory.training.id, older.id);
    assert.deepEqual(inventory.missing, []);
    const counts = Object.fromEntries(inventory.groups.flatMap(group => group.tables.map(({
      table,
      records
    }) => [table, records])));
    assert.ok(counts.events > population * 3);
    assert.ok(counts.passage_cancellations > 0);
    assert.ok(counts.tag_link_undos > 0);
    assert.ok(!Object.hasOwn(counts, 'staff_management_audit'));
    assert.equal(preview(randomUUID()).status, 1);
    const separate = JSON.parse(preview(newer.id).stdout);
    assert.deepEqual((await summary(older)).rows, before.rows);
  });
  await t.test('closing a training halts late writes and preserves its summary and CSV', async () => {
    const before = await summary(older);
    const close = {
      training: older.id
    };
    await post('/api/training-closure', field, close, 403);
    const closed = await post('/api/training-closure', hq, close);
    assert.ok(closed.closed > 0);
    assert.equal(closed.closedBy, 'hq');
    assert.deepEqual(await post('/api/training-closure', hq, close), closed);
    assert.equal((await get('/api/trainings', field)).find(row => row.id === older.id).closed, closed.closed);
    const late = {
      ...histories[0][3][0],
      id: randomUUID(),
      person: randomUUID()
    };
    const stillOpen = {
      ...late,
      id: randomUUID(),
      person: randomUUID(),
      training: newer.id
    };
    const denied = await post('/api/events', field, [late, stillOpen], 409);
    assert.deepEqual(denied, {
      error: 'training_closed',
      training: older.id
    });
    assert.ok(!(await summary(newer)).rows.some(row => row.person === stillOpen.person));
    assert.equal((await post('/api/passage-cancellations', hq, {
      ...cancellation,
      id: histories[0][3][2].id
    }, 409)).error, 'training_closed');
    await send([stillOpen]);
    assert.ok((await summary(newer)).rows.some(row => row.person === stillOpen.person));
    assert.deepEqual((await summary(older)).rows, before.rows);
    const csv = await (await request(`/api/summary.csv?training=${older.id}`, {
      cookie: hq
    })).text();
    assert.ok(csv.includes(histories[0][3][0].person) && !csv.includes(late.person));
    const reopen = {
      ...close,
      action: 'reopen'
    };
    await post('/api/training-closure', field, reopen, 403);
    const resumed = await post('/api/training-closure', hq, reopen);
    assert.equal(resumed.closed, null);
    assert.ok(resumed.reopened >= closed.closed);
    assert.deepEqual(await post('/api/training-closure', hq, reopen), resumed);
    await send([late]);
    await send([late]);
    assert.equal((await summary(older)).rows.filter(row => row.person === late.person).length, 1);
    const {
      entries
    } = await get(`/api/audit?training=${older.id}`);
    assert.deepEqual(entries.filter(entry => entry.action.startsWith('training-')).map(entry => [entry.action, entry.staff]), [['training-reopen', 'hq'], ['training-close', 'hq']]);
    await post('/api/training-closure', hq, close);
  });
  await t.test('a backup restores data and staff into a fresh server without old sessions', async () => {
    const before = await summary(older);
    const previousAudit = (await get('/api/staff')).audit;
    await stop();
    const backup = join(dir, 'backup');
    const restored = join(dir, 'restored');
    const corrupt = join(dir, 'corrupt-restore');
    const run = (...args) => spawnSync(process.execPath, ['backup.js', ...args], {
      cwd,
      env: environment,
      encoding: 'utf8',
      timeout: 5000
    });
    const created = run('backup', backup);
    assert.equal(created.status, 0, created.stderr);
    assert.deepEqual((await readdir(backup)).sort(), ['manifest.json', 'staff.json', 'training.sqlite']);
    assert.equal(run('backup', backup).status, 1);
    const copied = run('restore', backup, restored);
    assert.equal(copied.status, 0, copied.stderr);
    assert.equal(run('restore', backup, restored).status, 1);
    await appendFile(join(backup, 'staff.json'), ' ');
    assert.equal(run('restore', backup, corrupt).status, 1);
    assert.ok(!(await readdir(dir)).includes('corrupt-restore'));
    base = await start({
      ...environment,
      TRANS_DB: join(restored, 'training.sqlite'),
      TRANS_STAFF_FILE: join(restored, 'staff.json')
    });
    await request('/api/session', {
      cookie: hq,
      status: 401
    });
    const account = accounts.find(row => row.id === 'hq');
    const response = await request('/api/login', {
      body: {
        id: account.id,
        code: account.code
      }
    });
    const cookie = response.headers.get('set-cookie').split(';')[0];
    const after = await get(`/api/summary?training=${older.id}`, cookie);
    assert.deepEqual(after.rows, before.rows);
    assert.deepEqual(after.trips, before.trips);
    assert.deepEqual((await get('/api/staff', cookie)).audit, previousAudit);
  });
  await t.test('purge is closed-only, atomic, and blocks restore from before the purge', async () => {
    await stop();
    const run = (args, env = environment) => spawnSync(process.execPath, args, {
      cwd,
      env,
      encoding: 'utf8',
      timeout: 5000
    });
    const after = join(dir, 'after-purge');
    const old = join(dir, 'before-purge');
    assert.equal(run(['backup.js', 'backup', old]).status, 0);
    const purge = (id, confirmation = id) => run(['retention.js', 'purge', id, '--confirm', confirmation]);
    assert.equal(purge(older.id, newer.id).status, 1);
    assert.equal(purge(newer.id).status, 1);
    const db = new DatabaseSync(environment.TRANS_DB);
    const count = id => db.prepare('SELECT COUNT(*) AS total FROM events WHERE training = ?').get(id).total;
    const previous = count(older.id);
    const independent = count(newer.id);
    assert.ok(previous > 0 && independent > 0);
    db.exec(`CREATE TRIGGER test_purge_failure BEFORE DELETE ON audit_entries
      BEGIN SELECT RAISE(ABORT, 'simulated failure'); END`);
    assert.equal(purge(older.id).status, 1);
    assert.equal(count(older.id), previous);
    db.exec('DROP TRIGGER test_purge_failure');
    const removed = purge(older.id);
    assert.equal(removed.status, 0, removed.stderr);
    assert.equal(count(older.id), 0);
    assert.equal(count(newer.id), independent);
    assert.equal(db.prepare('SELECT COUNT(*) AS total FROM staff_management_audit').get().total, 4);
    assert.equal(db.prepare('PRAGMA foreign_key_check').all().length, 0);
    db.close();
    assert.equal(JSON.parse(purge(older.id).stdout).alreadyPurged, true);
    assert.equal(run(['backup.js', 'restore', old, join(dir, 'blocked')]).status, 1);
    const exported = run(['retention.js', 'receipts']);
    const receiptPath = join(dir, 'purge-receipts.json');
    await writeFile(receiptPath, exported.stdout);
    const lostDisk = {
      ...environment,
      TRANS_DB: join(dir, 'missing.sqlite'),
      TRANS_PURGE_RECEIPTS: receiptPath
    };
    assert.equal(run(['backup.js', 'restore', old, join(dir, 'also-blocked')], lostDisk).status, 1);
    assert.equal(run(['backup.js', 'backup', after]).status, 0);
    assert.equal(run(['backup.js', 'restore', after, join(dir, 'clean-restore')], lostDisk).status, 0);
    base = await start(environment);
    await request(`/api/summary?training=${older.id}`, {
      cookie: hq,
      status: 404
    });
    const late = {
      ...histories[0][0][0],
      id: randomUUID()
    };
    const rejected = await post('/api/events', field, [late], 409);
    assert.equal(rejected.error, 'training_closed');
    assert.ok((await summary(newer)).rows.length > 0);
  });
});
