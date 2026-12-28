import assert from 'node:assert/strict';
import test from 'node:test';
import zlib from 'node:zlib';
import { Wire } from '../src/wire.js';

const rec = (kind, task, fields) => ({ kind: `Network${kind}`, time: 1, fields: { task, ...fields } });
const load = (task, parts, { encoding, total } = {}) => { let offset = 0; return [
  rec('Request', task, { url: `http://a/${task}`, process: 5, request: `id${task}` }), rec('Request', task, { method: 'GET', headers: 'Host: a\nX: b: c\n' }), rec('Response', task, { result: 200, flags: 0, headers: 'T: 1\nSet-Cookie: a=1\nSet-Cookie: b=2\n' }),
  ...(encoding ? [rec('Response', task, { encoding })] : []), ...parts.map(p => { const r = rec('Data', task, { flags: 0, offset, value: Buffer.from(p) }); offset += p.length; return r; }), rec('End', task, { result: 0, total: total ?? offset, count: 0 })]; };

test('requests that run at the same time are told apart, and repeated headers stay', () => {
  const a = load(1, ['on', 'e']), b = load(2, ['two']), mixed = a.flatMap((r, i) => [r, ...(b[i] ? [b[i]] : [])]);
  const got = new Wire().feed(mixed); assert.deepEqual(got.map(r => [r.id, r.body.bytes.toString(), r.body.whole]).sort(), [['id1', 'one', true], ['id2', 'two', true]]);
  assert.deepEqual(got[0].hops[0].sent, [['Host', 'a'], ['X', 'b: c']]); assert.equal(got[0].hops[0].got.length, 3);
});

test('a lost part is never passed off as a whole body', () => {
  const middle = load(1, ['aa', 'bb', 'cc']); middle.splice(4, 1); assert.equal(new Wire().feed(middle)[0].body.whole, false);
  const last = load(1, ['aa', 'bb', 'cc']); last.splice(5, 1); assert.equal(new Wire().feed(last)[0].body.whole, false);
  const w = new Wire(); assert.equal(w.feed(load(1, ['aa']).slice(0, -1)).length, 0); assert.equal(w.rest()[0].body.whole, false);
});

test('packed bodies are unpacked, or say that they are still packed', () => {
  const text = 'hello '.repeat(500), pack = { gzip: zlib.gzipSync, deflate: zlib.deflateSync, br: zlib.brotliCompressSync, zstd: zlib.zstdCompressSync };
  for (const [encoding, f] of Object.entries(pack)) { const [r] = new Wire().feed(load(1, [f(text)], { encoding })); assert.equal(r.body.bytes.toString(), text, encoding); assert.equal(r.body.packed, undefined); }
  const bytes = zlib.gzipSync(text), [cut] = new Wire().feed(load(1, [bytes], { encoding: 'gzip', total: bytes.length + 9 })); assert.equal(cut.body.packed, 'gzip'); assert.deepEqual(cut.body.bytes, bytes);
  assert.equal(new Wire().feed(load(1, ['x'], { encoding: 'odd' }))[0].body.packed, 'odd');
});

test('a redirect is a hop of the same request, and an upload is kept apart from the answer', () => {
  const [r] = new Wire().feed([rec('Request', 1, { url: 'http://a/', process: 0 }), rec('Data', 1, { flags: 1, offset: 0, value: Buffer.from('up') }), rec('Request', 1, { method: 'POST', headers: '' }), rec('Response', 1, { result: 302, flags: 0, headers: 'Location: /b\n' }),
    rec('Request', 1, { url: 'http://a/b', process: 0 }), rec('Response', 1, { result: 200, flags: 1, headers: '' }), rec('Data', 1, { flags: 0, offset: 0, value: Buffer.from('down') }), rec('End', 1, { result: 0, total: 4, count: 2 })]);
  assert.deepEqual(r.hops.map(h => [h.url, h.status, h.cached]), [['http://a/', 302, false], ['http://a/b', 200, true]]); assert.equal(r.upload.bytes.toString(), 'up'); assert.equal(r.body.bytes.toString(), 'down');
});
