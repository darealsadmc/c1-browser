// What a page keeps is hidden from agents, also when no recording is left that says it, and when it came from a server
// and went into a cache.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { gzipSync } from 'node:zlib';
import { desk } from './desk.js';
import { shop } from './shop.js';

const SECRET = 'kpt7Lk2Qw9Zx4Vb';
const text = (value) => ({ value, kind: 'string' });
const made = (kind, value) => ({ value: value ?? Buffer.alloc(0), kind });
const HOST = 'https://shop.example';

// A page that does `keeps`, then sends the secret away.
const visit = (keeps) =>
  shop({
    extra(site, at) {
      keeps(site, at(1));
      site.request(at(1), `${HOST}/sent`, { method: 'POST', body: JSON.stringify({ note: SECRET }) });
    },
  });
// What an agent sees of the request that has the secret, with the recording of the session or without it.
async function shown(t, keeps, { isDeleted } = {}) {
  const { call, file, save, store } = desk(t, { typed: true, mask: true });
  const from = file('visit.c1rec', visit(keeps));
  if (!isDeleted) {
    const { events } = await call('events', { recording: from, limit: 500 });
    const { event } = events.find((e) => JSON.stringify(e).includes('/sent'));
    return JSON.stringify([events, await call('body', { recording: from, event, part: 'sent' })]);
  }
  save([from]);
  fs.rmSync(path.join(store.dir, 'recordings'), { recursive: true });
  fs.rmSync(from);
  const { total, recordings } = await call('search', { text: 'note' });
  assert.ok(total > 0, 'the body is found');
  return JSON.stringify(recordings);
}

const store = (name, args) => (site, at) => site.read(at, 'Storage', name, undefined, { args });
const nested = JSON.stringify({ theme: 'dark', user: { token: SECRET } });
const answered = (address, more) => (site, at) =>
  site.request(at, HOST + address, { answer: nested, got: 'content-type: application/json\n', ...more });
const cache =
  (name, ...args) =>
  (site, at) =>
    site.read(at, 'Cache', name, '', { kind: 'object', args });
const both = (...all) => (site, at) => all.forEach((one) => one(site, at)); // prettier-ignore
const RESPONSE = made('object Response');

// The contents of a response come later than the call. 4 in the flags: it came out of a cache.
const reads =
  (value, { flags = 4, result = 1, name = 'text' } = {}) =>
  (site, at) => {
    site.read(at, 'Response', name, '', { kind: 'object Promise', edge: 900, flags });
    site.add('ApiAnswer', { edge: 900, result, value, valueKind: typeof value === 'string' ? 'string' : 'bytes' });
  };
// What is read from the stream of a response: 1 in the flags of a part says that more can follow.
const parts =
  (...values) =>
  (site, at) => {
    site.read(at, 'Response', 'get body', '', { kind: 'object ReadableStream', edge: 901, flags: 4 });
    for (const [n, value] of values.entries()) {
      const flags = n < values.length - 1 ? 1 : 0;
      site.add('ApiAnswer', { edge: 901, result: 1, value: Buffer.from(value), valueKind: 'object Uint8Array', flags });
    }
  };
const HALF = nested.indexOf(SECRET) + 6;
const HIDDEN = {
  'a value that was only written': store('setItem', [text('id'), text(SECRET)]),
  'one inside JSON': store('setItem', [text('state'), text(nested)]),
  'a cookie': (site, at) => site.cookie(at, `sid=${SECRET}; path=/`),
  'an answer that went into a cache': both(answered('/me'), cache('put', text('/me'), RESPONSE)),
  'an answer that comes after add()': both(cache('add', text(`${HOST}/me#top`)), answered('/me')),
  'one of a list of addresses': both(answered('/me?a=1'), cache('addAll', { value: '["/other","/me?a=1"]', kind: 'json' })), // prettier-ignore
  'a packed answer': both(answered('/me', { answer: gzipSync(nested), packed: 'gzip' }), cache('add', text('/me'))),
  'an answer behind twenty large ones': both(
    answered('/me'),
    ...Array.from({ length: 20 }, (_, n) => answered(`/large${n}`, { answer: JSON.stringify('x'.repeat(700000)) })),
    cache('add', text('/me')),
  ),
  'what an earlier visit left in a cache': reads(nested),
  'the bytes that an earlier visit left there': reads(Buffer.from(nested), { name: 'arrayBuffer' }),
  'a stream that is cut inside the value': parts(nested.slice(0, HALF), nested.slice(HALF), ''),
  'a stream that nobody read to its end': parts(nested, ''),
  'a response that says its address': both(answered('/me'), cache('put', made('object Request'), made('object Response', `${HOST}/me`))), // prettier-ignore
};
for (const [name, keeps] of Object.entries(HIDDEN))
  for (const isDeleted of [false, true])
    test(`${name} is hidden, ${isDeleted ? 'without' : 'with'} the recording`, async (t) => {
      assert.ok(!(await shown(t, keeps, { isDeleted })).includes(SECRET));
    });

const SHOWN = {
  'what a response of the network holds': reads(nested, { flags: 0 }),
  'why a response of a cache could not be read': reads(nested, { result: 0 }),
  'an answer without a cache': answered('/me'),
  'an answer beside the one in the cache': both(answered('/me'), cache('put', text('/you'), RESPONSE)),
  'a script in the cache': both(answered('/me', { got: 'content-type: text/javascript\n' }), cache('add', text('/me'))),
  'the name of a value': store('setItem', [text(SECRET), text('dark')]),
};
for (const [name, keeps] of Object.entries(SHOWN))
  for (const isDeleted of [false, true])
    test(`${name} is no secret, ${isDeleted ? 'without' : 'with'} the recording`, async (t) => {
      assert.ok((await shown(t, keeps, { isDeleted })).includes(SECRET));
    });

test('a session that kept nothing has nothing to say about it', async (t) => {
  const { file, save, store: saved } = desk(t);
  const id = save([file('visit.c1rec', shop({ extra: (site, at) => answered('/me')(site, at(1)) }))]);
  const { stored } = JSON.parse(saved.instance(id).config);
  assert.ok(!stored || !saved.get(stored).toString('utf8').includes(SECRET));
});
