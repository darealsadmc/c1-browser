// #454: a handler takes from a list that came in and puts something back. For an empty or a short list the program
// wrote to an entry -1, and was called right.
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
};
// Right only for a list with as many entries, and the state has to say so.
const NEEDS_ENTRIES = {
  'two change places': 'const u = x.pop(), v = x.pop(); x.push(u, v);',
  'one twice': 'const v = x.pop(); x.push(v); x.push(v);',
  'two change places after a sum': 'x.push(x.pop() + y); const u = x.pop(), v = x.pop(); x.push(u, v);',
  'the length between': 'x.push(x.pop() + x.length);',
};
const INPUTS = [
  [[5, 12, 7, 30], 6, 11],
  [[], 2, 0],
  [[8], 7, 9],
  [[4, 9], 1, 3],
];
for (const [kind, scriptOf] of Object.entries(KINDS)) {
  const sourceOf = (does) => scriptOf(`${does} r[t] = x.join();`, '');
  for (const [name, does] of Object.entries(FORMS))
    test(`${kind}, a list gets back ${name}`, { skip }, async () => {
      const vm = await read(sourceOf(does), INPUTS[0]);
      assert.equal(vm.state, 'checked', vm.made?.code);
      for (const inputs of INPUTS)
        assert.equal(runs(vm, inputs, INPUTS[0]), answer(sourceOf(does), inputs), `${inputs}\n${vm.made.code}`);
    });
  for (const [name, does] of Object.entries(NEEDS_ENTRIES))
    test(`${kind}, entries that a list needs are said: ${name}`, { skip }, async () => {
      const vm = await read(sourceOf(does), INPUTS[0]);
      assert.equal(runs(vm, INPUTS[0], INPUTS[0]), answer(sourceOf(does), INPUTS[0]), vm.made.code);
      assert.equal(vm.state, 'assumed', vm.made.code);
      assert.match(vm.made.rests.join(), /having entries for each pop\(\)/);
    });
}

// The script wrote to the last entry by its number, and for an empty list that is an entry -1.
test('a write to the last entry is no pop() and push()', { skip }, async () => {
  const source = KINDS.switch('x[x.length - 1] = y; r[t] = x.join();', '');
  const vm = await read(source, INPUTS[0]);
  assert.equal(vm.state, 'checked');
  assert.doesNotMatch(vm.made.code, /\.pop\(\)/);
  for (const inputs of INPUTS) assert.equal(runs(vm, inputs, INPUTS[0]), answer(source, inputs), vm.made.code);
});
