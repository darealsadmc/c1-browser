// Searching one recording for everything that touched a value or a name, without a browser.
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import test from 'node:test';
import zlib from 'node:zlib';
import { positionOf } from '../src/find.js';
import { offsetOf } from '../src/overview.js';
import { desk } from './desk.js';
import { CANARY, outside, unknownFields } from './hostile.js';
import { AGENT, HOME, shop, Site } from './shop.js';

const SESSION = 'q8c1-77aa-visitor';
const placesOf = (rows) => rows.items.flatMap((r) => r.found_in.map((f) => [f.where, f.field, f.how].filter(Boolean)));

test('a value is found wherever it went, also inside base64 and headers', async (t) => {
  const { call, file } = desk(t);
  const found = await call('find', { recording: file('shop.c1rec', shop()), text: SESSION });
  assert.deepEqual(placesOf(found.requests), [
    ['answer', 'inside a longer text'],
    ['sent', 'body d (base64).session', 'as it is'],
    ['request header', 'cookie', 'inside a longer text'],
  ]);
  assert.deepEqual(placesOf(found.cookies), [['value', 'as it is']]);
  assert.match(found.readings.items[0].what, /^called JSON\.stringify/);
  assert.equal(found.total, 4);
  assert.equal(found.note, undefined, 'long enough not to be an accident');
});

test('a name is found in the code and among the readings', async (t) => {
  const { call, file, save } = desk(t);
  const source = file('shop.c1rec', shop());
  save(source); // So that numbers in the store do not begin at 1
  const id = save(source);
  const found = await call('find', { recording: String(id), text: 'todataurl' });
  const [script] = found.code.items;
  assert.deepEqual([script.count, script.places[0].line, script.places[0].column], [1, 2, 32]);
  const { data } = await call('body', { hash: script.hash });
  assert.equal(data.slice(script.places[0].offset, script.places[0].offset + 9), 'toDataURL');
  assert.ok((await call('scripts', { id })).scripts.some((s) => s.script === script.script));
  const [reading] = found.readings.items;
  assert.match((await call('why', { event: reading.event })).what, /^called HTMLCanvasElement\.toDataURL/);
  assert.equal((await call('find', { recording: String(id), text: 'todataurl', exact: true })).total, 0);
});

test('a number is found as a whole number only, and a digest of the text as such', async (t) => {
  const { call, file } = desk(t);
  const hash = crypto.createHash('sha256').update(AGENT).digest('hex');
  const recording = file(
    'shop.c1rec',
    shop({ extra: (site, at) => site.request(at(4), `https://collect.example/d?h=${hash}&n=19200`) }),
  );
  const width = await call('find', { recording, text: '1920' });
  assert.match(width.note, /short/);
  assert.deepEqual(
    placesOf(width.requests).map(([, field]) => field),
    ['address res', 'body d (base64).w'],
  );
  const agent = await call('find', { recording, text: AGENT, kind: 'requests' });
  assert.deepEqual(placesOf(agent.requests).at(-1), ['sent', 'address h', 'as SHA-256']);
});

test('lists are cut and say so, and the same thing done again is one row', async (t) => {
  const { call, file } = desk(t);
  const site = new Site();
  const at = site.script('https://cdn.example/a.js', 'one\ntwo');
  site.script('https://cdn.example/b.js', 'x marker x marker');
  site.script('https://cdn.example/c.js', 'x marker x marker');
  for (let n = 0; n < 5; n++) site.message(at(1), `marker ${n}`);
  for (let n = 0; n < 3; n++) site.request(at(2), `https://t.example/${n}?a=marker`);
  const found = await call('find', { recording: file('a.c1rec', site.end()), text: 'marker', limit: 2 });
  assert.deepEqual([found.requests.total, found.requests.items.length, found.requests.left_out], [3, 2, 1]);
  assert.deepEqual([found.code.total, found.code.items[0].count, found.code.items[0].copies], [1, 2, 1]);
  const sent = found.messages.items.find((m) => m.what.startsWith('sent'));
  assert.equal(sent.times, 5);
  assert.ok(sent.last_event > sent.event);
});

test('bytes are looked through too: WASM modules, buffers and cut answers', async (t) => {
  const { call, file } = desk(t);
  const module = Buffer.concat([Buffer.from([0, 97, 115, 109, 1, 0, 0, 0, 255]), Buffer.from('wide words', 'utf16le')]);
  const site = new Site();
  const at = site.script('https://cdn.example/a.js', 'x');
  site.script('https://cdn.example/a.wasm', module, { type: 2 });
  site.read(at(1), 'Crypto', 'getRandomValues', Buffer.from('\u0001\u0002 wide words \u00ff', 'latin1'), {
    kind: 'object Uint8Array, first part of 9000 bytes',
  });
  const found = await call('find', { recording: file('a.c1rec', site.end()), text: 'wide words' });
  assert.equal(found.code.items[0].places[0].offset, 9);
  assert.deepEqual(placesOf(found.readings), [['value', 'inside bytes']]);
  assert.match(found.not_searched.join(), /1 long values of which only the first part/);
});

test('a position is counted the way the engine counts it', () => {
  const text = 'ab\r\ncd\u2028ef\ngh';
  for (const start of [{}, { line: 4, column: 7 }]) {
    for (let at = 0; at < text.length; at++) {
      if (text[at] === '\n' && text[at - 1] === '\r') continue;
      const skip = { line: start.line, col: start.column };
      assert.equal(offsetOf(text, positionOf(text, at, start), skip), at, `${at}`);
    }
  }
});

