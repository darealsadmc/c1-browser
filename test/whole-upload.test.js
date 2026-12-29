// What a request sent is given whole or not at all.
import assert from 'node:assert/strict';
import test from 'node:test';
import { wholeUpload } from '../src/whole-upload.js';

const ask = (upload, item) =>
  wholeUpload({ bodies: new Map(upload ? [[1, { upload }]] : []) }, { id: 1, sent: upload?.length, ...item });
const length = (n) => ({ sentHeaders: [['Content-Length', String(n)]] });

test('a long body comes whole, as text with its byte order mark or as hex', () => {
  const long = Buffer.from(`\ufeff${'ä'.repeat(300_000)}`);
  assert.equal(ask(long).upload.text, long.toString());
  const bytes = Buffer.alloc(20_000, 0xff);
  assert.equal(ask(bytes).upload.hex, bytes.toString('hex'));
  assert.deepEqual(ask(Buffer.alloc(0)), {});
});

test('a body that is not all there is said, with what is missing', () => {
  assert.deepEqual(ask(Buffer.from('abc'), length(10)), { isCut: true, missing: 7 });
  assert.deepEqual(ask(Buffer.from('abc'), { sentCut: true }), { isCut: true, missing: undefined });
  assert.deepEqual(ask(null, { sent: 12 }), { isCut: true, missing: 12 }, 'no longer in memory');
  assert.deepEqual(ask(Buffer.from('abc'), length(3)), { upload: { text: 'abc' } });
});
