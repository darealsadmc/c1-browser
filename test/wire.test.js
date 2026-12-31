import assert from 'node:assert/strict';
import test from 'node:test';
import zlib from 'node:zlib';
import { Wire } from '../src/wire.js';

const rec = (kind, task, fields) => ({ kind: `Network${kind}`, time: 1, fields: { task, ...fields } });
const load = (task, parts, { encoding, total } = {}) => {
  let offset = 0;
  return [
    rec('Request', task, { url: `http://a/${task}`, process: 5, request: `id${task}` }),
    rec('Request', task, { method: 'GET', headers: 'Host: a\nX: b: c\n' }),
    rec('Response', task, { result: 200, flags: 0, headers: 'T: 1\nSet-Cookie: a=1\nSet-Cookie: b=2\n' }),
    ...(encoding ? [rec('Response', task, { encoding })] : []),
    ...parts.map((p) => {
      const r = rec('Data', task, { flags: 0, offset, value: Buffer.from(p) });
      offset += p.length;
      return r;
    }),
    rec('End', task, { result: 0, total: total ?? offset, count: 0 }),
  ];
};

test('requests that run at the same time are told apart, and repeated headers stay', () => {
  const a = load(1, ['on', 'e']),
    b = load(2, ['two']),
    mixed = a.flatMap((r, i) => [r, ...(b[i] ? [b[i]] : [])]);
  const got = new Wire().feed(mixed);
  assert.deepEqual(got.map((r) => [r.id, r.body.bytes.toString(), r.body.whole]).sort(), [
    ['id1', 'one', true],
    ['id2', 'two', true],
  ]);
  assert.deepEqual(got[0].hops[0].sent, [
    ['Host', 'a'],
    ['X', 'b: c'],
  ]);
  assert.equal(got[0].hops[0].got.length, 3);
});

test('a lost part is never passed off as a whole body', () => {
  const middle = load(1, ['aa', 'bb', 'cc']);
  middle.splice(4, 1);
  assert.equal(new Wire().feed(middle)[0].body.whole, false);
  const last = load(1, ['aa', 'bb', 'cc']);
  last.splice(5, 1);
  assert.equal(new Wire().feed(last)[0].body.whole, false);
  const w = new Wire();
  assert.equal(w.feed(load(1, ['aa']).slice(0, -1)).length, 0);
  assert.equal(w.rest()[0].body.whole, false);
});

test('packed bodies are unpacked, or say that they are still packed', () => {
  const text = 'hello '.repeat(500),
    pack = { gzip: zlib.gzipSync, deflate: zlib.deflateSync, br: zlib.brotliCompressSync, zstd: zlib.zstdCompressSync };
  for (const [encoding, f] of Object.entries(pack)) {
    const [r] = new Wire().feed(load(1, [f(text)], { encoding }));
    assert.equal(r.body.bytes.toString(), text, encoding);
    assert.equal(r.body.packed, undefined);
  }
  const bytes = zlib.gzipSync(text),
    [cut] = new Wire().feed(load(1, [bytes], { encoding: 'gzip', total: bytes.length + 9 }));
  assert.equal(cut.body.packed, 'gzip');
  assert.deepEqual(cut.body.bytes, bytes);
  assert.equal(new Wire().feed(load(1, ['x'], { encoding: 'odd' }))[0].body.packed, 'odd');
});

test('a redirect is a hop of the same request, and an upload is kept apart from the answer', () => {
  const [r] = new Wire().feed([
    rec('Request', 1, { url: 'http://a/', process: 0 }),
    rec('Data', 1, { flags: 1, offset: 0, value: Buffer.from('up') }),
    rec('Request', 1, { method: 'POST', headers: '' }),
    rec('Response', 1, { result: 302, flags: 0, headers: 'Location: /b\n' }),
    rec('Request', 1, { url: 'http://a/b', process: 0 }),
    rec('Response', 1, { result: 200, flags: 1, headers: '' }),
    rec('Data', 1, { flags: 0, offset: 0, value: Buffer.from('down') }),
    rec('End', 1, { result: 0, total: 4, count: 2 }),
  ]);
  assert.deepEqual(
    r.hops.map((h) => [h.url, h.status, h.cached]),
    [
      ['http://a/', 302, false],
      ['http://a/b', 200, true],
    ],
  );
  assert.equal(r.upload.bytes.toString(), 'up');
  assert.equal(r.body.bytes.toString(), 'down');
});

