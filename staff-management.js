import { digest, secret, staffId, staffRoles } from './staff.js';

export function managesStaff(account) {
  return Boolean(account && !account.disabled && account.role === 'hq' && account.trainings === undefined);
}

export function prepareStaffManagement(db, findTraining, store) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS staff_management_audit (
      id INTEGER PRIMARY KEY, action TEXT NOT NULL, actor TEXT NOT NULL,
      target TEXT NOT NULL, role TEXT NOT NULL, trainings TEXT, at INTEGER NOT NULL
    )
  `);
  const record = db.prepare(`
    INSERT INTO staff_management_audit(action, actor, target, role, trainings, at) VALUES (?, ?, ?, ?, ?, ?)
  `);
  const listAudit = db.prepare(`
    SELECT action, actor, target, role, trainings, at
    FROM staff_management_audit ORDER BY id DESC LIMIT 100
  `);
  return {
    snapshot() {
      db.exec('BEGIN');
      try { const snapshot = { revision: store.revision(), accounts: this.list(), audit: this.audit() };
        db.exec('COMMIT'); return snapshot;
      } catch (error) { db.exec('ROLLBACK'); throw error; }
    },
    revision: store.revision,
    list() {
      return [...store.read().values()].map(({ id, role, disabled, trainings }) => ({
        id, role, disabled: Boolean(disabled), trainings: trainings ?? null,
      })).sort((a, b) => a.id.localeCompare(b.id));
    },
    audit() {
      return listAudit.all().map(({ trainings, ...entry }) => ({
        ...entry, trainings: trainings === null ? null : JSON.parse(trainings),
      }));
    },
    change(body, manager) {
      const { id, action, role, trainings } = body ?? {};
      if (!staffId.test(typeof id === 'string' ? id : '') || !['create', 'scope', 'disable', 'rotate'].includes(action)) {
        return { status: 400 };
      }
      if (!Number.isSafeInteger(body.expected) || body.expected < 0 || typeof body.request !== 'string'
        || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(body.request)) return { status: 400 };
      if (id === manager.id) return { status: 403 };
      if ((action === 'create' || action === 'scope') && trainings !== null &&
        (!Array.isArray(trainings) || trainings.some(training =>
          typeof training !== 'string' || !findTraining.get(training)))) return { status: 400 };
      if (action === 'create' && !staffRoles.includes(role)) return { status: 400 };

      db.exec('BEGIN IMMEDIATE');
      try {
        const accounts = store.read();
        const actor = accounts.get(manager.id);
        const prior = accounts.get(id);
        const request = JSON.stringify([action, id, role ?? null, trainings ?? null, body.expected]);
        const receipt = db.prepare('SELECT * FROM staff_requests WHERE id = ?').get(body.request);
        let result;
        if (!managesStaff(actor) || actor.hash !== manager.hash) result = { status: 403 };
        else if (receipt) result = receipt.actor === actor.id && receipt.request === request
          ? { status: receipt.status, replayed: true } : { status: 409 };
        else if (store.revision() !== body.expected) result = { status: 409 };
        else if (action === 'create' && prior) result = { status: 409 };
        else if (action !== 'create' && !prior) result = { status: 404 };
        else if (prior?.disabled) result = { status: action === 'disable' ? 200 : 409 };
        else {
          const account = prior ?? { id, role };
          if (action === 'create' || action === 'scope') {
            if (trainings === null) delete account.trainings;
            else account.trainings = [...new Set(trainings)];
          }
          const code = action === 'create' || action === 'rotate' ? secret() : undefined;
          if (code) account.hash = digest(code);
          if (action === 'disable') account.disabled = true;
          accounts.set(id, account);
          record.run(action, actor.id, id, account.role,
            action === 'scope' || action === 'create' ? JSON.stringify(account.trainings ?? null) : null,
            Date.now());
          store.put(account);
          db.prepare('UPDATE staff_registry SET revision = revision + 1 WHERE id=1').run();
          db.prepare('INSERT INTO staff_requests VALUES (?, ?, ?, ?)').run(body.request, actor.id, request, action === 'create' ? 201 : 200);
          result = { status: action === 'create' ? 201 : 200, code };
        }
        db.exec('COMMIT');
        return result;
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    },
  };
}
