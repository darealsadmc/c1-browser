// The core writes numbers as V8 does, to the last digit: a page can hash such a text, and then one digit is enough to
// give something else.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { answersOf, skip } from './built-core.js';

const COUNT = Number(process.env.C1_COUNT ?? 200_000);
// Always the same numbers below 1, each with 53 bits
function randomFrom(seed) {
  let state = seed;
  const next = () => (state = (Math.imul(state, 1664525) + 1013904223) >>> 0) >>> 5;
  return () => (next() * 2 ** 26 + (next() >>> 1)) / 2 ** 53;
}
const view = new DataView(new ArrayBuffer(8));
function bitsOf(x) {
  view.setFloat64(0, x);
  return view.getBigUint64(0).toString(16).padStart(16, '0');
}
function wrongOf(numbers) {
  const [texts] = answersOf('number-texts', [numbers.map(bitsOf)]);
  assert.equal(texts.length, numbers.length);
  return numbers.flatMap((x, n) => (texts[n] === String(x) ? [] : [`${bitsOf(x)}: ${texts[n]}, V8 ${x}`]));
}

test('numbers halfway between two shortest texts', { skip }, () => {
  const random = randomFrom(7);
  const numbers = [244460905146.203125, -244460905146.203125, 5e-324, 2 ** 53, 2 ** -1074 * 3, 1e21, 1e23, 123e-9];
  // A number with few bits behind the point has an exact text that ends with 5, often just one digit too long.
  for (let n = 0; n < COUNT; n++) {
    const behind = 1 + (n % 30);
    numbers.push((Math.floor(random() * 2 ** 53) * (n % 2 ? 1 : 2 ** -(n % 20))) / 2 ** behind);
  }
  const few = [];
  for (let n = 0; n < COUNT; n++) few.push(Math.floor(random() * 2 ** 53) / 2 ** (1 + (n % 12)));
  assert.deepEqual(wrongOf([...numbers, ...few]).slice(0, 5), []);
});
test('numbers of every size', { skip }, () => {
  const random = randomFrom(8);
  const numbers = [];
  for (let n = 0; n < COUNT; n++) {
    view.setUint32(0, random() * 2 ** 32);
    view.setUint32(4, random() * 2 ** 32);
    numbers.push(view.getFloat64(0), random(), Math.floor(random() * 2 ** 32));
  }
  assert.deepEqual(wrongOf(numbers.filter(Number.isFinite)).slice(0, 5), []);
});
