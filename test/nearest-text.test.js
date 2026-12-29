// What a script handed out instead of the text that a request sent.
import assert from 'node:assert/strict';
import test from 'node:test';
import { Nearest } from '../src/nearest-text.js';
import { findSent } from '../src/payload.js';
import { run, skip } from './hook.js';

const nearest = (sent, ...handed) => {
  const near = new Nearest(sent);
  for (const text of handed) near.take(text, 'fetch');
  return near.found;
};
const b64 = (value) => Buffer.from(JSON.stringify(value)).toString('base64');

test('the text with the same fields is named, and which of them have another value', () => {
  const sent = JSON.stringify({ v: 3, time: 1700000000000, d: b64({ screen: [1920, 1080], seed: 0.5 }) });
  const again = JSON.stringify({ v: 3, time: 1700000000009, d: b64({ screen: [1920, 1080], seed: 0.7 }) });
  const near = nearest(sent, '{"x":1,"y":2}', JSON.stringify({ v: 1, time: 1, e: 'something else entirely' }), again);
  assert.deepEqual(near, {
    to: 'fetch',
    fields: 5,
    common: 5,
    equal: 3,
    other: ['time', 'd (base64).seed'],
    missing: [],
  });
});

test('what shares nothing, or only a little, is not named', () => {
  assert.equal(nearest('{"a":1,"b":2,"c":3,"d":4,"e":5}', '{"a":1,"b":2,"x":3,"y":4,"z":5}'), undefined);
  assert.equal(nearest('no fields in this text', 'no fields in that text'), undefined);
  assert.equal(nearest(undefined, '{"a":1,"b":2}'), undefined);
  assert.equal(nearest(Buffer.from('a=1&b=2&c=3'), 'a=1&b=9&c=3').other.join(), 'b', 'bytes and forms as well');
});

test('a real trace: the replay read another time than the page did', { skip }, async () => {
  const { recording } = await run('Symbol.for(JSON.stringify({ kind: "ping", at: Date.now() }))', true, undefined, [
    '--steps',
  ]);
  const { handed, near } = findSent(recording.records, (text) => text === 'x', { sent: '{"kind":"ping","at":17}' });
  assert.equal(handed, undefined);
  assert.deepEqual([near.to, near.equal, near.other], ['Symbol.for', 1, ['at']]);
});
