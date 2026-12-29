// Lists of numbers in a body: which of them look like the words of a cipher, and which a person can read.
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import test from 'node:test';
import { looksRandom } from '../src/random-numbers.js';
import { stateOf } from '../src/unwrap.js';

// The same numbers in every run.
function chance(name) {
  const bytes = crypto.createHash('shake256', { outputLength: 8000 }).update(name).digest();
  let at = 0;
  return () => bytes.readUInt32LE((at++ % 2000) * 4);
}
const listOf = (length, one) => Array.from({ length }, (_, n) => one(n));
const stateOfField = (d) => stateOf(JSON.stringify({ d })).state;

test('words of a cipher are seen in any number of bits, with and without a sign', () => {
  for (const length of [32, 200, 1000]) {
    const next = chance(`words ${length}`);
    const words = listOf(length, next);
    assert.ok(looksRandom(words), `${length} of 32 bits`);
    assert.ok(looksRandom(words.map((x) => x | 0)), `${length} with a sign`);
    assert.ok(looksRandom(words.map((x) => x >>> 16)), `${length} of 16 bits`);
  }
});

test('what a page measures does not look like that', () => {
  for (const length of [32, 200, 1000]) {
    const next = chance(`measured ${length}`);
    const part = () => next() / 2 ** 32;
    let [time, x] = [1_767_000_000_000, 600];
    const lists = {
      times: listOf(length, () => (time += Math.floor(part() * 90))),
      'positions of a mouse': listOf(length, () => (x = Math.max(0, Math.round(x + (part() - 0.5) * 80)))),
      'widths of letters': listOf(length, () => Math.round(900 + 60 * (part() + part() - 1))),
      pauses: listOf(length, () => Math.round(-Math.log(part()) * 300)),
      'one number': listOf(length, () => 70_000),
      'parts of one': listOf(length, part),
    };
    for (const [name, list] of Object.entries(lists)) assert.ok(!looksRandom(list), `${length} ${name}`);
  }
});

test('a body with such words is not called readable', () => {
  const words = listOf(200, chance('body'));
  assert.equal(stateOfField(words), 'unknown');
  assert.equal(stateOf(JSON.stringify(words)).state, 'unknown', 'as the whole body');
  assert.equal(stateOfField({ ...words }), 'unknown', 'as JSON writes a typed array');
  const next = chance('long');
  const long = listOf(200, () => (BigInt(next()) << 32n) | BigInt(next()));
  assert.equal(stateOf(`{"d":[${long.join()}]}`).state, 'unknown', 'of 64 bits');
  assert.equal(stateOfField(listOf(200, (n) => 1_767_000_000_000 + n * 137)), 'readable');
});

test('a body is not called readable when only its beginning was looked at', () => {
  const packed = crypto.createHash('shake256', { outputLength: 300 }).update('late').digest('base64');
  const behind = (count) => stateOf(JSON.stringify({ names: Array(count).fill('screen width'), packed }));
  assert.equal(behind(6000).state, 'unknown');
  const { state, undecided } = behind(100_001);
  assert.equal(state, 'undecided');
  assert.deepEqual(undecided, [{ at: '', is: 'cut', looked_at: 100_000 }]);
});
