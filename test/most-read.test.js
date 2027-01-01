// What a script read most by number: lists and texts that could hold a program.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { traceOf } from '../src/step-traces.js';
import { askedOf } from './analysis.js';
import { skip } from './hook.js';

const LIST = 'const list = Array.from({ length: 40 }, (_, n) => n * 3); let sum = 0;';
/** [what, how often it was read, at how many addresses][] */
function mostRead(records) {
  const each = askedOf(records, 'most read text')
    .split('; ')
    .map((one) => /^(?:.*: )?(?:the|a) (list|text) .* read (\d+) times at (\d+) addresses/s.exec(one));
  return each.filter(Boolean).map(([, what, reads, addresses]) => [what, Number(reads), Number(addresses)]);
}

// { script, most }: what was read, how often and at how many addresses
const KNOWN = {
  'a list': { script: `${LIST} for (let k = 0; k < 200; k++) sum += list[k % 40]; sum`, most: [['list', 200, 40]] },
  'a text by a name that is looked up': {
    script: `const names = ['charCodeAt'], text = 'abcdefghijklmnopqrst'; let sum = 0;
      for (let k = 0; k < 300; k++) sum += text[names[k % 1]](k % 20); sum`,
    most: [['text', 300, 20]],
  },
  'pieces of a text, also with a borrowed function': {
    script: `const text = 'abcdefghijklmnopqrst', { slice, charCodeAt } = ''; let out = 0;
      for (let k = 0; k < 100; k++) {
        out += text.slice(k % 20, (k % 20) + 2).length + slice.call(text, k % 20, (k % 20) + 2).length;
        out += charCodeAt.call(text, k % 20) + text.charAt(k % 20).length + text.at().length;
      } out`,
    most: [['text', 500, 20]],
  },
  'a text whose first letter is only read without a number': {
    script: `const text = 'abcdefghijklmnopqrst'; let out = 0;
      for (let k = 0; k < 120; k++) out += text.at().length + text[1 + (k % 12)].length; out`,
    most: [['text', 240, 13]],
  },
  'a list with a getter': {
    script: `${LIST} Object.defineProperty(list, 5, { get() { return sum & 1; } });
      for (let k = 0; k < 200; k++) sum += list[k % 40]; sum`,
    most: [['list', 195, 39]],
  },
  'taken from the end, after a built-in function changed the length': {
    script: `${LIST} for (let k = 0; k < 6; k++) {
        Array.prototype.push.apply(list, [1, 2, 3]);
        for (let n = list.length; n > 20; n--) sum += list.pop();
        Array.prototype.push.apply(list, Array(20).fill(k)); sum += list.length;
      } sum`,
    most: [['list', 23 + 5 * 23, 23]],
  },
  'lists that generators hold, several at once': {
    script: `function* each(list) { for (let k = 0; k < 200; k++) yield list[k % 30]; }
      const [a, b] = [1, 2].map((n) => each(Array.from({ length: 30 }, (_, k) => k * n))); let sum = 0;
      for (let k = 0; k < 200; k++) sum += a.next().value - b.next().value; sum`,
    most: [
      ['list', 200, 30],
      ['list', 200, 30],
    ],
  },
};
for (const [name, { script, most }] of Object.entries(KNOWN))
  test(`what was read most is known: ${name}`, { skip }, async () => {
    const [records] = await traceOf(script);
    assert.deepEqual(mostRead(records), most);
  });

const BY_ITSELF = `const list = Array.from({ length: 30 }, (_, n) => (x) => x + n); let sum = 0;
  for (let k = 0; k < 9; k++) sum += list.map((f) => f(k)).length + list.at(k)(k);
  for (let k = 0; k < 120; k++) sum += list[k % 10](k); sum`;
test('a list that functions of the language read counts only what the script read', { skip }, async () => {
  const [records] = await traceOf(BY_ITSELF);
  assert.deepEqual(mostRead(records), [['list', 120, 10]]);
});
