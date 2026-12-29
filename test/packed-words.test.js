// A body that is a list of 32-bit words, as ciphers such as XXTEA give it. Nobody can read that.
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import test from 'node:test';
import { stateOf } from '../src/unwrap.js';

const bytes = crypto.createHash('shake256', { outputLength: 800 }).update('words').digest();
const words = Array.from({ length: 200 }, (_, i) => bytes.readUInt32LE(i * 4));
const stateOfField = (d) => stateOf(JSON.stringify({ d })).state;

test('random bytes in a list, and random words in a text, are not called readable', () => {
  assert.equal(stateOfField([...bytes]), 'unknown');
  assert.equal(stateOfField(words.join()), 'unknown');
});

for (const [name, list] of Object.entries({
  'without a sign': words,
  'with a sign': words.map((x) => x | 0),
  'of 16 bits': words.map((x) => x >>> 16),
}))
  test(`a list of random words ${name} is not called readable`, () => {
    assert.notEqual(stateOfField(list), 'readable');
  });

const pairs = words.flatMap((x, i) => (i % 2 ? [] : [[x, words[i + 1]]]));
for (const [name, list] of Object.entries({
  'behind a time in milliseconds': [1767000000000, ...words],
  'behind a version and a time': [3, 1767000000000, ...words],
  'in pairs': pairs,
  'in objects': pairs.map(([a, b]) => ({ a, b })),
  'as texts': words.map(String),
  'with a null after every eighth': words.flatMap((x, i) => (i % 8 ? [x] : [x, null])),
}))
  test(`random words ${name} are not called readable`, () => {
    assert.notEqual(stateOfField(list), 'readable');
  });

test('a list of times is readable', () => {
  assert.equal(stateOfField(words.map((_, i) => 1767000000000 + i * 137 + (i % 13))), 'readable');
});

// Different numbers for every list, the same in every run.
const some = (seed, of) => crypto.createHash('shake256', { outputLength: of }).update(`list ${seed}`).digest();
const LISTS = 100;
const countOf = (length, make, state) => {
  let n = 0;
  for (let seed = 0; seed < LISTS; seed++) n += stateOfField(make(some(seed, length))) === state;
  return n;
};

for (const length of [32, 64, 200, 1000])
  test(`${length} pauses or steps are not said to look packed, and the bytes of a cipher are`, () => {
    const pauses = (list) => Array.from(list, (b) => 60 + (b % 140));
    const steps = (list) => Array.from(list, (b) => b % 121);
    const both = (list) => Array.from(list, (b) => (b % 61) - 30);
    for (const make of [pauses, steps, both]) assert.equal(countOf(length, make, 'unknown'), 0, make.name);
    const signed = (list) => Array.from(list, (b) => (b << 24) >> 24);
    for (const make of [(list) => [...list], signed]) assert.ok(countOf(length, make, 'unknown') >= LISTS - 1);
  });

test('pauses that lie like those of a person are undecided, with how many there are', () => {
  const pauses = Array.from(bytes.subarray(0, 60), (b, i) => 60 + ((b + bytes[i + 60] + bytes[i + 120]) % 140));
  const { state, undecided } = stateOf(JSON.stringify({ keys: pauses }));
  assert.equal(state, 'undecided');
  assert.deepEqual(undecided, [{ at: 'keys', is: 'numbers', numbers: 60, bits: 8 }]);
});
