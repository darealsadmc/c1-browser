// A VM that keeps its stack and its registers in one object, and calls methods of what lies in a register with values
// from the stack. While these are taken off, the object in the register is none of the VM's own lists.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chooseVm, readingOf } from '../src/candidates.js';
import { decompile } from '../src/decompile.js';
import { resultOf } from '../src/run-script.js';
import { traceOf } from '../src/step-traces.js';
import { skip } from './hook.js';

// r1 = 'charCodeAt'; do { push(n - 1); r3 = r0[r1](pop()); r4 = r4 * 31 + r3 } while (--n); return r4
const PROGRAM = [1, 1, 2, 3, 1, 1, 0, 4, 5, 2, 6];
const vm =
  (more = '') =>
  (text, n) => `(function (text, n) {
  var m = { r: [text, 0, 0, 0, 7], s: [], p: 0, out: undefined };
  var C = [${PROGRAM}], W = ['', 'charCodeAt'];
  var H = [,
    function () { m.r[1] = W[C[m.p++]]; },
    function () { m.s.push(n - 1); ${more} },
    function () {
      var c = C[m.p++], name = C[m.p++], o = C[m.p++], on = m.r[o], by = m.r[name], args = new Array(c);
      for (var i = c - 1; i >= 0; i--) args[i] = m.s.pop();
      m.r[3] = on[by].apply(on, args);
    },
    function () { m.r[4] = Math.imul(m.r[4], 31) + m.r[3] | 0; },
    function () { var to = C[m.p++]; if (--n) m.p = to; },
    function () { m.out = m.r[4]; },
  ];
  while (m.out === undefined) H[C[m.p++]]();
  return m.out;
})(${JSON.stringify(text)}, ${n})`;

test('values are taken off a stack in an object while a method of the program is called', { skip }, async () => {
  const [records] = await traceOf(vm()('hello world', 4));
  const choice = await chooseVm(records, resultOf);
  const { state, why } = readingOf(choice);
  assert.equal(state, 'checked', why.join('; '));
  const { code } = decompile(choice.chosen.lifted, choice.chosen.explained);
  assert.doesNotMatch(code, /unexplained/, code);
});

// Here the stack itself lies in a register once, so an object of the program can be the stack.
test('a stack that the program can reach is not taken for one of the VM alone', { skip }, async () => {
  const [records] = await traceOf(vm('m.r[2] = m.s;')('hello world', 4));
  const choice = await chooseVm(records, resultOf);
  const { state } = readingOf(choice);
  assert.ok(['checked', 'open', 'none'].includes(state), state);
  if (choice.chosen) {
    const { code } = decompile(choice.chosen.lifted, choice.chosen.explained);
    if (state !== 'checked') assert.match(code, /unexplained|stopped/, code);
  }
});
