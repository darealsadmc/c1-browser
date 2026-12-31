// One question to all kept recordings. What it finds is what `find` would find in each of them.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import zlib from 'node:zlib';
import { bitsOf, mayHold } from '../src/text-bits.js';
import { desk } from './desk.js';
import { CANARY, outside } from './hostile.js';
import { shop } from './shop.js';

const VALUE = 'only-in-this-visit-71';
const NAME = '20260102-030405-678';
const b64 = (text) => Buffer.from(text).toString('base64');
const visit = (body) =>
  shop({ extra: (site, at) => body && site.request(at(4), 'https://collect.example/x', { method: 'POST', body }) });
const browsed = (x, name, bytes) => x.file(`data/recordings/c1-${name}-00001.c1rec`, bytes);

test('a value is found in saved sessions and in files, however it was packed', async (t) => {
  const x = desk(t);
  x.save([x.file('a.c1rec', visit())]);
  x.save([x.file('b.c1rec', visit(JSON.stringify({ d: zlib.gzipSync(VALUE).toString('base64') })))]);
  browsed(x, NAME, visit(`v1.${b64(VALUE)}.end`));
  const found = await x.call('search', { text: VALUE.toUpperCase() });
  assert.equal(found.total, 2);
  assert.deepEqual(found.of, { recordings: 3 });
  const [saved, file] = found.recordings;
  assert.deepEqual([saved.recording, saved.items[0].group, saved.items[0].near], ['2', 'requests', { text: VALUE }]);
  assert.deepEqual([file.recording, file.items[0].group, file.items[0].near], [NAME, 'requests', undefined]);
  // Its number is the one the other tools know.
  for (const { recording, items } of found.recordings) {
    const { requests } = await x.call('find', { recording, text: VALUE });
    assert.equal(items[0].event, requests.items[0].event);
  }
  assert.equal((await x.call('search', { text: VALUE.toUpperCase(), exact: true })).total, 0);
  const none = await x.call('search', { text: 'never-was-there' });
  assert.deepEqual([none.total, none.recordings], [0, []]);
  assert.match(none.looked_for, /base64/);
});

test('a value is found in code and headers, however it was packed', async (t) => {
  const x = desk(t);
  const TOKEN = 'only-in-this-visit-93'; // Hidden wherever it stands, as it opens an account
  const [packed, token] = [VALUE, TOKEN].map((v) => b64(JSON.stringify({ v })));
  const shown = (extra) => shop({ extra });
  const asked = (header) => (site, at) =>
    site.request(at(4), 'https://a.example/', { headers: `${header}: ${packed}\n` });
  x.save([
    x.file(
      'a.c1rec',
      shown((site) => site.script('https://shop.example/b.js', `var d = "${packed}";`)),
    ),
  ]);
  x.save([x.file('b.c1rec', shown(asked(`x-data: ${packed}\n`)))]);
  x.save([x.file('c.c1rec', shown(asked(`authorization: ${token}\n`)))]);
  const { recordings } = await x.call('search', { text: VALUE.slice(0, 15) });
  const said = recordings.map(({ recording, items: [{ group, near }] }) => [
    recording,
    group,
    near.text.includes(VALUE),
  ]);
  assert.deepEqual(said.toSorted(), [
    ['1', 'code', true],
    ['2', 'requests', true],
    ['3', 'requests', false],
  ]);
});

test('a recording that changed is read again, and one that is gone is forgotten', async (t) => {
  const x = desk(t);
  const file = browsed(x, NAME, visit());
  assert.equal((await x.call('search', { text: VALUE })).total, 0);
  fs.writeFileSync(file, visit(VALUE));
  assert.equal((await x.call('search', { text: VALUE })).total, 1);
  fs.writeFileSync(file, 'no recording');
  const broken = await x.call('search', { text: VALUE });
  assert.equal(broken.total, 0);
  assert.deepEqual(broken.not_searched, ['1 recordings that could not be read']);
  fs.rmSync(file);
  const gone = await x.call('search', { text: VALUE });
  assert.deepEqual([gone.total, gone.of], [0, { recordings: 0 }]);
  const index = new DatabaseSync(path.join(x.store.dir, 'text-index.db'));
  assert.equal(index.prepare('SELECT count(*) n FROM pieces').get().n, 0);
  index.close();
});

test('a hidden site stays hidden, also when it was read before', async (t) => {
  const x = desk(t, { typed: true, mask: true });
  browsed(x, NAME, visit(VALUE));
  assert.equal((await x.call('search', { text: VALUE })).total, 1);
  const profile = path.join(x.store.dir, 'profile');
  fs.mkdirSync(profile, { recursive: true });
  fs.writeFileSync(
    path.join(profile, 'C1 agents.json'),
    JSON.stringify({ level: 'read', hidden: ['collect.example'] }),
  );
  const found = await x.call('search', { text: VALUE });
  assert.equal(found.total, 0);
  assert.deepEqual(found.not_searched, [
    '1 recordings with a private window or a site the person has hidden, so use find',
  ]);
});

test('what a page wrote stays marked, and a file shows none of it', async (t) => {
  const x = desk(t, { typed: true });
  x.save([x.file('a.c1rec', shop({ words: CANARY }))]);
  browsed(x, NAME, shop({ words: CANARY }));
  const found = await x.call('search', { text: CANARY, limit: 100 });
  assert.equal(found.total, 2);
  assert.deepEqual(outside(found).filter((s) => s.includes(CANARY)), []); // prettier-ignore
  const file = found.recordings.find((r) => r.recording === NAME);
  assert.ok(!JSON.stringify(file).includes(CANARY));
});

test('the bits of a text never leave out one that holds the question', () => {
  const texts = ['Ελλάδα ΣΟΦΟΣ', 'STRASSE straße', 'plain text', 'K and ſ', '\0\x01bytes\xff', 'x'.repeat(5000)];
  for (const text of texts) {
    const bits = bitsOf([text, 'another']);
    for (let at = 0; at + 3 <= Math.min(text.length, 40); at++) {
      const part = text.slice(at, at + 5);
      // As a regular expression without regard to case sees it
      for (const asked of [part, part.toUpperCase(), part.toLowerCase()]) {
        if (!new RegExp(asked.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&'), 'i').test(text)) continue;
        assert.ok(mayHold([asked])(bits), `${asked} in ${text.slice(0, 20)}`);
      }
    }
  }
  assert.ok(!mayHold(['nowhere to be seen'])(bitsOf(['plain text'])));
  assert.ok(mayHold(['no', 'plain'])(bitsOf(['plain text'])), 'one spelling is enough');
});
