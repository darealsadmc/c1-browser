// What an interpreter does with the number of the next instruction before that one begins.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chooseVm, readingOf } from '../src/candidates.js';
import { decompile } from '../src/decompile.js';
import { resultOf } from '../src/run-script.js';
import { traceOf } from '../src/step-traces.js';
import { skip } from './hook.js';

const script = (loop) => `(function (x) {
  const c = [0, 40, 3, 7, 5, 6, 3, 0, 9, 1, 2, 4], s = [];
  let p = 0, done = false;
  const H = [
    () => { s.push(c[p++]); }, () => { s.push(s.pop() * x); }, () => { s.push(s.pop() + s.pop()); },
    () => { s.push(s.pop() ^ 9); }, () => { done = true; }, () => { s.push(s[s.length - 1]); },
    () => { const t = c[p++]; if (s.pop() > 0) p = t; }, () => { s.push(s.pop() - 1); },
  ];
  const boxes = H.map((value) => ({ used: 0, value }));
  const uses = H.map(() => 0);
  const inside = (n) => { const box = boxes[n]; box.used++; return box.value; };
  while (!done) { ${loop} }
  return s.pop();
})(5)`;

for (const [name, loop] of [
  ['a box for each', 'inside(c[p++])();'],
  ['one list for all', 'const n = c[p++]; uses[n]++; H[n]();'],
])
  test(`handlers that are counted: ${name}`, { skip }, async () => {
    const [records] = await traceOf(script(loop));
    const choice = await chooseVm(records, resultOf);
    assert.ok(choice.chosen);
    const { code } = decompile(choice.chosen.lifted, choice.chosen.explained);
    assert.equal(readingOf(choice).state, 'checked', code);
    assert.doesNotMatch(code, /unexplained/);
  });
