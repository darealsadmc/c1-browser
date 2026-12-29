// Functions with the same words in the same order that do not do the same.
import assert from 'node:assert/strict';
import test from 'node:test';
import { compareCode, readCode } from '../src/code-compare.js';
import { SameFunctions } from '../src/same-function.js';

const AROUND = `var keyOne = 'alpha', keyTwo = 'beta';
  function log(text) { console.log('log', text); }
  function send(text) { return fetch('/in', { method: 'POST', body: text }); }
  window.all = [check, log, send, keyOne, keyTwo];`;
const scriptOf = (body) => `${AROUND}\nfunction check(list) { ${body} return list.join('-') + list.length; }`;
const stateOf = (first, second) => {
  const [a, b] = [first, second].map((body) => readCode(scriptOf(body)));
  const pair = compareCode(a, b).pairs.find(({ to }) => b.functions[to].name === 'check');
  return pair?.state;
};
const isCarried = (first, second) =>
  !!new SameFunctions().find(`function check(list) { ${first} return list.join('-') + list.length; }`, {
    source: scriptOf(second),
  });

test('other names of variables change nothing, another constant does', () => {
  assert.equal(stateOf('var a = list[0]; log(a);', 'var b = list[0]; log(b);'), 'same');
  assert.equal(stateOf('log(list[1]);', 'log(list[2]);'), 'moved');
});

const todo = 'Names that survive a new version';
for (const [name, first, second] of [
  ['a statement leaves the if', 'if (list[0]) { log(1); } send(list);', 'if (list[0]) { log(1); send(list); }'],
  ['an argument moves into the inner call', 'log(parseInt(list[0]), 16);', 'log(parseInt(list[0], 16));'],
  [
    'else goes to the other if',
    'if (list[0]) { if (list[1]) log(1); } else log(2);',
    'if (list[0]) { if (list[1]) log(1); else log(2); }',
  ],
  ['a list has a hole', 'log([list, , 2, 3, 4]);', 'log([list, 2, 3, 4]);'],
  ['a part of a for is another one', 'for (; list[0]; ) list.pop();', 'for (list[0]; ; ) list.pop();'],
]) {
  test(`${name}: not the same function`, { todo }, () => assert.notEqual(stateOf(first, second), 'same'));
  test(`${name}: a name does not go over`, { todo }, () => assert.equal(isCarried(first, second), false));
}
test('another variable or function from outside is used: not the same function', { todo }, () => {
  assert.notEqual(stateOf('log(list[0] + keyOne);', 'log(list[0] + keyTwo);'), 'same');
  assert.notEqual(stateOf('log(list[0] + keyOne);', 'send(list[0] + keyOne);'), 'same');
});
