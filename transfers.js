export function prepareTransfers(db, resolveTag) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS trip_transfers (
      id TEXT PRIMARY KEY, training TEXT NOT NULL REFERENCES trainings(id), person TEXT NOT NULL,
      from_trip TEXT NOT NULL REFERENCES transport_trips(id), to_trip TEXT NOT NULL REFERENCES transport_trips(id),
      reason TEXT NOT NULL, staff TEXT NOT NULL, changed INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS transfers_training ON trip_transfers(training, person, changed);
    CREATE VIEW IF NOT EXISTS resolved_transfers AS
      SELECT change.*, COALESCE(tag_roots.root, change.person) AS identity
      FROM trip_transfers change LEFT JOIN tag_roots
        ON tag_roots.training = change.training AND tag_roots.tag = change.person;
  `);
  const previous = db.prepare('SELECT * FROM trip_transfers WHERE id = ?');
  const add = db.prepare('INSERT INTO trip_transfers VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
  const noArrival = db.prepare(`
    SELECT MAX(CASE WHEN stage = 'boarding' THEN recorded END) AS boarded,
      MAX(CASE WHEN stage = 'arrival' THEN recorded END) AS arrived
    FROM events LEFT JOIN tag_roots ON tag_roots.training = events.training AND tag_roots.tag = events.person
    WHERE events.training = ? AND COALESCE(tag_roots.root, events.person) = ? AND trip = ?
      AND NOT EXISTS (SELECT 1 FROM passage_cancellations WHERE event_id = events.id)
  `);
  const lastOut = db.prepare(`
    SELECT MAX(changed) AS changed FROM resolved_transfers WHERE training = ? AND identity = ? AND from_trip = ?
  `);
  const list = db.prepare(`
    SELECT change.id, change.person, change.reason, change.staff, change.changed,
      origin.name AS fromName, origin.destination AS fromDestination,
      destination.name AS toName, destination.destination AS toDestination
    FROM resolved_transfers change
    JOIN transport_trips origin ON origin.id = change.from_trip
    JOIN transport_trips destination ON destination.id = change.to_trip
    WHERE change.training = ? AND change.identity = ? ORDER BY change.changed DESC, change.id
  `);
  const eligible = db.prepare(`
    WITH activity AS (
      SELECT trip, MAX(CASE WHEN stage = 'boarding' THEN recorded END) AS boarded,
        MAX(CASE WHEN stage = 'arrival' THEN recorded END) AS arrived
      FROM events LEFT JOIN tag_roots ON tag_roots.training = events.training AND tag_roots.tag = events.person
      WHERE events.training = :training AND COALESCE(tag_roots.root, events.person) = :identity
        AND trip IS NOT NULL AND NOT EXISTS (SELECT 1 FROM passage_cancellations WHERE event_id = events.id)
      GROUP BY trip
    )
    SELECT trip FROM activity WHERE boarded IS NOT NULL AND (arrived IS NULL OR arrived < boarded)
      AND NOT EXISTS (SELECT 1 FROM resolved_transfers change WHERE change.training = :training
        AND change.identity = :identity AND change.from_trip = activity.trip AND change.changed >= boarded)
  `);
  return {
    list: (training, identity) => list.all(training, identity),
    eligible: (training, identity) => eligible.all({ training, identity }).map(row => row.trip),
    save({ id, training, person, from, to, reason }, staff) {
      db.exec('BEGIN IMMEDIATE');
      try {
        const prior = previous.get(id);
        let status;
        if (prior) {
          status = prior.training === training && prior.person === person && prior.from_trip === from
            && prior.to_trip === to && prior.reason === reason && prior.staff === staff ? 200 : 409;
        } else {
          const identity = resolveTag(training, person);
          const { boarded, arrived } = noArrival.get(training, identity, from);
          const { changed } = lastOut.get(training, identity, from);
          if (boarded === null || (arrived !== null && arrived >= boarded)
            || (changed !== null && changed >= boarded) || boarded > Date.now()) {
            status = 409;
          } else {
            add.run(id, training, person, from, to, reason, staff, Date.now());
            status = 201;
          }
        }
        db.exec('COMMIT');
        return status;
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    },
  };
}
