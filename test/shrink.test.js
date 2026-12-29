// Leaving parts out until the smallest example is left, with examples whose smallest one is known.
import assert from 'node:assert/strict';
import test from 'node:test';
import { shrink } from '../src/shrink.js';

const numbers = (n) => Array.from({ length: n }, (_, i) => i);
const holds = (...wanted) => async (list) => wanted.every((w) => list.includes(w)); // prettier-ignore

test('only the parts that are needed are left, in their order', async () => {
  for (const wanted of [[], [0], [99], [3, 4], [0, 50, 99], [10, 11, 12, 70]]) {
    const { parts, isSmallest, tried } = await shrink(numbers(100), holds(...wanted));
    assert.deepEqual(parts, wanted);
    assert.equal(isSmallest, true);
    assert.ok(tried < 150, `${tried} tries for ${wanted}`);
  }
  assert.deepEqual(await shrink([], async () => true), { parts: [], tried: 1, isSmallest: true });
  assert.deepEqual((await shrink(['b', 'a', 'b'], async (l) => l.filter((x) => x === 'b').length > 1)).parts, ['b', 'b']); // prettier-ignore
});

test('when it is over, no single part can be left out, also if parts hang on each other', async () => {
  // Any even number of parts will do, as long as 5 is there: one part alone can never be left out.
  const still = async (list) => list.includes(5) && list.length % 2 === 0;
  const { parts, isSmallest } = await shrink(numbers(40), still);
  assert.equal(isSmallest, true);
  assert.ok(await still(parts));
  for (const n of parts.keys()) assert.equal(await still(parts.filter((_, k) => k !== n)), false);
});

test('the same list is never asked about twice, and the count is kept', async () => {
  const asked = [];
  const still = async (list) => {
    asked.push(list.join());
    return list.includes(7) && list.includes(23);
  };
  const { tried } = await shrink(numbers(30), still);
  assert.equal(asked.length, tried);
  assert.equal(new Set(asked).size, asked.length);

  const few = await shrink(numbers(1000), holds(1, 500, 998), { tries: 20 });
  assert.deepEqual([few.tried, few.isSmallest], [20, false]);
  assert.ok(few.parts.length < 1000 && [1, 500, 998].every((n) => few.parts.includes(n)), 'what is left still does it');
  assert.equal((await shrink([1, 2], holds(1), { tries: 0 })).isSmallest, false);
});

test('what does not happen at all cannot be shrunk, and an error of the caller is not hidden', async () => {
  await assert.rejects(
    shrink([1, 2], async () => false),
    /nothing to shrink/,
  );
  const broken = async (list) => {
    if (list.length < 2) throw new Error('mine');
    return true;
  };
  await assert.rejects(shrink([1, 2, 3], broken), /mine/);
});
