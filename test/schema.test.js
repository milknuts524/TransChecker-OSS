import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { assertSupportedSchema } from '../database-schema.js';
import { staffRoles } from '../staff.js';

test('only the two supported roles and known core tables are accepted', () => {
  assert.deepEqual(staffRoles,['field','hq']);
  const db=new DatabaseSync(':memory:');
  try {
    db.exec('CREATE TABLE events(id TEXT); CREATE TABLE legacy_extension(value TEXT); INSERT INTO legacy_extension VALUES (\'preserve\')');
    assert.throws(()=>assertSupportedSchema(db),/Unsupported database edition/);
    assert.equal(db.prepare('SELECT value FROM legacy_extension').get().value,'preserve');
    db.exec('DROP TABLE legacy_extension');assert.doesNotThrow(()=>assertSupportedSchema(db));
  } finally {db.close();}
});
