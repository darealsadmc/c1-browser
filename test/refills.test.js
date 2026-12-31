// #454, #486, #497: how long a list is in the middle of an instruction. The recording had entries for each pop() and
// behind each write. For an empty or a short list the program wrote to an entry -1, or told another length, and was
// called right.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { skip } from './hook.js';
import { answer, KINDS, read, runs } from './one-instruction.js';

const FORMS = {
  'a constant': 'x.pop(); x.push(5);',
  'an input': 'x.pop(); x.push(y);',
  'what was taken': 'x.push(x.pop() + y);',
  'two that were taken': 'x.push(x.pop() + x.pop());',
  'two in the other order': 'const right = x.pop(), left = x.pop(); x.push(left - right);',
  'three of them': 'const u = x.pop(), v = x.pop(), w = x.pop(); x.push(w * 100 + v * 10 + u);',
  'one that is used twice': 'const v = x.pop(); x.push(v * v);',
  'none of two': 'x.pop(); x.pop(); x.push(y);',
  'two for one': 'x.pop(); x.push(y, 7);',
  'by its number': 'x.pop(); x[x.length] = y;',
  'the result of a function': 'const twice = (v) => v * 2; x.push(twice(x.pop()) - x.pop());',
  'two that change places': 'const u = x.pop(), v = x.pop(); x.push(u, v);',
  'one twice': 'const v = x.pop(); x.push(v); x.push(v);',
  'two that change places after a sum': 'x.push(x.pop() + y); const u = x.pop(), v = x.pop(); x.push(u, v);',
  'its own length': 'x.push(x.pop() + x.length);',
  'more than it had': 'x.push(1, y); const u = x.pop(), v = x.pop(), w = x.pop(); x.push(w); x.push(u * v);',
  'one by its number twice': 'x[x.length] = y; x[x.length] = 7; x.pop(); x.pop(); x.pop(); x[x.length] = 1;',
};
// What the instruction gives, and not what it leaves.
const LENGTHS = {
  'behind pop()': 'x.pop(); r[t] = x.length;',
  'behind two pop()': 'x.pop(); x.pop(); r[t] = x.length + y;',
  'behind pop() and push()': 'x.pop(); x.push(y); r[t] = x.length;',
  'read before pop()': 'const n = x.length; x.pop(); x[n] = y; r[t] = x.length;',
  'behind a write to an entry, for join()': 'x[1] = y; x.push(1); r[t] = x.join(x.length);',
  'behind a write to an entry and push()': 'x[0] = y; x.push(3); r[t] = x.length;',
  'behind a write to an entry that the input picks': 'x[y & 3] = 4; r[t] = x.length;',
  'behind a write to an entry and pop()': 'x[2] = y; r[t] = x.pop() + "," + x.length;',
  'behind a write to the last entry': 'x[x.length - 1] = y; r[t] = x.length;',
};
const INPUTS = [
  [[5, 12, 7, 30], 6, 11],
  [[], 2, 0],
  [[8], 7, 9],
  [[4, 9], 1, 3],
  [[3, 9, 27], 5, 5],
];
async function holds(source) {
  const vm = await read(source, INPUTS[0]);
  assert.equal(vm.state, 'checked', vm.made?.code);
  for (const inputs of INPUTS)
    assert.equal(runs(vm, inputs, INPUTS[0]), answer(source, inputs), `${inputs}\n${vm.made.code}`);
  return vm.made.code;
}
for (const [kind, scriptOf] of Object.entries(KINDS)) {
  const sourceOf = (does) => scriptOf(`${does} r[t] = x.join();`, '');
  for (const [name, does] of Object.entries(FORMS))
    test(`${kind}, a list gets back ${name}`, { skip }, () => holds(sourceOf(does)));
  for (const [name, does] of Object.entries(LENGTHS))
    test(`${kind}, the length ${name}`, { skip }, () => holds(scriptOf(does, '')));
  test(`${kind}, a write to the entry at the length is a push()`, { skip }, async () => {
    const pushed = await holds(sourceOf('const v = x.pop(), w = x.pop(); x.push(w - v); x.push(y);'));
    const written = await holds(sourceOf('const v = x.pop(), w = x.pop(); x[x.length] = w - v; x[x.length] = y;'));
    assert.equal(written, pushed);
  });
}

// The script wrote to the last entry by its number, and for an empty list that is an entry -1.
test('a write to the last entry is no pop() and push()', { skip }, async () => {
  const source = KINDS.switch('x[x.length - 1] = y; r[t] = x.join();', '');
  assert.doesNotMatch(await holds(source), /\.pop\(\)/);
});
