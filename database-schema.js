// Reject unrelated databases before writing anything. Public installs start with fresh data.
export const supportedTables = new Set(['trainings','training_purges','events','staff_sessions','checkpoints','device_contacts','transport_trips','passage_cancellations','staff_accounts','staff_registry','staff_requests','staff_management_audit','tag_links','tag_link_undos','trip_transfers','attendance_roster','attendance_settings','attendance_changes','audit_entries']);
export function assertSupportedSchema(db) {
  const unknown = db.prepare("SELECT name FROM sqlite_schema WHERE type='table' AND name NOT LIKE 'sqlite_%'").all().filter(({name})=>!supportedTables.has(name));
  if (unknown.length) throw new Error('Unsupported database edition. Use a new, empty data directory.');
}