test('what a page wrote stays marked, and cookies stay hidden from an agent that may not see them', async (t) => {
  const { call, file } = desk(t, { typed: true, mask: true });
  const recording = file('shop.c1rec', shop({ words: CANARY }));
  const answers = [];
  for (const text of [CANARY, 'example', 'e']) answers.push(await call('find', { recording, text, limit: 100 }));
  assert.ok(Object.keys(answers[0]).includes('code') && answers[0].messages.total === 2);
  for (const a of answers) {
    assert.deepEqual(
      outside(a).filter((s) => s.includes(CANARY)),
      [],
    );
    assert.deepEqual(unknownFields(a), []);
  }
  const { requests, cookies } = await call('find', { recording, text: SESSION });
  const near = [...requests.items, ...cookies.items]
    .flatMap((r) => r.found_in)
    .filter((f) => f.field?.text === 'cookie' || f.where === 'value');
  assert.equal(near.length, 2);
  for (const n of near) assert.match(n.near.text, /^<hidden/);
  assert.equal((await call('find', { recording, text: HOME })).pages, undefined);
});

// Found by the verifier: every one of these is an ordinary way to send a value, and the search says nothing was found.
const PACKED = {
  'gzip in base64': (text) => zlib.gzipSync(text).toString('base64'),
  hex: (text) => Buffer.from(text).toString('hex'),
  'gzip in gzip': (text) => zlib.gzipSync(zlib.gzipSync(text)),
  'base64 between other text': (text) => `v1.${Buffer.from(text).toString('base64')}.end`,
  'a list of bytes': (text) => JSON.stringify({ d: [...Buffer.from(text)] }),
  'a part of a JWT': (text) => `e30.${Buffer.from(JSON.stringify({ v: text })).toString('base64url')}.c2ln`,
  'a data address': (text) => `data:text/plain;base64,${Buffer.from(text).toString('base64')}`,
  'a digest in base64': (text) => crypto.createHash('sha256').update(text).digest('base64'),
  'base64 in a multipart form': (text) =>
    `--x\r\nContent-Disposition: form-data; name="d"\r\n\r\n${Buffer.from(text).toString('base64')}\r\n--x--\r\n`,
};
for (const [name, pack] of Object.entries(PACKED)) {
  test(`a value is found in ${name}`, async (t) => {
    const { call, file } = desk(t);
    const value = 'only-in-this-body-71';
    const extra = (site, at) => site.request(at(4), 'https://collect.example/packed', { body: pack(value) });
    const found = await call('find', { recording: file('shop.c1rec', shop({ extra })), text: value });
    assert.equal(found.total, 1);
  });
}

// Two and more layers, and not only in what was sent.
const VALUE = 'only-in-this-body-71';
const b64 = (value) => Buffer.from(value).toString('base64');
const DEEPER = {
  'gzip in base64 in JSON in an address': encodeURIComponent(
    JSON.stringify({ d: PACKED['gzip in base64'](JSON.stringify({ v: VALUE })) }),
  ),
  'hex in base64': b64(PACKED.hex(VALUE)),
  'a JWT in a form': `kind=1&token=${PACKED['a part of a JWT'](VALUE)}`,
  'deflate in hex': zlib.deflateSync(JSON.stringify([VALUE])).toString('hex'),
};
for (const [name, packed] of Object.entries(DEEPER)) {
  test(`a value is found in ${name}, wherever it stands`, async (t) => {
    const { call, file } = desk(t);
    const extra = (site, at) => {
      site.request(at(4), 'https://collect.example/packed', { body: packed });
      site.request(at(4), 'https://collect.example/given', { answer: packed });
      site.message(at(4), packed);
      site.read(at(3), 'Window', 'btoa', packed, { args: [{ value: packed, kind: 'string' }] });
    };
    const found = await call('find', { recording: file('shop.c1rec', shop({ extra })), text: VALUE });
    assert.equal(found.requests.total, 2);
    assert.deepEqual(found.requests.items.map((r) => r.found_in[0].where).toSorted(), ['answer', 'sent']);
    assert.equal(found.readings.total, 1);
    assert.equal(found.messages.total, 2);
    assert.equal(found.not_proven, undefined);
  });
}

test('an answer of nothing says what was looked for, and what could not be opened', async (t) => {
  const { call, file } = desk(t, { typed: true });
  const locked = crypto.createHash('sha512').update('a').digest();
  const extra = (site, at) => {
    site.request(at(4), 'https://collect.example/locked', {
      body: JSON.stringify({ kind: 1, sealed: locked.toString('base64') }),
    });
    site.request(at(4), 'https://collect.example/bytes', { body: locked, answer: locked });
    site.request(at(4), 'https://collect.example/list', { body: JSON.stringify({ list: [...locked] }) });
  };
  const found = await call('find', { recording: file('shop.c1rec', shop({ extra })), text: 'never-was-there' });
  assert.equal(found.total, 0);
  for (const word of ['base64', 'hex', 'JWT', 'gzip', 'SHA-256']) assert.ok(found.looked_for.includes(word), word);
  assert.match(found.not_proven, /does not mean it is not there/);
  const rows = found.could_not_open.items.map(({ where, holds, data }) => [where, holds, data?.field]);
  assert.deepEqual(rows, [
    ['sent', 'letters in an unknown packing', 'body sealed'],
    ['sent', 'bytes', undefined],
    ['answer', 'bytes', undefined],
    ['sent', 'numbers that can be bytes', 'body list'],
  ]);
  assert.deepEqual(unknownFields(found), []);
  assert.deepEqual(
    outside(found).filter((s) => s.includes('sealed')),
    [],
  );
  // Where everything could be read, nothing is said to be closed.
  const plain = await call('find', { recording: file('plain.c1rec', shop()), text: 'never-was-there' });
  assert.equal(plain.could_not_open, undefined);
  assert.ok(plain.not_proven);
});