test('a body goes to every hop of a redirect that keeps the method, and to no other', () => {
  const hop = (method, status) => [
    rec('Request', 1, { url: `http://a/${status}`, process: 0 }),
    rec('Request', 1, { method, headers: '' }),
    rec('Response', 1, { result: status, flags: 0, headers: '' }),
  ];
  const up = rec('Data', 1, { flags: 1, offset: 0, value: Buffer.from('up') });
  const end = rec('End', 1, { result: 0, total: 0, count: 2 });
  const uploads = (...hops) => new Wire().feed([up, ...hops.flat(), end])[0].hops.map((h) => h.uploads);
  assert.deepEqual(uploads(hop('POST', 307), hop('POST', 200)), [true, true]);
  assert.deepEqual(uploads(hop('POST', 302), hop('GET', 200)), [true, false]);
  assert.deepEqual(uploads(hop('PUT', 302), hop('PUT', 303), hop('GET', 200)), [true, true, false]);
  assert.deepEqual(uploads(hop('POST', 307), hop(undefined, 200)), [true, false], 'a lost record is no promise');
});

const socket = (offset, type, flags, text) => ({
  kind: 'SocketData',
  time: 1,
  fields: { task: 1, type, flags, offset, value: Buffer.from(text) },
});
const talk = (middle) =>
  new Wire().feed([
    rec('Request', 1, { url: 'ws://a/', process: 5 }),
    ...middle,
    rec('End', 1, { result: 0, total: 6, count: 2, flags: 1000, reason: Buffer.from('bye') }),
  ])[0];

test('a WebSocket is one request with whole messages in both directions', () => {
  const r = talk([socket(0, 1, 3, 'hi'), socket(0, 1, 0, 'he'), socket(2, 0, 2, 'llo'), socket(5, 2, 2, 'x')]);
  assert.deepEqual(
    r.socket.messages.map((m) => [m.sent, m.opcode, m.bytes.toString(), m.whole]),
    [
      [true, 1, 'hi', true],
      [false, 1, 'hello', true],
      [false, 2, 'x', true],
    ],
  );
  assert.deepEqual([r.socket.whole, r.socket.closed], [true, { code: 1000, reason: 'bye' }]);
});

test('a lost piece of a WebSocket message is never passed off as a whole message', () => {
  const cut = talk([socket(0, 1, 3, 'hi'), socket(2, 0, 2, 'llo'), socket(5, 2, 2, 'x')]);
  assert.equal(cut.socket.whole, false);
  assert.deepEqual(
    cut.socket.messages.map((m) => m.whole),
    [true, false, true],
  );
  assert.equal(talk([socket(0, 1, 3, 'hi')]).socket.whole, false, 'the end says that more was received');
});

test('WebTransport streams that run side by side are told apart, and one may stay open until the end', () => {
  const on = (channel, offset, flags, text) => ({
    ...socket(offset, 2, flags, text),
    fields: { ...socket(offset, 2, flags, text).fields, channel },
  });
  const [r] = new Wire().feed([
    rec('Request', 1, { url: 'https://a/', method: 'WebTransport' }),
    on(0, 0, 1, 'he'),
    on(4, 2, 1, 'x'),
    on(0, 3, 1, 'llo'),
    on(0, 6, 3, ''),
    socket(6, 2, 3, 'datagram'),
    rec('End', 1, { result: 0, total: 0, count: 14, flags: 0, reason: Buffer.from('') }),
  ]);
  assert.equal(r.method, 'WebTransport');
  assert.deepEqual(
    r.socket.messages.map((m) => [m.stream, m.bytes.toString(), m.whole]),
    [
      [0, 'hello', true],
      [undefined, 'datagram', true],
      [4, 'x', true],
    ],
  );
  assert.equal(r.socket.whole, true);
});
