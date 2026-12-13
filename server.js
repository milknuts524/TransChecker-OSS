import { createCsvTime } from './csv-time.js';
import { assertSupportedSchema } from './database-schema.js';
import { prepareStaffStore } from './staff-store.js';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { createSecureServer } from 'node:http2';
import { readFileSync, mkdirSync, chmodSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { managesStaff, prepareStaffManagement } from './staff-management.js';
import { prepareAttendance } from './attendance.js';
import { prepareAudit } from './audit.js';
import { protectClosedTrainings } from './training-closure.js';
import { prepareTransfers } from './transfers.js';
import { prepareTags } from './tags.js';
import { canAccessTraining, checkSecret, digest, secret, sessionSeconds, offlineRecordingSeconds, staffId } from './staff.js';
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const locationsByKind = {
  issue: '受付',
  passage: '通過地点'
};
const assets = new Map([['/demo', ['public/demo.html', 'text/html; charset=utf-8']], ['/demo.js', ['public/demo.js', 'text/javascript']], ['/demo.css', ['public/demo.css', 'text/css']], ['/tag', ['public/tag.html', 'text/html; charset=utf-8']], ['/tag.js', ['public/tag.js', 'text/javascript']], ['/tag.css', ['public/tag.css', 'text/css']], ['/', ['public/index.html', 'text/html; charset=utf-8']], ['/i18n.js', ['public/i18n.js', 'text/javascript']], ['/i18n-core.js', ['public/i18n-core.js', 'text/javascript']], ['/locales/en.js', ['public/locales/en.js', 'text/javascript']], ['/session-policy.js', ['public/session-policy.js', 'text/javascript']], ['/app.js', ['public/app.js', 'text/javascript']], ['/style.css', ['public/style.css', 'text/css']], ['/sw.js', ['public/sw.js', 'text/javascript']], ['/qr.js', ['node_modules/qrcode-generator/qrcode.js', 'text/javascript']], ['/scan.js', ['node_modules/jsqr/dist/jsQR.js', 'text/javascript']]].map(([url, [path, type]]) => [url, [readFileSync(new URL(path, import.meta.url)), type]]));
mkdirSync(new URL('data/', import.meta.url), {
  recursive: true
});
const databasePath = process.env.TRANS_DB ?? fileURLToPath(new URL('data/training.sqlite', import.meta.url));
const db = new DatabaseSync(databasePath);
assertSupportedSchema(db);
if (databasePath !== ':memory:') chmodSync(databasePath, 0o600);
const originalTraining = '00000000-0000-4000-8000-000000000000';
db.exec('PRAGMA busy_timeout = 5000; BEGIN IMMEDIATE');
db.exec(`
  CREATE TABLE IF NOT EXISTS trainings (id TEXT PRIMARY KEY, name TEXT NOT NULL, created INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS training_purges (training TEXT PRIMARY KEY, purged INTEGER NOT NULL);
  INSERT OR IGNORE INTO trainings (id, name, created)
  SELECT '${originalTraining}', '初回イベント', 0
  WHERE NOT EXISTS (SELECT 1 FROM training_purges WHERE training = '${originalTraining}');
  CREATE TABLE IF NOT EXISTS events (
    id TEXT PRIMARY KEY, person TEXT NOT NULL, kind TEXT NOT NULL,
    device TEXT NOT NULL, recorded INTEGER NOT NULL, received INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS events_person ON events(person, recorded);
  CREATE TABLE IF NOT EXISTS staff_sessions (
    token TEXT PRIMARY KEY, staff TEXT NOT NULL, role TEXT NOT NULL,
    credential TEXT NOT NULL, expires INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS checkpoints (
    id TEXT PRIMARY KEY, training TEXT NOT NULL REFERENCES trainings(id),
    name TEXT NOT NULL, UNIQUE(training, name)
  );
  CREATE TABLE IF NOT EXISTS device_contacts (
    training TEXT NOT NULL REFERENCES trainings(id), device TEXT NOT NULL,
    name TEXT, contacted INTEGER NOT NULL, PRIMARY KEY(training, device)
  );
  CREATE TABLE IF NOT EXISTS transport_trips (
    id TEXT PRIMARY KEY, training TEXT NOT NULL REFERENCES trainings(id),
    name TEXT NOT NULL, boarding TEXT NOT NULL, destination TEXT NOT NULL,
    UNIQUE(training, name)
  );
  CREATE TABLE IF NOT EXISTS passage_cancellations (
    event_id TEXT PRIMARY KEY REFERENCES events(id),
    reason TEXT NOT NULL, device TEXT NOT NULL, cancelled INTEGER NOT NULL
  );
`);
if (!db.prepare('PRAGMA table_info(events)').all().some(column => column.name === 'training')) {
  db.exec(`ALTER TABLE events ADD COLUMN training TEXT NOT NULL DEFAULT '${originalTraining}'`);
}
for (const [table, column] of [['events', 'staff'], ['events', 'trip'], ['events', 'stage'], ['events', 'checkpoint'], ['events', 'device_name'], ['passage_cancellations', 'staff']]) {
  if (!db.prepare(`PRAGMA table_info(${table})`).all().some(entry => entry.name === column)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} TEXT`);
  }
}
const trainingColumns = db.prepare('PRAGMA table_info(trainings)').all();
if (!trainingColumns.some(column => column.name === 'closed')) db.exec('ALTER TABLE trainings ADD COLUMN closed INTEGER');
if (!trainingColumns.some(column => column.name === 'closed_by')) db.exec('ALTER TABLE trainings ADD COLUMN closed_by TEXT');
if (!trainingColumns.some(column => column.name === 'reopened')) db.exec('ALTER TABLE trainings ADD COLUMN reopened INTEGER');
db.exec('CREATE INDEX IF NOT EXISTS events_training ON events(training, person, recorded); COMMIT');
const createSession = db.prepare('INSERT INTO staff_sessions VALUES (?, ?, ?, ?, ?)');
const findSession = db.prepare('SELECT * FROM staff_sessions WHERE token = ? AND expires > ?');
const deleteSession = db.prepare('DELETE FROM staff_sessions WHERE token = ?');
const purgeExpired = db.prepare('DELETE FROM staff_sessions WHERE expires <= ?');
const findPurged = db.prepare('SELECT 1 FROM training_purges WHERE training = ?');
const findTraining = db.prepare('SELECT id, name, closed, closed_by AS closedBy, reopened FROM trainings WHERE id = ?');
const staffStore = prepareStaffStore(db);
const readStaff = staffStore.read;
const staffManagement = prepareStaffManagement(db, findTraining, staffStore);
const tags = prepareTags(db);
const audit = prepareAudit(db);
const transfers = prepareTransfers(db, tags.resolve);
const attendance = prepareAttendance(db);
const arrivalDestinations = db.prepare(`
    WITH movements AS (
      SELECT events.trip, events.stage,
        ROW_NUMBER() OVER(
          PARTITION BY COALESCE(tag_roots.root, events.person)
          ORDER BY events.recorded DESC, (events.stage = 'arrival') DESC, events.id
        ) AS position
      FROM events LEFT JOIN tag_roots
        ON tag_roots.training = events.training AND tag_roots.tag = events.person
      WHERE events.training = ? AND events.trip IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM passage_cancellations WHERE event_id = events.id
      )
    )
    SELECT transport_trips.destination AS name, COUNT(*) AS arrived FROM movements
      JOIN transport_trips ON transport_trips.id = movements.trip
    WHERE movements.position = 1 AND movements.stage = 'arrival'
    GROUP BY transport_trips.destination ORDER BY arrived DESC, name
  `);
protectClosedTrainings(db);
const listTrainings = db.prepare('SELECT id, name, closed, closed_by AS closedBy, reopened FROM trainings ORDER BY created DESC, id');
const addTraining = db.prepare('INSERT INTO trainings (id, name, created) VALUES (?, ?, ?)');
const closeTraining = db.prepare('UPDATE trainings SET closed = ?, closed_by = ? WHERE id = ? AND closed IS NULL');
const reopenTraining = db.prepare('UPDATE trainings SET closed = NULL, closed_by = NULL, reopened = ? WHERE id = ? AND closed IS NOT NULL');
const existing = db.prepare('SELECT * FROM events WHERE id = ?');
const insert = db.prepare('INSERT INTO events (id, person, kind, device, recorded, received, training, staff, trip, stage, checkpoint, device_name) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
const listCheckpoints = db.prepare('SELECT id, name FROM checkpoints WHERE training = ? ORDER BY name, id');
const contact = db.prepare(`
  INSERT INTO device_contacts VALUES (?, ?, ?, ?)
  ON CONFLICT(training, device) DO UPDATE SET name = excluded.name, contacted = excluded.contacted
  WHERE excluded.contacted >= device_contacts.contacted
`);
const registerUploadContact = db.prepare(`
  INSERT INTO device_contacts VALUES (?, ?, ?, ?)
  ON CONFLICT(training, device) DO UPDATE SET contacted = MAX(device_contacts.contacted, excluded.contacted)
`);
const deviceStatus = db.prepare(`
  WITH recorded AS (
    SELECT device, MAX(recorded) AS recorded, MAX(received) AS received
    FROM events WHERE training = :training
    GROUP BY device
  ), known AS (
    SELECT device FROM recorded UNION SELECT device FROM device_contacts WHERE training = :training
  )
  SELECT known.device, name, COALESCE(contacted, received) AS contacted, recorded
  FROM known LEFT JOIN recorded ON recorded.device = known.device
  LEFT JOIN device_contacts ON device_contacts.device = known.device AND device_contacts.training = :training
  ORDER BY contacted DESC, known.device
`);
const findCheckpoint = db.prepare('SELECT id FROM checkpoints WHERE id = ? AND training = ?');
const addCheckpoint = db.prepare('INSERT INTO checkpoints VALUES (?, ?, ?) ON CONFLICT(training, name) DO NOTHING RETURNING id');
const listTrips = db.prepare('SELECT id, name, boarding, destination FROM transport_trips WHERE training = ? ORDER BY name, id');
const findTrip = db.prepare('SELECT id FROM transport_trips WHERE id = ? AND training = ?');
const addTrip = db.prepare('INSERT INTO transport_trips VALUES (?, ?, ?, ?, ?) ON CONFLICT(training, name) DO NOTHING RETURNING id');
const tripCounts = db.prepare(`
  WITH confirmations AS (
    SELECT trip, COALESCE(tag_roots.root, events.person) AS identity,
      MAX(CASE WHEN stage = 'boarding' THEN recorded END) AS boarded,
      MAX(CASE WHEN stage = 'arrival' THEN recorded END) AS arrived
    FROM events LEFT JOIN tag_roots ON tag_roots.training = events.training AND tag_roots.tag = events.person
    WHERE events.training = :training AND trip IS NOT NULL AND NOT EXISTS (
      SELECT 1 FROM passage_cancellations WHERE event_id = events.id
    )
    GROUP BY trip, identity
  ), changes AS (
    SELECT *, ROW_NUMBER() OVER (PARTITION BY identity ORDER BY changed DESC, rowid DESC) AS priority
    FROM (SELECT resolved_transfers.*, trip_transfers.rowid FROM resolved_transfers
      JOIN trip_transfers USING (id) WHERE resolved_transfers.training = :training)
  ), transfer_counts AS (
    SELECT to_trip, COUNT(*) AS incoming FROM changes
    WHERE priority = 1 AND NOT EXISTS (
      SELECT 1 FROM confirmations c WHERE c.trip = changes.to_trip AND c.identity = changes.identity
        AND (c.boarded >= changes.changed OR c.arrived >= changes.changed)
    ) GROUP BY to_trip
  ), statuses AS (
    SELECT trip, boarded IS NOT NULL AS boarded, arrived IS NOT NULL AS arrived,
      boarded IS NOT NULL AND (arrived IS NULL OR arrived < boarded) AS pending,
      EXISTS (SELECT 1 FROM changes WHERE changes.from_trip = c.trip AND changes.identity = c.identity
        AND changes.changed >= c.boarded) AS transferred
    FROM confirmations c
  ), totals AS (
    SELECT trip, SUM(boarded) AS boarded, SUM(arrived) AS arrived,
      SUM(pending AND NOT transferred) AS awaiting,
      SUM(pending AND transferred) AS diverted
    FROM statuses GROUP BY trip
  )
  SELECT t.id AS trip, COALESCE(boarded, 0) AS boarded, COALESCE(arrived, 0) AS arrived,
    COALESCE(awaiting, 0) AS awaiting, COALESCE(diverted, 0) AS diverted, COALESCE(incoming, 0) AS incoming
  FROM transport_trips t LEFT JOIN totals ON totals.trip = t.id
  LEFT JOIN transfer_counts ON transfer_counts.to_trip = t.id WHERE t.training = :training
`);
const eventLocation = `COALESCE(checkpoints.name, CASE events.stage WHEN 'boarding' THEN transport_trips.boarding
  WHEN 'arrival' THEN transport_trips.destination END)`;
const history = db.prepare(`
  SELECT events.id, events.person, kind, recorded, received, cancelled, reason, events.staff AS staff,
    passage_cancellations.staff AS cancelledBy, stage, ${eventLocation} AS location,
    transport_trips.name AS tripName, device_name AS deviceName
  FROM events LEFT JOIN passage_cancellations ON event_id = events.id
  LEFT JOIN transport_trips ON transport_trips.id = events.trip
  LEFT JOIN checkpoints ON checkpoints.id = events.checkpoint
  LEFT JOIN tag_roots ON tag_roots.training = events.training AND tag_roots.tag = events.person
  WHERE events.training = ? AND COALESCE(tag_roots.root, events.person) = ? ORDER BY recorded DESC, kind DESC, events.id
`);
const cancelPassage = db.prepare(`
  INSERT INTO passage_cancellations (event_id, reason, device, cancelled, staff)
  SELECT id, ?, ?, ?, ? FROM events WHERE id = ? AND training = ? AND kind = 'passage'
  ON CONFLICT(event_id) DO NOTHING
  RETURNING event_id
`);
const findCancellation = db.prepare('SELECT reason, device, staff FROM passage_cancellations WHERE event_id = ?');
const summary = db.prepare(`
  WITH scoped AS (
    SELECT events.*, COALESCE(tag_roots.root, events.person) AS identity
    FROM events LEFT JOIN tag_roots ON tag_roots.training = events.training AND tag_roots.tag = events.person
    WHERE events.training = ? AND NOT EXISTS (
      SELECT 1 FROM passage_cancellations WHERE event_id = events.id
    )
  ), ranked AS (
    SELECT *, MAX(kind = 'issue') OVER (PARTITION BY identity) AS issued,
      ROW_NUMBER() OVER (PARTITION BY identity ORDER BY recorded DESC, kind DESC, id) AS position,
      MIN(CASE WHEN kind = 'passage' THEN recorded END) OVER (PARTITION BY identity) AS first_passage,
      MIN(CASE WHEN kind = 'issue' THEN recorded END) OVER (PARTITION BY identity) AS first_issue
    FROM scoped
  )
  SELECT COALESCE(current_tags.tag, events.identity) AS person, kind, recorded, received, issued, stage, ${eventLocation} AS location,
    transport_trips.name AS tripName, device_name AS deviceName,
    COALESCE(first_passage < first_issue, 0) AS clockConflict
  FROM ranked AS events LEFT JOIN transport_trips ON transport_trips.id = events.trip
  LEFT JOIN checkpoints ON checkpoints.id = events.checkpoint
  LEFT JOIN current_tags ON current_tags.training = events.training AND current_tags.root = events.identity
  WHERE events.position = 1 ORDER BY recorded DESC, person
`);
function valid(event) {
  return event && ['id', 'person', 'device'].every(key => typeof event[key] === 'string' && uuid.test(event[key])) && typeof event.kind === 'string' && Object.hasOwn(locationsByKind, event.kind) && Number.isSafeInteger(event.recorded) && event.recorded > 0 && event.recorded <= 8_640_000_000_000_000;
}
function validDeviceName(name) {
  return name === null || typeof name === 'string' && name.trim() && name.length <= 80;
}
function csvCell(value) {
  const content = String(value);
  const safe = /^[\t\r\n]|^\s*[=+\-@＝＋－＠]/u.test(content) ? "'" + content : content;
  return '"' + safe.replaceAll('"', '""') + '"';
}
const csvLabels = {
  ja: {
    headers: ['イベント名', 'タグID', '最終確認地点', '端末記録時刻（JST）', '中央受信時刻（JST）', '照合状況', '輸送便', '確認区分', '記録端末'],
    review: '要確認', clock: '端末時刻の前後関係を確認', issued: '発行済み', pending: '発行記録待ち',
    issue: '受付', passage: '通過地点', boarding: '乗車', arrival: '到着'
  },
  en: {
    headers: ['Event name', 'Tag ID', 'Last confirmed location', 'Device recorded time (JST)', 'Server received time (JST)', 'Reconciliation status', 'Shuttle trip', 'Confirmation type', 'Recording device'],
    review: 'Needs review', clock: 'Check device timestamp order', issued: 'Issued', pending: 'Awaiting issuance record',
    issue: 'Check-in', passage: 'Checkpoint', boarding: 'Boarding', arrival: 'Arrival'
  }
};
function exportSummary(res, training, staff, language, csvTime) {
  const labels = csvLabels[language];
  const rows = [labels.headers.map((header, index) => [3, 4].includes(index) ? header.replace('JST', csvTime.label) : header)];
  for (const row of summary.iterate(training.id)) {
    rows.push([training.name, row.person, row.clockConflict ? labels.review : row.location ?? labels[row.kind], csvTime.format(row.recorded), csvTime.format(row.received), row.clockConflict ? labels.clock : row.issued ? labels.issued : labels.pending, row.tripName ?? '', row.stage === 'boarding' ? labels.boarding : row.stage === 'arrival' ? labels.arrival : '', row.deviceName ?? '']);
  }
  const contents = '\uFEFF' + rows.map(row => row.map(csvCell).join(',')).join('\r\n') + '\r\n';
  audit.record(training.id, 'csv-export', staff);
  res.writeHead(200, {
    'Content-Type': 'text/csv; charset=utf-8',
    'Content-Disposition': `attachment; filename="transchecker-${training.id}.csv"`,
    'Cache-Control': 'no-store'
  });
  res.end(contents);
}
async function readJson(req) {
  if (req.headers['content-type'] !== 'application/json') throw Object.assign(new Error(), {
    status: 415
  });
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 65536) throw Object.assign(new Error(), {
      status: 413
    });
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw Object.assign(new Error(), {
      status: 400
    });
  }
}
async function handle(req, res) {
  const json = (status, value) => {
    res.writeHead(status, {
      'Content-Type': 'application/json',
      'Cache-Control': 'no-store'
    });
    res.end(JSON.stringify(value));
  };
  try {
    const url = new URL(req.url, 'http://localhost');
    if (['/demo', '/demo.js', '/demo.css', '/api/demo'].includes(url.pathname) && process.env.TRANS_DEMO !== '1') return json(404, {});
    if (url.pathname === '/api/demo') {
      if (req.method !== 'GET') return json(405, {});
      if (!process.env.TRANS_DEMO_STATE) return json(503, {});
      const state = JSON.parse(readFileSync(process.env.TRANS_DEMO_STATE, 'utf8'));
      if (state.demo !== true || state.version !== 1) return json(503, {});
      return json(200, state);
    }
    if (req.method === 'GET' && assets.has(url.pathname)) {
      const [content, type] = assets.get(url.pathname);
      res.writeHead(200, {
        'Content-Type': type,
        'Cache-Control': 'no-cache'
      });
      return res.end(content);
    }
    const cookie = req.headers.cookie?.match(/(?:^|;\s*)trans_session=([\w-]{43})(?:;|$)/)?.[1];
    const sessionToken = cookie ? digest(cookie) : '';
    const setSessionCookie = (token, age) => {
      const secure = req.socket.encrypted ? '; Secure' : '';
      res.setHeader('Set-Cookie', `trans_session=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${age}${secure}`);
    };
    if (req.method === 'POST' && url.pathname === '/api/login') {
      const body = await readJson(req);
      const accounts = readStaff();
      if (!accounts.size) return json(503, {});
      const account = typeof body?.id === 'string' && staffId.test(body.id) ? accounts.get(body.id) : undefined;
      if (!checkSecret(body?.code, account?.hash) || !account || account.disabled) return json(401, {});
      const token = secret();
      const expires = Date.now() + sessionSeconds * 1000;
      if (sessionToken) deleteSession.run(sessionToken);
      purgeExpired.run(Date.now());
      createSession.run(digest(token), account.id, account.role, account.hash, expires);
      setSessionCookie(token, sessionSeconds);
      return json(200, {
        id: account.id,
        role: account.role,
        expires,
        offlineExpires: expires + (offlineRecordingSeconds - sessionSeconds) * 1000,
        trainings: account.trainings ?? null
      });
    }
    if (req.method === 'POST' && url.pathname === '/api/logout') {
      if (req.headers['content-type'] !== 'application/json') return json(415, {});
      if (sessionToken) deleteSession.run(sessionToken);
      setSessionCookie('', 0);
      return json(200, {});
    }
    if (!url.pathname.startsWith('/api/')) return json(404, {});
    const session = findSession.get(sessionToken, Date.now());
    let account = session ? readStaff().get(session.staff) : undefined;
    if (!account || account.disabled || account.hash !== session.credential || account.role !== session.role) {
      if (session) deleteSession.run(sessionToken);
      return json(401, {});
    }
    if (req.method === 'GET' && url.pathname === '/api/session') {
      return json(200, {
        id: account.id,
        role: account.role,
        expires: session.expires,
        offlineExpires: session.expires + (offlineRecordingSeconds - sessionSeconds) * 1000,
        trainings: account.trainings ?? null
      });
    }
    if (url.pathname === '/api/staff') {
      if (!managesStaff(account)) return json(403, {});
      if (req.method === 'GET') return json(200, staffManagement.snapshot());
      if (req.method === 'POST') {
        const {
          status,
          code,
          replayed
        } = staffManagement.change(await readAuthenticatedJson(), account);
        return json(status, {
          code,
          ...(replayed ? {
            replayed
          } : {})
        });
      }
      return json(405, {});
    }
    const trainingInQuery = url.searchParams.get('training') ?? (['/api/summary', '/api/summary.csv'].includes(url.pathname) ? originalTraining : null);
    if (req.method === 'GET' && trainingInQuery && !canAccessTraining(account, trainingInQuery)) {
      return json(403, {});
    }
    async function readAuthenticatedJson() {
      const body = await readJson(req);
      // Receiving a body yields to other requests, including account changes/logout.
      // Revalidate the original session after the entire body arrives, before any writes.
      const currentSession = findSession.get(sessionToken, Date.now());
      const currentAccount = currentSession ? readStaff().get(currentSession.staff) : undefined;
      if (!currentAccount || currentAccount.disabled || currentAccount.hash !== currentSession.credential || currentAccount.role !== currentSession.role) {
        throw Object.assign(new Error('Session revoked while receiving request'), { status: 401 });
      }
      account = currentAccount;
      return body;
    }
    async function readScopedJson() {
      const body = await readAuthenticatedJson();
      const records = Array.isArray(body) ? body : [body];
      for (const record of records) {
        const training = record?.training ?? (url.pathname === '/api/events' && record?.training === undefined ? originalTraining : null);
        if (typeof training !== 'string') continue;
        if (!canAccessTraining(account, training)) {
          throw Object.assign(new Error('Training access revoked'), {
            status: 403
          });
        }
        if (url.pathname !== '/api/training-closure' && (findTraining.get(training)?.closed || findPurged.get(training))) {
          throw Object.assign(new Error('training_closed'), {
            training
          });
        }
      }
      return body;
    }
    if (req.method === 'GET' && url.pathname === '/api/audit') {
      if (!['hq'].includes(account.role)) return json(403, {});
      const training = url.searchParams.get('training');
      if (!training || !findTraining.get(training)) return json(404, {});
      return json(200, {
        entries: audit.list(training, account.role)
      });
    }
    const list = req.method === 'GET' && ['/api/trainings', '/api/trips', '/api/checkpoints'].includes(url.pathname);
    if (list && url.pathname === '/api/trips' && !['field', 'hq'].includes(account.role)) return json(403, {});
    if (list && url.pathname === '/api/checkpoints' && !['field', 'hq'].includes(account.role)) return json(403, {});
    if (!list) {
      const roles = req.method === 'POST' && ['/api/events', '/api/device-contact'].includes(url.pathname) ? ['field'] : ['hq'];
      if (!roles.includes(account.role)) return json(403, {});
    }
    if (req.method === 'POST' && url.pathname === '/api/device-contact') {
      const body = await readScopedJson();
      if (typeof body?.training !== 'string' || !findTraining.get(body.training) || typeof body.device !== 'string' || !uuid.test(body.device) || !validDeviceName(body.name)) return json(400, {});
      contact.run(body.training, body.device, body.name, Date.now());
      return json(200, {});
    }
    if (req.method === 'GET' && url.pathname === '/api/checkpoints') {
      const training = url.searchParams.get('training');
      if (!training || !findTraining.get(training)) return json(404, {});
      return json(200, listCheckpoints.all(training));
    }
    if (req.method === 'POST' && url.pathname === '/api/checkpoints') {
      const body = await readScopedJson();
      if (typeof body?.training !== 'string' || !findTraining.get(body.training)) return json(404, {});
      const name = typeof body.name === 'string' ? body.name.trim() : '';
      if (!name || name.length > 80) return json(400, {});
      const checkpoint = addCheckpoint.get(randomUUID(), body.training, name);
      return json(checkpoint ? 201 : 409, {});
    }
    if (req.method === 'GET' && url.pathname === '/api/trainings') {
      return json(200, listTrainings.all().filter(training => canAccessTraining(account, training.id)));
    }
    if (req.method === 'GET' && url.pathname === '/api/trips') {
      const training = url.searchParams.get('training');
      if (!training || !findTraining.get(training)) return json(404, {});
      return json(200, listTrips.all(training));
    }
    if (req.method === 'POST' && url.pathname === '/api/trips') {
      const body = await readScopedJson();
      if (typeof body?.training !== 'string' || !findTraining.get(body.training)) return json(404, {});
      const fields = ['name', 'boarding', 'destination'].map(key => typeof body[key] === 'string' ? body[key].trim() : '');
      if (fields.some(value => !value || value.length > 80)) return json(400, {});
      const saved = addTrip.get(randomUUID(), body.training, ...fields);
      return json(saved ? 201 : 409, {});
    }
    if (url.pathname === '/api/attendance') {
      if (req.method === 'GET') {
        const training = url.searchParams.get('training');
        if (!training || !findTraining.get(training)) return json(404, {});
        audit.record(training, 'attendance-view', account.id);
        return json(200, {
          rows: attendance.list(training),
          settings: attendance.settings(training),
          checkpoints: listCheckpoints.all(training),
          history: attendance.history(training)
        });
      }
      if (req.method === 'POST') {
        const body = await readScopedJson();
        if (typeof body?.training !== 'string' || !findTraining.get(body.training)) return json(404, {});
        if (body.action) return json(attendance.change(body.training, body, account.id), {});
        if (typeof body.device !== 'string' || !uuid.test(body.device)) return json(400, {});
        return json(attendance.add(body.training, body.labels, body.device, account.id), {});
      }
      return json(405, {});
    }
    if (req.method === 'POST' && url.pathname === '/api/training-closure') {
      const body = await readScopedJson();
      if (typeof body?.training !== 'string' || !findTraining.get(body.training)) return json(404, {});
      const action = body.action ?? 'close';
      if (!['close', 'reopen'].includes(action)) return json(400, {});
      db.exec('BEGIN IMMEDIATE');
      try {
        const changed = action === 'close' ? closeTraining.run(Date.now(), account.id, body.training) : reopenTraining.run(Date.now(), body.training);
        if (changed.changes) audit.record(body.training, action === 'close' ? 'training-close' : 'training-reopen', account.id);
        db.exec('COMMIT');
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
      return json(200, findTraining.get(body.training));
    }
    if (req.method === 'POST' && url.pathname === '/api/trainings') {
      if (account.trainings !== undefined) return json(403, {});
      const body = await readScopedJson();
      const name = typeof body?.name === 'string' ? body.name.trim() : '';
      if (!name || name.length > 60) return json(400, {});
      const id = randomUUID();
      addTraining.run(id, name, Date.now());
      return json(201, {
        id,
        name
      });
    }
    if (req.method === 'GET' && ['/api/summary', '/api/summary.csv'].includes(url.pathname)) {
      const training = findTraining.get(url.searchParams.get('training') ?? originalTraining);
      if (!training) return json(404, {});
      if (url.pathname.endsWith('.csv')) {
        const language = url.searchParams.get('lang') ?? 'ja';
        if (!Object.hasOwn(csvLabels, language)) return json(400, { error: 'Unsupported CSV language' });
        let csvTime;
        try {
          csvTime = createCsvTime(url.searchParams.get('timezone') ?? 'Asia/Tokyo');
        } catch (error) {
          if (!(error instanceof RangeError)) throw error;
          return json(400, { error: 'Unsupported CSV timezone' });
        }
        return exportSummary(res, training, account.id, language, csvTime);
      }
      const counts = new Map(tripCounts.all({
        training: training.id
      }).map(row => [row.trip, row]));
      const trips = listTrips.all(training.id).map(trip => ({
        ...trip,
        ...counts.get(trip.id)
      }));
      return json(200, {
        asOf: Date.now(),
        rows: summary.all(training.id),
        trips,
        checkpoints: listCheckpoints.all(training.id),
        destinations: arrivalDestinations.all(training.id),
        devices: deviceStatus.all({
          training: training.id
        })
      });
    }
    if (req.method === 'GET' && url.pathname === '/api/history') {
      const training = url.searchParams.get('training');
      const person = url.searchParams.get('person');
      if (!uuid.test(person ?? '') || !findTraining.get(training)) return json(404, {});
      const root = tags.resolve(training, person);
      return json(200, {
        events: history.all(training, root),
        links: tags.list(training, root),
        current: tags.current(training, root),
        transfers: transfers.list(training, root),
        transferSources: transfers.eligible(training, root),
        trips: listTrips.all(training)
      });
    }
    if (req.method === 'POST' && url.pathname === '/api/trip-transfers') {
      const body = await readScopedJson();
      if (!body || !['id', 'training', 'person', 'from', 'to'].every(key => typeof body[key] === 'string' && uuid.test(body[key])) || body.from === body.to) return json(400, {});
      const reason = typeof body.reason === 'string' ? body.reason.trim() : '';
      if (!reason || reason.length > 200) return json(400, {});
      if (!findTrip.get(body.from, body.training) || !findTrip.get(body.to, body.training)) return json(404, {});
      return json(transfers.save({
        ...body,
        reason
      }, account.id), {});
    }
    if (req.method === 'POST' && url.pathname === '/api/tags') {
      const body = await readScopedJson();
      if (typeof body?.training !== 'string' || !findTraining.get(body.training)) return json(404, {});
      const isId = value => typeof value === 'string' && uuid.test(value);
      const reason = typeof body.reason === 'string' ? body.reason.trim() : '';
      if (!reason || reason.length > 200 || !['reissue', 'merge', 'undo'].includes(body.action) || (body.action === 'undo' ? !isId(body.link) : !isId(body.person)) || body.action === 'merge' && !isId(body.other)) return json(400, {});
      const {
        status,
        person
      } = tags.change(body.training, {
        ...body,
        reason
      }, account.id);
      return json(status, {
        person
      });
    }
    if (req.method === 'POST' && url.pathname === '/api/passage-cancellations') {
      const body = await readScopedJson();
      const reason = typeof body?.reason === 'string' ? body.reason.trim() : '';
      if (!reason || reason.length > 200 || !['id', 'training', 'device'].every(key => typeof body[key] === 'string' && uuid.test(body[key]))) return json(400, {});
      const event = existing.get(body.id);
      if (!event || event.training !== body.training || event.kind !== 'passage') return json(404, {});
      const saved = cancelPassage.get(reason, body.device, Date.now(), account.id, body.id, body.training);
      if (saved) return json(201, {});
      const prior = findCancellation.get(body.id);
      return json(prior?.staff === account.id && prior.device === body.device && prior.reason === reason ? 200 : 409, {});
    }
    if (req.method === 'POST' && url.pathname === '/api/events') {
      const events = await readScopedJson();
      if (!Array.isArray(events) || events.length < 1 || events.length > 100 || !events.every(valid)) {
        return json(400, {});
      }
      for (const event of events) {
        if (event.staff !== undefined && event.staff !== account.id) return json(403, {});
        event.training = event.training === undefined ? originalTraining : event.training;
        if (typeof event.training !== 'string' || !findTraining.get(event.training)) return json(400, {});
        event.trip ??= null;
        event.stage ??= null;
        event.checkpoint ??= null;
        event.device_name ??= null;
        if (!validDeviceName(event.device_name)) return json(400, {});
        if (event.checkpoint !== null && (event.kind !== 'passage' || event.trip !== null || event.stage !== null || typeof event.checkpoint !== 'string' || !findCheckpoint.get(event.checkpoint, event.training))) return json(400, {});
        if (account.role !== 'field' && (event.kind !== 'passage' || !event.checkpoint || event.staff !== account.id)) {
          return json(403, {});
        }
        if (event.trip !== null || event.stage !== null) {
          if (event.kind !== 'passage' || typeof event.trip !== 'string' || !['boarding', 'arrival'].includes(event.stage) || !findTrip.get(event.trip, event.training)) return json(400, {});
        }
      }
      db.exec('BEGIN IMMEDIATE');
      try {
        const received = Date.now();
        const contacted = new Map();
        for (const event of events) {
          const prior = existing.get(event.id);
          if (!prior) {
            insert.run(event.id, event.person, event.kind, event.device, event.recorded, received, event.training, event.staff ?? null, event.trip, event.stage, event.checkpoint, event.device_name);
          } else if (prior.staff !== null && prior.staff !== account.id || ['person', 'kind', 'device', 'recorded', 'training', 'trip', 'stage', 'checkpoint', 'device_name'].some(key => prior[key] !== event[key])) {
            db.exec('ROLLBACK');
            return json(409, {});
          }
          const key = `${event.training}:${event.device}`;
          const latest = contacted.get(key);
          if (!latest || latest.recorded < event.recorded) contacted.set(key, event);
        }
        for (const {
          training,
          device,
          device_name
        } of contacted.values()) {
          registerUploadContact.run(training, device, device_name, received);
        }
        db.exec('COMMIT');
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
      return json(200, {
        accepted: events.map(event => event.id)
      });
    }
    return json(404, {});
  } catch (error) {
    if (error.message === 'training_closed') {
      return json(409, {
        error: 'training_closed',
        training: error.training
      });
    }
    if (error.status) return json(error.status, {});
    console.error(error);
    if (!res.headersSent) json(500, {});
  }
}
const cert = process.env.TRANS_TLS_CERT;
const key = process.env.TRANS_TLS_KEY;
if (Boolean(cert) !== Boolean(key)) throw new Error('TLS requires both a certificate and a key');
export const server = cert ? createSecureServer({
  cert: readFileSync(cert),
  key: readFileSync(key),
  allowHTTP1: true
}, handle) : createServer(handle);
const host = process.env.TRANS_HOST ?? '127.0.0.1';
if (!cert && host !== '127.0.0.1') throw new Error('Network access requires TLS');
server.listen(Number(process.env.PORT ?? 3000), host, () => {
  console.log(`TransChecker: ${cert ? 'https' : 'http'}://${host}:${server.address().port}`);
});
