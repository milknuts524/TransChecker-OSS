import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createCsvTime } from '../csv-time.js';

test('CSV timezone defaults preserve JST and support UTC date boundaries', () => {
  const timestamp = Date.parse('2026-01-01T00:30:00+09:00');
  assert.equal(createCsvTime().label, 'JST');
  assert.equal(createCsvTime().format(timestamp), '2026-01-01 00:30:00');
  assert.equal(createCsvTime('Asia/Tokyo').format(timestamp), createCsvTime().format(timestamp));
  assert.equal(createCsvTime('UTC').label, 'UTC');
  assert.equal(createCsvTime('UTC').format(timestamp), '2025-12-31 15:30:00 UTC+00:00');
  assert.equal(createCsvTime('Asia/Kolkata').format(timestamp), '2025-12-31 21:00:00 UTC+05:30');
});

test('CSV timezone handles summer time and repeated local hours with offsets', () => {
  const time = createCsvTime('America/New_York');
  assert.equal(time.label, 'America/New_York');
  assert.equal(time.format(Date.parse('2026-07-01T12:00:00Z')), '2026-07-01 08:00:00 UTC-04:00');
  assert.equal(time.format(Date.parse('2026-11-01T05:30:00Z')), '2026-11-01 01:30:00 UTC-04:00');
  assert.equal(time.format(Date.parse('2026-11-01T06:30:00Z')), '2026-11-01 01:30:00 UTC-05:00');
});

test('CSV timezone rejects empty, unknown and numeric-offset zones', () => {
  for (const zone of ['', 'Not/AZone', '+09:00', '-0500', null]) {
    assert.throws(() => createCsvTime(zone), RangeError);
  }
});
