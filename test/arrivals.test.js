import assert from 'node:assert/strict';
import test from 'node:test';
import { arrivals } from './arrivals.js';

test('what came is returned, and a failure says what came when', async () => {
  const items = ['first'];
  setTimeout(() => items.push('second'), 30);
  const find = (name) => () => items.find((item) => item === name);
  const count = () => items.length;
  const both = await arrivals({ a: find('first'), b: find('second') }, count, { every: 5 });
  assert.deepEqual(both, { a: 'first', b: 'second' });
  await assert.rejects(
    arrivals({ a: find('first'), c: find('third') }, count, { every: 5, limit: 20 }),
    /^Error: Not everything came in 0\.\d s\na: 0\.0 s\nc: NOT THERE\nitems: 2 at 0\.0 s$/,
  );
});
