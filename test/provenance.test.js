// What the card about a value says, for made-up answers of the VM worker.
import assert from 'node:assert/strict';
import test from 'node:test';
import { chainOf } from '../interface/value-chain.js';

const made = (n) =>
  Array.from({ length: n }, (_, k) => ({ step: n - k, name: `r${n - k}`, formula: 'a + b', value: 1 }));

test('readings come first, a repeated constant once, and one that only picked is left out', () => {
  const ends = [
    { kind: 'constant', value: '7', step: 1 },
    { kind: 'constant', value: '7', step: 4 },
    { kind: 'constant', value: '3', step: 2, how: 'choice' },
    { kind: 'reading', name: 'Screen.width', value: '1920', step: 9 },
  ];
  const { begins, more } = chainOf({ ends, made: [], all: { made: 0 } });
  assert.deepEqual(begins.map((e) => e.value), ['1920', '7']); // prettier-ignore
  assert.equal(more, 0);
});

test('operations stand in the order they ran, and a long way is cut in the middle', () => {
  const short = chainOf({ made: made(3), all: { made: 3 } });
  assert.deepEqual([short.steps.map((m) => m.step), short.left], [[1, 2, 3], 0]);
  const long = chainOf({ made: made(40), all: { made: 40 } });
  assert.deepEqual(long.steps.map((m) => m.step), [1, 2, 3, 4, 5, 6, 7, 34, 35, 36, 37, 38, 39, 40]); // prettier-ignore
  assert.deepEqual([long.gap, long.left], [7, 26]);
});

test('without the first operations only the last ones are shown, and the rest stands before them', () => {
  const { steps, gap, left } = chainOf({ made: made(40), all: { made: 200 } });
  assert.deepEqual([steps.length, steps[0].step, gap, left], [14, 27, 0, 186]);
  assert.equal(chainOf({ made: made(3), all: { made: 3 }, isCut: true }).gap, 0);
});
