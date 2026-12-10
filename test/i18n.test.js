import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import en from '../public/locales/en.js';
import { m, setLanguage, getLanguage, joinMessages, localizedTime } from '../public/i18n-core.js';
test('language switching preserves participant data and message arguments', () => {
  const participant='参加者A';const message=m('{0} ／ {1}',[m('担当者'),participant]);
  assert.equal(String(message),'担当者 ／ 参加者A');setLanguage('en');
  assert.equal(String(message),'Operator / 参加者A');
  assert.equal(String(m('unknown-key')),'unknown-key');
  assert.match(String(localizedTime(Date.UTC(2026,11,10))),/2026/);
  setLanguage('ja');assert.equal(setLanguage('fr'),'ja');assert.equal(getLanguage(),'ja');
});

test('English messages preserve all interpolation parameters and cover the rendered application labels', async () => {
  const params = text => [...text.matchAll(/\{(\d+)\}/g)].map(match => match[1]).sort();
  for (const [key, value] of Object.entries(en)) {
    assert.deepEqual(params(value), params(key), key);
    assert.ok(!/[\u3040-\u30ff\u3400-\u9fff]/u.test(value), key);
  }
  for (const file of ['app.js', 'tag.js', 'demo.js']) {
    const source = await readFile(new URL('../public/' + file, import.meta.url), 'utf8');
    for (const [, literal] of source.matchAll(/\bm\(("(?:[^"\\]|\\.)*")/g)) {
      const key = JSON.parse(literal);
      assert.ok(Object.hasOwn(en, key), `${file}: ${key}`);
    }
  }
  for (const file of ['index.html', 'tag.html', 'demo.html']) {
    const source = await readFile(new URL('../public/' + file, import.meta.url), 'utf8');
    for (const [, literal] of source.matchAll(/data-i18n(?:-placeholder|-aria-label|-title)?="([^"]+)"/g)) {
      const key = literal.replaceAll('&quot;', '"').replaceAll('&#x27;', "'").replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&amp;', '&');
      assert.ok(Object.hasOwn(en, key), `${file}: ${key}`);
    }
  }
});
