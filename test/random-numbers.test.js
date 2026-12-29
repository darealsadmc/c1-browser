// Whole numbers in a body: which can be the words of a cipher, and which are only what a page measured.
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import test from 'node:test';
import { chanceNumbers } from '../src/random-numbers.js';
import { stateOf } from '../src/unwrap.js';

// The same numbers in every run.
function chance(name) {
  const bytes = crypto.createHash('shake256', { outputLength: 8000 }).update(name).digest();
  let at = 0;
  return () => bytes.readUInt32LE((at++ % 2000) * 4);
}
const listOf = (length, one) => Array.from({ length }, (_, n) => one(n));
const stateOfField = (d) => stateOf(JSON.stringify({ d }));
const inFields = (list) => chanceNumbers(list.map((x, n) => ({ at: `d.${n}`, text: String(x) })));

test('words of a cipher are seen in any number of bits, with and without a sign', () => {
  for (const length of [32, 200, 1000]) {
    const words = listOf(length, chance(`words ${length}`));
    assert.equal(inFields(words)[0]?.bits, 32, `${length} of 32 bits`);
    assert.equal(inFields(words.map((x) => x | 0))[0]?.bits, 32, `${length} with a sign`);
    assert.equal(inFields(words.map((x) => x >>> 16))[0]?.bits, 16, `${length} of 16 bits`);
  }
});

test('what a page measures does not look like that', () => {
  for (const length of [32, 200, 1000]) {
    const next = chance(`measured ${length}`);
    const part = () => next() / 2 ** 32;
    let [time, x] = [1_767_000_000_000, 600];
    const lists = {
      times: listOf(length, () => (time += Math.floor(part() * 90))),
      'times and positions': listOf(length, (n) => (n % 2 ? (time += 16) : Math.round(part() * 1900))),
      'positions of a mouse': listOf(length, () => (x = Math.max(0, Math.round(x + (part() - 0.5) * 80)))),
      'widths of letters': listOf(length, () => Math.round(900 + 60 * (part() + part() - 1))),
      pauses: listOf(length, () => Math.round(-Math.log(part()) * 300)),
      'one number': listOf(length, () => 70_000),
      'parts of one': listOf(length, part),
    };
    for (const [name, list] of Object.entries(lists)) assert.deepEqual(inFields(list), [], `${length} ${name}`);
  }
});

test('a body with such words is not called readable, however they are written', () => {
  const words = listOf(200, chance('body'));
  const pairs = listOf(100, (n) => words.slice(2 * n, 2 * n + 2));
  const next = chance('long');
  const forms = {
    list: words,
    'as JSON writes a typed array': { ...words },
    'behind a version and a time': [3, 1_767_000_000_000, ...words],
    'in pairs': pairs,
    'in objects': pairs.map(([a, b]) => ({ a, b })),
    'as texts': words.map(String),
    'with a null between': words.flatMap((x, n) => (n % 8 ? [x] : [x, null])),
    'of 64 bits, as texts': listOf(200, () => String((BigInt(next()) << 32n) | BigInt(next()))),
  };
  for (const [name, d] of Object.entries(forms)) assert.equal(stateOfField(d).state, 'undecided', name);
  assert.equal(stateOf(JSON.stringify(words)).state, 'undecided', 'as the whole body');
  assert.deepEqual(stateOfField(words).undecided, [{ at: 'd.*', numbers: 200, bits: 32, is: 'numbers' }]);
  assert.equal(stateOfField(listOf(200, (n) => 1_767_000_000_000 + n * 137)).state, 'readable');
});

test('a body is not called readable when only its beginning was looked at', () => {
  const packed = crypto.createHash('shake256', { outputLength: 300 }).update('late').digest('base64');
  const behind = (count) => stateOf(JSON.stringify({ names: Array(count).fill('screen width'), packed }));
  assert.equal(behind(6000).state, 'unknown');
  const { state, undecided } = behind(100_001);
  assert.equal(state, 'undecided');
  assert.deepEqual(undecided, [{ at: '', is: 'cut', looked_at: 100_000 }]);
});
