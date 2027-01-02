// The session of the core makes the same events, pages, scripts and numbers out of a recording as src/session.js, also
// while sites or private windows are left out, and does not fall over what a page or a damaged file holds.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import zlib, { crc32 } from 'node:zlib';
import { randomFrom } from '../bench/blind/random.js';
import { PRIVATE } from '../src/hidden-places.js';
import { MAGIC } from '../src/record-writer.js';
import { answersOf, skip } from './built-core.js';
import { pages } from './made-up-pages.js';
import { asking, compare } from './session-shapes.js';
import { HOME, Site, shop, STARTED } from './shop.js';
import { inParts, Recording } from './write-recording.js';

const DATA = path.join(import.meta.dirname, 'data');
const WITHOUT = [
  [],
  [PRIVATE],
  ['vault.example', PRIVATE],
  ['ads.example'],
  ['shop.example', 'mail.example.co.uk', PRIVATE],
];
const SEED = 5;

test('what the engine wrote becomes the same events', { skip }, () => {
  const files = fs.readdirSync(DATA).filter((name) => name.endsWith('.c1rec'));
  const all = [
    ...files.map((name) => [name, fs.readFileSync(path.join(DATA, name))]),
    ['a shop', shop({ words: 'é🦀' })],
  ];
  const cases = all.flatMap(([name, bytes]) => [
    { name, files: [bytes] },
    { name, files: inParts(bytes, 3), piece: 700, hidden: ['shop.example', PRIVATE] },
  ]);
  assert.ok(compare(cases).items > 30);
});

test('pages that do anything become the same events, whatever is left out', { skip }, () => {
  const kinds = {};
  for (let seed = 1; seed <= 16; seed++) {
    const bytes = pages(seed);
    const of = (hidden, n) => ({
      name: `seed ${seed}`,
      files: n % 2 ? inParts(bytes, 3) : [bytes],
      piece: n % 2 ? 900 : undefined,
      hidden,
    });
    const sums = compare([...WITHOUT.map(of), { name: `seed ${seed}`, files: [bytes], room: 400 }]);
    assert.ok(sums.items > 100 && sums.veiled > 20);
    for (const [kind, n] of Object.entries(sums.kinds)) kinds[kind] = (kinds[kind] ?? 0) + n;
  }
  const all = ['send', 'store', 'take', 'pause', 'agent', 'run', 'message', 'wasm', 'crash'];
  for (const kind of all) assert.ok(kinds[kind] > 20, `${kind}: ${kinds[kind]}`);
});

test('a damaged recording becomes the same events', { skip }, () => {
  const { below } = randomFrom(SEED);
  const cases = Array.from({ length: 60 }, (_, n) => {
    const bytes = Buffer.from(pages(1 + (n % 6), { length: 80 }));
    for (let left = below(4); left; left--) bytes[below(bytes.length)] ^= 1 << below(8);
    const files = [bytes.subarray(0, below(3) ? bytes.length : below(bytes.length))];
    return { name: `damaged ${n}`, files, hidden: WITHOUT[n % WITHOUT.length] };
  });
  const { problems } = compare(cases);
  assert.ok(problems > 200, String(problems));
});

// Gives one field of a record another type, so that it means something else, and a right sum.
function withOddFields(bytes, next) {
  const out = Buffer.from(bytes);
  for (let at = MAGIC.length; at < out.length; at += 8 + out.readUInt32LE(at)) {
    const size = out.readUInt32LE(at);
    if (next(4)) continue;
    const [from, end] = [at + 8 + 32, at + 8 + size];
    const fields = [];
    for (let here = from; here + 2 < end;) {
      fields.push(here);
      here += out[here + 1] < 3 ? 10 : 6 + out.readUInt32LE(here + 2);
    }
    if (!fields.length) continue;
    const field = fields[next(fields.length)];
    if (next(3)) out[field + 1] = out[field + 1] < 3 ? 3 - out[field + 1] : 3 + next(3);
    else if (out[field + 1] < 3) out.writeBigUInt64LE(BigInt.asUintN(64, -1n - BigInt(next(3))), field + 2);
    else out[field] = 1 + next(52);
    out.writeUInt32LE(crc32(out.subarray(at + 8, end)), at + 4);
  }
  return out;
}
test('fields of another type than the browser writes end no program', { skip }, () => {
  const { below } = randomFrom(SEED);
  const cases = Array.from({ length: 80 }, (_, n) => ({
    files: [withOddFields(pages(1 + (n % 9), { length: 150 }), below)],
    hidden: WITHOUT[n % WITHOUT.length],
  }));
  const found = asking(cases, (asked) => answersOf('sessions', asked));
  assert.equal(found.filter(({ items }) => items).length, cases.length);
  assert.ok(found.reduce((n, { problems }) => n + problems.length, 0) > 2000);
});

