// A session with many small messages is saved without a file for each, and every one can be read as before.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { desk } from './desk.js';
import { Site } from './shop.js';

const MANY = 1200;
const LONG = 'x'.repeat(10_000);
function chat() {
  const site = new Site();
  const at = site.script('https://a.example/a.js', 'function f(){}');
  for (const text of [...Array.from({ length: MANY }, (_, n) => `message ${n}`), LONG, '']) {
    const value = Buffer.from(text);
    site.add('PeerData', { channel: 1, name: 'chat', type: 2, flags: 1, value, total: value.length, stack: at(1) });
  }
  return site.end();
}
const filesIn = (dir) => fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter((f) => f.isFile()).length;

test('small messages have no file of their own, and all are read as they were sent', async (t) => {
  const { file, save, store, call } = desk(t);
  const id = save(file('a.c1rec', chat()));
  const rows = store.all('SELECT body FROM frames WHERE instance=? ORDER BY id', id);
  const texts = rows.map(({ body }) => store.get(body).toString());
  assert.deepEqual(texts, [...Array.from({ length: MANY }, (_, n) => `message ${n}`), LONG, '']);
  assert.ok(filesIn(path.join(store.dir, 'blobs')) < 20);
  assert.ok(store.search('message 1199').some((h) => h.in === 'ws:sent'));
  assert.match(JSON.stringify(await call('body', { hash: rows[5].body })), /message 5/);
});
test('a body that nobody saved is still an error', (t) => {
  const { store } = desk(t);
  assert.throws(() => store.get('0'.repeat(64)), /ENOENT/);
});
