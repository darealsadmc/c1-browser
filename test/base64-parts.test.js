// Which reading is in which byte after base64. A letter holds bits of two bytes, a byte only its own.
import assert from 'node:assert/strict';
import test from 'node:test';
import { NOTHING_FROM, fromBase64, join, plain, toBase64 } from '../src/text-parts.js';

const of = (name) => new Map([[name, 'value']]);
const unite = (a, b) => {
  const all = new Map(a);
  for (const [name, how] of b) if (all.get(name) !== 'value') all.set(name, how);
  return a === b ? a : all;
};
// 'ab<800>cd' has the reading w in 800 only.
const read = (text) => {
  const from = [];
  const plainText = text.replace(/<(\w+)>/g, '$1');
  let inside = false;
  for (const char of text)
    if (char === '<' || char === '>') inside = char === '<';
    else from.push(inside ? of('w') : NOTHING_FROM);
  return { text: plainText, from };
};
const shown = ({ from }) => from.map((set) => (set.size ? set.get('w')[0] : '-')).join('');

test('btoa: a letter has what its bits have', () => {
  const coded = toBase64(read('ab<800>cd'), unite);
  assert.equal(coded.text, btoa('ab800cd'));
  // a|ab|b8|8, 0|00|0c|c, d|d
  assert.equal(shown(coded), '--vvvvv-----');
});

test('atob of it gives each byte its own reading, at every place in a group', () => {
  for (const before of ['', 'a', 'ab', 'abc'])
    for (const after of ['', 'c', 'cd', 'cde']) {
      const back = fromBase64(toBase64(read(`${before}<800>${after}`), unite), unite);
      assert.equal(back.text, `${before}800${after}`);
      assert.equal(shown(back), `${'-'.repeat(before.length)}vvv${'-'.repeat(after.length)}`);
    }
  assert.equal(shown(fromBase64(toBase64(read('<8>-<0>'), unite), unite)), 'v-v', 'a constant between two');
});

test('letters that share their sources are as certain as others', () => {
  for (const before of ['', 'a', 'ab']) {
    const { text, from } = read(`${before}<8000>c`);
    const one = of('w'); // As a text has it that is one reading
    const back = fromBase64(toBase64({ text, from: from.map((set) => (set.size ? one : set)) }, unite), unite);
    assert.equal(shown(back), `${'-'.repeat(before.length)}vvvv-`);
  }
});

test('a letter says nothing of the bits that it had in a text before', () => {
  // Coded twice and cut in another place. The third byte can hold bits of the letter that was made of
  // the 8, and was called untouched.
  const twice = toBase64(toBase64(read('x<8>'), unite), unite);
  const moved = { text: twice.text.slice(1, 5), from: twice.from.slice(1, 5) };
  assert.equal(shown(fromBase64(moved, unite))[2], 'm');
});

test('letters of which nobody knows which one is of what stay that way', () => {
  const { text, from } = read('<8000>');
  const loose = of('w');
  const coded = toBase64({ text, from: from.map(() => loose) }, unite, (set) => set === loose);
  assert.deepEqual([...new Set(coded.from.slice(0, 5))], [loose]);
});

test('it stays exact in a longer text, as long as the groups stay whole', () => {
  const coded = toBase64(read('ab<800>c'), unite);
  assert.equal(shown(fromBase64(join([plain('YWJj'), coded]), unite)), '-----vvv-');
});

test('letters of which only the sources are known: what is in one of the two only may be in the byte', () => {
  // Made by an encoder of the script, so the letters say nothing about their bits.
  const { text, from } = toBase64(read('ab<800>cd'), unite);
  const own = { text, from: from.map((set) => (set.size ? new Map(set) : set)) };
  assert.equal(shown(fromBase64(own, unite)), '-mvvvm-');
  // A constant between two bytes of one reading: every letter has the reading, and nobody knows of which byte.
  const between = toBase64(read('<8>-<0>'), unite);
  between.from = between.from.map((set) => new Map(set));
  assert.equal(shown(fromBase64(between, unite)), 'vmv');
  // Cut in another place, every letter has another part in the bytes: b8|8|0|00, 0c|c|d|d
  const moved = { text: text.slice(2, 10), from: from.slice(2, 10) };
  assert.equal(shown(fromBase64(moved, unite)), 'vmvv--');
  assert.equal(fromBase64(plain('abcde'), unite), null, 'no base64');
  // Text of a server: one source for all.
  const whole = of('w');
  assert.equal(shown(fromBase64({ text: btoa('hello'), from: Array(8).fill(whole) }, unite, true)), 'vvvvv');
});
