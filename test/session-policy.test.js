import assert from 'node:assert/strict';
import { test } from 'node:test';
import { canRecordOffline, recordingDeadline } from '../public/session-policy.js';

test('offline recording survives session expiry and ends at the recording deadline', () => {
  const hour = 60 * 60 * 1000;
  for (const role of ['field']) {
    const account = { role, expires: 12 * hour, offlineExpires: 72 * hour };
    assert.equal(canRecordOffline(JSON.parse(JSON.stringify(account)), 24 * hour), true);
    assert.equal(canRecordOffline(account, 72 * hour - 1), true);
    assert.equal(canRecordOffline(account, 72 * hour), false);
  }
  assert.equal(canRecordOffline({ role: 'hq', expires: 12 * hour, offlineExpires: 72 * hour }, 24 * hour), false);
  assert.equal(recordingDeadline({ role: 'field', expires: 12 * hour }), 12 * hour);
  assert.equal(canRecordOffline(undefined, 0), false);
});
