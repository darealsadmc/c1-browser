// Whether a body can be read as it is, and which of its fields cannot.
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import test from 'node:test';
import { readable } from '../src/unwrap.js';

const sealed = crypto.createHash('sha512').update('x').digest('base64'); // Stands for encrypted bytes.
const digest = crypto.createHash('sha256').update('x').digest('hex');

test('a field that nothing opens is closed, a digest and what opens are not', () => {
  const inside = Buffer.from(JSON.stringify({ width: 1920, height: 1080, depth: 24 })).toString('base64');
  const fields = { sealed, digest, inside, name: 'plain' };
  assert.deepEqual(readable(JSON.stringify(fields)), { as: 'JSON', closed: ['sealed'] });
  assert.deepEqual(readable(`a=1&d=${digest}`), { as: 'form', closed: [] });
  assert.equal(readable(sealed), undefined);
});
