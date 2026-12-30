// Small messages are kept in the database. Earlier versions gave each a file, and what they saved is read as before.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { desk } from './desk.js';
import { Site } from './shop.js';

const LONG = 'x'.repeat(10_000);

function chat(...texts) {
  const site = new Site();
  const at = site.script('https://a.example/a.js', 'function f(){}');
  for (const text of texts) {
    const value = Buffer.from(text);
    site.add('PeerData', { channel: 1, name: 'chat', type: 2, flags: 1, value, total: value.length, stack: at(1) });
  }
  return site.end();
}

// The messages of a session as an earlier version kept them.
function intoFiles(store, id) {
  const hashes = store.all('SELECT DISTINCT body FROM frames WHERE instance=?', id).map((row) => row.body);
  const isSmall = store.db.prepare('SELECT 1 FROM main.small_bodies WHERE hash=?');
  const small = hashes.filter((hash) => isSmall.get(hash));
  for (const hash of small) {
    store.put(store.get(hash));
    store.db.prepare('DELETE FROM main.small_bodies WHERE hash=?').run(hash);
  }
  return small.length;
}

const bodiesOf = (store, id) => store.all('SELECT body FROM frames WHERE instance=? ORDER BY id', id).map((row) => row.body); // prettier-ignore

test('small messages in files are read, found and compared like those in the database', async (t) => {
  const { file, save, store, call } = desk(t);
  const id = save(file('a.c1rec', chat('{"width":1920}', 'second', LONG, '')));
  const other = save(file('b.c1rec', chat('{"width":800}', 'second', LONG, '')));
  for (const n of [id, other]) store.update('instances', n, { config: '{}' }); // As `capture` saves one, for diff
  const ask = async () => [
    bodiesOf(store, id).map((hash) => store.get(hash).toString()),
    await call('body', { hash: bodiesOf(store, id)[0] }),
    store.search('1920'),
    await call('find', { id, text: '1920' }),
    await call('diff', { a: id, b: other }),
  ];
  const before = await ask();
  assert.deepEqual(before[0], ['{"width":1920}', 'second', LONG, '']);
  assert.ok(before[2].some((hit) => hit.in === 'ws:sent'));
  assert.match(JSON.stringify(before[4].fields), /width/);

  assert.equal(intoFiles(store, id), 3);
  assert.deepEqual(await ask(), before);
});

test('a small message of a hidden site is refused, in the database and in a file', async (t) => {
  const { dir, file, save, store, call } = desk(t, { typed: true, mask: true });
  const id = save(file('a.c1rec', chat('planted')));
  store.db.prepare('UPDATE main.frames SET place=?').run('["hidden.example"]');
  const [hash] = bodiesOf(store, id);
  const hide = (site) => {
    fs.mkdirSync(path.join(dir, 'data/profile'), { recursive: true });
    const rights = { level: 'read', sites: [], hidden: [site], redact: false };
    fs.writeFileSync(path.join(dir, 'data/profile/C1 agents.json'), JSON.stringify(rights));
  };
  const isRefused = async () => {
    hide('other.example');
    assert.match(JSON.stringify(await call('body', { hash })), /planted/);
    hide('hidden.example');
    await assert.rejects(call('body', { hash }), /hidden from agents/);
    assert.deepEqual(store.askedBy(() => ['hidden.example'], () => store.search('planted')), []); // prettier-ignore
  };
  await isRefused();
  assert.equal(intoFiles(store, id), 1);
  await isRefused();
});

test('a body that nobody saved is still an error', (t) => {
  const { store } = desk(t);
  assert.throws(() => store.get('0'.repeat(64)), /ENOENT/);
});
