// The version after this one keeps small messages in the database and not in files. This one can read them.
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

// What the next version does with the messages of a session: those of up to 4 KB get a row and no file.
function intoDatabase(store, id) {
  const hashes = store.all('SELECT DISTINCT body FROM frames WHERE instance=?', id).map((row) => row.body);
  const small = hashes.map((hash) => [hash, store.get(hash)]).filter(([, bytes]) => bytes.length <= 4096);
  for (const [hash, bytes] of small) {
    store.db.prepare('INSERT OR IGNORE INTO main.small_bodies(hash, bytes) VALUES(?,?)').run(hash, bytes);
    fs.rmSync(path.join(store.dir, 'blobs', hash.slice(0, 2), hash), { force: true });
  }
  return small.length;
}

const bodiesOf = (store, id) => store.all('SELECT body FROM frames WHERE instance=? ORDER BY id', id).map((row) => row.body); // prettier-ignore

test('small messages in the database are read, found and compared like those in files', async (t) => {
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

  assert.equal(intoDatabase(store, id), 3);
  assert.deepEqual(await ask(), before);
});

test('a small message of a hidden site is refused in the database too', async (t) => {
  const { dir, file, save, store, call } = desk(t, { typed: true, mask: true });
  const id = save(file('a.c1rec', chat('planted')));
  store.db.prepare('UPDATE main.frames SET place=?').run('["hidden.example"]');
  const [hash] = bodiesOf(store, id);
  assert.equal(intoDatabase(store, id), 1);
  const hide = (site) => {
    fs.mkdirSync(path.join(dir, 'data/profile'), { recursive: true });
    const rights = { level: 'read', sites: [], hidden: [site], redact: false };
    fs.writeFileSync(path.join(dir, 'data/profile/C1 agents.json'), JSON.stringify(rights));
  };
  hide('other.example');
  assert.match(JSON.stringify(await call('body', { hash })), /planted/);
  hide('hidden.example');
  await assert.rejects(call('body', { hash }), /hidden from agents/);
  assert.deepEqual(store.askedBy(() => ['hidden.example'], () => store.search('planted')), []); // prettier-ignore
});

test('a body that nobody saved is still an error', (t) => {
  const { store } = desk(t);
  assert.throws(() => store.get('0'.repeat(64)), /ENOENT/);
});