test('the flags of a window that nobody can read mean a private one', { skip }, () => {
  for (const kind of ['StreamBegin', 'RealmBegin']) {
    const all = new Recording();
    const flags = Buffer.from('?');
    all.add('StreamBegin', { type: 'page', ...(kind === 'StreamBegin' && { flags }) });
    const url = 'https://shop.example/';
    all.add('RealmBegin', { url, frame: 'F', top: 'F', ...(kind === 'RealmBegin' && { flags }) });
    all.add('ApiCall', {
      api: 'Navigator',
      name: 'get userAgent',
      count: 1,
      total: 1,
      value: 'a',
      valueKind: 'string',
    });
    const [said] = asking([{ files: [all.bytes], hidden: [PRIVATE] }], (asked) => answersOf('sessions', asked));
    assert.deepEqual([said.items[0].veiled, said.pages], [true, []], kind);
  }
});

const answering = (bodies) => {
  const site = new Site();
  for (const [packed, answer] of bodies) site.request(null, 'https://shop.example/a', { answer, packed });
  return site.end();
};
test('an answer is unpacked as Node does it, also a damaged one', { skip }, () => {
  const { below } = randomFrom(SEED);
  const texts = [
    '',
    'a',
    'abc'.repeat(9000),
    Array.from({ length: 5000 }, () => String.fromCharCode(below(256))).join(''),
  ];
  const all = texts.flatMap((text) =>
    [0, 1, 9].flatMap((level) => [
      ['gzip', zlib.gzipSync(text, { level })],
      ['deflate', zlib.deflateSync(text, { level })],
      ['deflate', zlib.deflateRawSync(text, { level })],
      ['gzip', zlib.gzipSync(text, { level, strategy: zlib.constants.Z_FIXED })],
      ['gzip', Buffer.concat([zlib.gzipSync(text), zlib.gzipSync('more')])],
      ['gzip', Buffer.concat([zlib.gzipSync(text), Buffer.from('rest')])],
    ]),
  );
  const damaged = Array.from({ length: 400 }, () => {
    const [packed, bytes] = all[below(all.length)];
    const out = Buffer.from(bytes);
    if (below(2)) return [packed, out.subarray(0, below(out.length))];
    out[below(Math.min(out.length, 200))] ^= 1 << below(8);
    return [packed, out];
  });
  compare([{ name: 'packed answers', files: [answering([...all, ...damaged])] }]);
});

test('an answer that can not be unpacked here is named', { skip }, () => {
  const files = [answering([['br', zlib.brotliCompressSync('hello')]])];
  const [{ items, problems }] = asking([{ files }], (asked) => answersOf('sessions', asked));
  const why = 'it is packed with br, which is not unpacked here';
  assert.deepEqual([items[0].unread, problems.at(-1)], [`body: ${why}`, `the body of event 1 was not read: ${why}`]);
});

test('every error of the network has the same name', { skip }, () => {
  const site = new Site();
  for (let error = 1; error < 1100; error++) site.request(null, 'https://shop.example/', { error });
  assert.ok(compare([{ name: 'errors', files: [site.end()] }]).items === 1099);
});

const shownOf = (bytes, hidden = []) =>
  asking([{ files: [bytes], hidden }], (asked) => answersOf('sessions', asked))[0];
test('whether a cookie removes does not depend on when somebody reads the recording', { skip }, () => {
  const site = new Site();
  const at = site.script('https://shop.example/a.js', 'f()');
  const YEAR = 365 * 86_400_000;
  const dates = {
    before: new Date(STARTED - YEAR),
    'just before': new Date(STARTED - 1000),
    later: new Date(STARTED + 60_000),
  };
  for (const [name, date] of Object.entries(dates)) site.cookie(at(1), `${name}=1; expires=${date.toUTCString()}`);
  const from = (fields) => site.add('CookieOutcome', { value: 'v', url: HOME, request: 'R.9', result: 1, ...fields });
  from({ name: 'server before', expires: STARTED - 1 });
  from({ name: 'server later', expires: STARTED + 60_000 });
  const { items } = shownOf(site.end());
  const removed = Object.fromEntries(items.map(({ name, removes }) => [name, removes]));
  const expected = { before: true, 'just before': true, later: false, 'server before': true, 'server later': false };
  assert.deepEqual(removed, expected);
});
test('an address with letters that are not read costs its event one field, and counts as hidden', { skip }, () => {
  const site = new Site('https://münchen.example/');
  site.add('CookieWrite', { api: 'cookieStore.set', name: 'a', value: 'b', result: 1, count: 0, stack: [] });
  site.add('ApiCall', { api: 'Screen', name: 'get width', count: 1, total: 1, value: 5, valueKind: 'number' });
  const bytes = site.end();
  const why = 'the name in its address has letters that are not read here';
  const { items, problems } = shownOf(bytes);
  assert.deepEqual(items.map(({ name }) => name).sort(), ['Screen.width', 'a']);
  assert.equal(items.find(({ name }) => name === 'a').unread, `domain: ${why}`);
  assert.deepEqual(problems, [`CookieWrite 7:1:2 is told without its domain: ${why}`]);
  const without = shownOf(bytes, ['vault.example']);
  assert.ok(without.items.every(({ veiled }) => veiled) && without.pages.length === 0);
  assert.match(without.problems.at(-1), /^1 addresses whose name has letters that are not read here count as hidden$/);
});
