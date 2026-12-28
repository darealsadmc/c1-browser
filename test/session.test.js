import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import zlib from 'node:zlib';
import { Buffer as Ours, crc32, unpackLater } from '../interface/platform.js';
import { interfaceFiles } from '../scripts/interface.js';
import { Session } from '../src/session.js';

const recording = fs.readFileSync(path.join(import.meta.dirname, 'data/full.c1rec'));
const read = piece => {
  const session = new Session();
  for (let i = 0; i < recording.length; i += piece) session.feed(new Uint8Array(recording.subarray(i, i + piece)));
  return session;
};

test('a session is the same however its bytes arrive', () => {
  const whole = read(recording.length);
  const pieces = read(1000);
  assert.ok(whole.items.length > 0);
  assert.deepEqual(pieces.items, whole.items);
  assert.deepEqual([...pieces.pages], [...whole.pages]);
  assert.deepEqual(whole.items.map(i => i.id), whole.items.map((_, i) => i + 1));
});

test('the code beside an event is the place it came from', () => {
  const session = read(recording.length);
  const script = session.scripts.find(s => typeof s.source === 'string' && s.source.length > 20);
  const code = session.code({ script: script.id, line: script.line || 1, column: 6, range: [2, 15] });
  assert.equal(code.exact, true);
  assert.equal(code.before + code.text, script.source.slice(0, 15));
  assert.equal(script.source.indexOf(code.text.slice(code.at)), code.at + 2);
  assert.match(session.code({ script: 1e6, line: 1, column: 1 }).error, /not recorded/);
});

test('the browser reads bytes as Node does', async () => {
  const some = Uint8Array.from({ length: 300 }, (_, i) => i * 7);
  const [a, b] = [Ours.from(some), Buffer.from(some)];
  for (const name of ['utf8', 'latin1', 'utf16le', 'hex', 'base64']) assert.equal(a.toString(name), b.toString(name), name);
  assert.equal(a.subarray(3, 90).readUInt32LE(5), b.subarray(3, 90).readUInt32LE(5));
  assert.equal(a.readBigUInt64LE(9), b.readBigUInt64LE(9));
  assert.equal(a.readDoubleLE(17), b.readDoubleLE(17));
  assert.equal(crc32(some), zlib.crc32(some));
  assert.ok(Ours.concat([a, a]).subarray(300).equals(a));
  assert.deepEqual([...await unpackLater('gzip', zlib.gzipSync(some))], [...some]);
  assert.equal(await unpackLater('unheard-of', some), null);
});

test('the C1 page is complete, and what a site wrote can never become HTML', () => {
  const files = interfaceFiles();
  for (const [name, from] of files) {
    assert.ok(fs.existsSync(from), name);
    const text = fs.readFileSync(from, 'utf8');
    assert.doesNotMatch(text, /innerHTML|outerHTML|insertAdjacentHTML|document\.write|\beval\(|from 'node:/, name);
    assert.match(name, /^[\w-]+\.\w+$/, 'the browser only serves plain names');
  }
  assert.ok(files.get('platform.js').includes('interface'));
});
