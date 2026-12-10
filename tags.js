import { randomUUID } from 'node:crypto';

export function prepareTags(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS tag_links (
      id TEXT PRIMARY KEY, training TEXT NOT NULL REFERENCES trainings(id),
      source TEXT NOT NULL, target TEXT NOT NULL,
      kind TEXT NOT NULL CHECK(kind IN ('merge', 'reissue')),
      reason TEXT NOT NULL, staff TEXT NOT NULL, at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS tag_link_undos (
      link TEXT PRIMARY KEY REFERENCES tag_links(id),
      reason TEXT NOT NULL, staff TEXT NOT NULL, at INTEGER NOT NULL
    );
    CREATE VIEW IF NOT EXISTS active_tag_links AS
      SELECT tag_links.* FROM tag_links
      WHERE NOT EXISTS (SELECT 1 FROM tag_link_undos WHERE link = tag_links.id);
    CREATE INDEX IF NOT EXISTS tag_links_scope ON tag_links(training, source);
    CREATE VIEW IF NOT EXISTS tag_roots AS
      WITH RECURSIVE chain(training, tag, root) AS (
        SELECT training, source, target FROM active_tag_links
        UNION ALL
        SELECT chain.training, chain.tag, links.target FROM chain JOIN active_tag_links links
          ON links.training = chain.training AND links.source = chain.root
      )
      SELECT chain.* FROM chain WHERE NOT EXISTS (
        SELECT 1 FROM active_tag_links links WHERE links.training = chain.training AND links.source = chain.root
      );
    CREATE VIEW IF NOT EXISTS current_tags AS
      WITH RECURSIVE lineage(training, tag, root) AS (
        SELECT training, source, target FROM active_tag_links WHERE kind = 'reissue'
        UNION ALL
        SELECT lineage.training, lineage.tag, links.target FROM lineage JOIN active_tag_links links
          ON links.training = lineage.training AND links.source = lineage.root AND links.kind = 'reissue'
      ), replacements AS (
        SELECT lineage.*,
          ROW_NUMBER() OVER(PARTITION BY lineage.training, lineage.root ORDER BY links.rowid DESC) AS position
        FROM lineage JOIN tag_links links ON links.training = lineage.training AND links.source = lineage.tag
          AND links.kind = 'reissue'
        WHERE NOT EXISTS (
          SELECT 1 FROM active_tag_links parent WHERE parent.training = lineage.training
            AND parent.source = lineage.root AND parent.kind = 'reissue'
        )
      )
      SELECT training, root, tag FROM replacements WHERE position = 1;
  `);
  const root = db.prepare('SELECT root FROM tag_roots WHERE training = ? AND tag = ?');
  const display = db.prepare('SELECT tag FROM current_tags WHERE training = ? AND root = ?');
  const issued = db.prepare(`SELECT 1 FROM events WHERE training = ? AND person = ? AND kind = 'issue'
    UNION ALL SELECT 1 FROM active_tag_links WHERE training = ? AND source = ? AND kind = 'reissue' LIMIT 1`);
  const add = db.prepare('INSERT INTO tag_links VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
  const find = db.prepare(`SELECT * FROM active_tag_links WHERE id = ? AND training = ? AND kind = 'merge'`);
  const alreadyUndone = db.prepare(`SELECT 1 FROM tag_link_undos JOIN tag_links ON id = link WHERE link = ? AND training = ?`);
  const undo = db.prepare('INSERT INTO tag_link_undos VALUES (?, ?, ?, ?)');
  const list = db.prepare(`
    WITH related(tag) AS (
      SELECT :root
      UNION
      SELECT tag FROM tag_roots WHERE training = :training AND root = :root
    )
    SELECT tag_links.*, tag_link_undos.reason AS undoReason, tag_link_undos.staff AS undoStaff,
      tag_link_undos.at AS undone
    FROM tag_links LEFT JOIN tag_link_undos ON link = tag_links.id
    WHERE training = :training AND (source IN (SELECT tag FROM related) OR target IN (SELECT tag FROM related))
    ORDER BY tag_links.rowid DESC
  `);
  const resolve = (training, tag) => root.get(training, tag)?.root ?? tag;
  const aliases = db.prepare('SELECT tag FROM tag_roots WHERE training = ? AND root = ?');
  return {
    resolve,
    related(training, tag) {
      const identity = resolve(training, tag);
      return [identity, ...aliases.all(training, identity).map(row => row.tag)];
    },
    current: (training, rootId) => display.get(training, rootId)?.tag ?? rootId,
    list: (training, root) => list.all({ training, root }),
    change(training, { action, person, other, link, reason }, staff) {
      db.exec('BEGIN IMMEDIATE');
      try {
        let result;
        if (action === 'undo') {
          if (find.get(link, training)) {
            undo.run(link, reason, staff, Date.now());
            result = { status: 200 };
          } else {
            result = { status: alreadyUndone.get(link, training) ? 200 : 404 };
          }
        } else {
          const target = resolve(training, person);
          const source = action === 'merge' ? resolve(training, other) : randomUUID();
          if (!issued.get(training, person, training, person) ||
            (action === 'merge' && !issued.get(training, other, training, other))) {
            result = { status: 404 };
          } else if (source === target || (action === 'reissue' && (display.get(training, target)?.tag ?? target) !== person)) {
            result = { status: 409 };
          } else {
            const parent = action === 'reissue' ? person : target;
            add.run(randomUUID(), training, source, parent, action, reason, staff, Date.now());
            result = { status: 201, person: action === 'reissue' ? source : display.get(training, target)?.tag ?? target };
          }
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
