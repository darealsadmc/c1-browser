// A program that was recorded with one kind of value gives the same as the VM for every other kind: `v + 5 + 5` is no
// `v + 10` for a text, and `v - 0` is no `v` for one.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chooseVm, readingOf } from '../src/candidates.js';
import { decompile } from '../src/decompile.js';
import { resultOf } from '../src/run-script.js';
import { traceOf } from '../src/step-traces.js';
import { skip } from './hook.js';

const text = (x) => {
  if (x === undefined || Object.is(x, -0)) return x === undefined ? 'undefined' : '-0';
  return typeof x === 'number' ? String(x) : JSON.stringify(x);
};
const vm = (program, x) => `(function (x) {
  const c = ${JSON.stringify([...BEFORE, ...program])}, s = [];
  let p = 0;
  while (true) switch (c[p++]) {
    case 0: s.push(x); break;
    case 1: s.push(c[p++]); break;
    case 2: { const y = s.pop(); s.push(s.pop() + y); break; }
    case 3: { const y = s.pop(); s.push(s.pop() - y); break; }
    case 4: { const y = s.pop(); s.push(s.pop() * y); break; }
    case 5: return s.pop();
    case 6: { const y = s.pop(); s.push(s.pop() == y); break; }
    case 7: s.push(-s.pop()); break;
    case 8: s.push(!s.pop()); break;
    case 9: s.push(s.pop() | 0); break;
    case 10: s.push(s[s.length - 1]); break;
    case 11: { const y = s.pop(); s.push(s.pop() === y); break; }
    case 12: { const y = s.pop(); s.push(s.pop() ^ y); break; }
    case 13: { const y = s.pop(); s.push(s.pop() / y); break; }
    case 14: s.pop(); break;
  }
})(${text(x)})`;
const BEFORE = [1, 3, 1, 4, 2, 14, 1, 8, 14]; // So that the program is long enough to be one
const PROGRAMS = {
  'x + 5 + 5': [0, 1, 5, 2, 1, 5, 2, 5],
  'x + -5 - 3': [0, 1, -5, 2, 1, 3, 3, 5],
  '5 + x + 6': [1, 5, 0, 2, 1, 6, 2, 5],
  'x * 3 * 5': [0, 1, 3, 4, 1, 5, 4, 5],
  '- -x': [0, 7, 7, 5],
  'x + 0': [0, 1, 0, 2, 5],
  'x * 1': [0, 1, 1, 4, 5],
  'x - 0': [0, 1, 0, 3, 5],
  '!!x': [0, 8, 8, 5],
  'x == 7': [0, 1, 7, 6, 5],
  'x - x': [0, 10, 3, 5],
  'x === x': [0, 10, 11, 5],
  'x ^ x': [0, 10, 12, 5],
  'x | 0 | 0': [0, 9, 9, 5],
  'x * 4294967295 * 4294967295': [0, 1, 4294967295, 4, 1, 4294967295, 4, 5],
  '(x + x) / 2': [0, 10, 2, 1, 2, 13, 5],
}; // prettier-ignore
const INPUTS = [7, 1.5, -7, -0, 0, NaN, 2 ** 53, 4294967295, -2147483648, 'a', '3', '', null, undefined, true, [4], '0x10']; // prettier-ignore
// The script itself gives one answer for all inputs of the trial, which proves nothing about the program.
const ONE_ANSWER = new Set(['x ^ x', 'x == 7']);
const recordedWith = ['ab', 7, 1.5];

for (const [n, [name, program]] of Object.entries(PROGRAMS).entries()) {
  const recorded = recordedWith[n % recordedWith.length];
  test(`${name}, recorded with ${text(recorded)}, is right for every kind of value`, { skip }, async () => {
    const choice = await chooseVm((await traceOf(vm(program, recorded)))[0], resultOf);
    const { state, why } = readingOf(choice);
    assert.equal(state, ONE_ANSWER.has(name) ? 'fits' : 'checked', why.join());
    if (state === 'fits') assert.match(why.join(), /every one gave the recorded answer/);
    const { code } = decompile(choice.chosen.lifted, choice.chosen.explained);
    // Without what each parameter was, or undefined could not be given.
    const plain = code.replace(/^function vm\((\w+) = .*\) \{/, 'function vm($1) {');
    const made = new Function('stopped', `return ${plain}`)(assert.fail); // Our own code, made of the VM above
    for (const x of INPUTS) assert.deepEqual(made(x), (0, eval)(vm(program, x)), `${text(x)} in ${code}`);
  });
}
