const direct = ['attendance_roster','attendance_settings','attendance_changes','events','checkpoints','device_contacts','transport_trips','tag_links','trip_transfers'];
const children = {passage_cancellations:['events','event_id'],tag_link_undos:['tag_links','link']};

export function protectClosedTrainings(db) {
  for (const [table, training] of [
    ...direct.map(table => [table, 'NEW.training']),
    ...Object.entries(children).map(([table, [parent, key]]) =>
      [table, `(SELECT training FROM ${parent} WHERE id = NEW.${key})`]),
  ]) {
    db.exec(`
      CREATE TRIGGER IF NOT EXISTS prevent_closed_${table}
      BEFORE INSERT ON ${table} WHEN EXISTS (
        SELECT 1 FROM trainings WHERE id = ${training} AND closed IS NOT NULL
      )
      BEGIN SELECT RAISE(ABORT, 'training_closed'); END;
    `);
  }
}
