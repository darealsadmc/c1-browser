// #587: what a program finds in its registers and arguments, where only code that never ran reads it. The code has to
// be right for inputs that go there: it said `let q1;` for an argument, and nobody saw that it was one.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import vm from 'node:vm';
import { chooseVm } from '../src/candidates.js';
import { decompile } from '../src/decompile.js';
import { resultOf } from '../src/run-script.js';
import { traceOf } from '../src/step-traces.js';
import { lift } from '../src/lift.js';
import { explain } from '../src/explain.js';
import { skip } from './hook.js';

// 1 a number into a register, 2 an argument into one, 3 adds two registers, 4 jumps if one holds more than 5, 5 gives
// one back, 6 makes a function of the program, 7 calls it with one argument, 8 with two
const vmOf = (code, { head = 'const r = [];', takes = '...a' } = {}) => `(function (...all) {
  const C = [${code}];
  function run(p, ${takes}) {
    ${head}
    for (;;)
      switch (C[p++]) {
        case 1: r[C[p++]] = C[p++]; break;
        case 2: r[C[p++]] = a[C[p++]]; break;
        case 3: { const d = C[p++]; r[d] = r[C[p++]] + r[C[p++]]; break; }
        case 4: { const to = C[p++]; if (r[C[p++]] > 5) p = to; break; }
        case 5: return r[C[p++]];
        case 6: { const d = C[p++], at = C[p++]; r[d] = (...given) => run(at, ...given); break; }
        case 7: { const d = C[p++]; r[d] = r[C[p++]](r[C[p++]]); break; }
        case 8: { const d = C[p++]; r[d] = r[C[p++]](r[C[p++]], r[C[p++]]); break; }
      }
  }
  return run(0, ...all);
})`;
// Both ways of the jump, and each instruction once. Then register 1 is 11, and 2 the first argument.
const FIRST = [1, 0, 9, 4, 6, 0, 1, 1, 2, 4, 2, 1, 3, 1, 0, 1, 2, 2, 0];
/** Jumps over `unread`, if register 2 is above 5. */
const over = (unread, at) => [4, at + 3 + unread.length, 2, ...unread];
const mainOf = (unread) => [...FIRST, ...over(unread, FIRST.length), 5, 1];
const ARGUMENT = [2, 3, 1, 3, 1, 1, 3, 5, 1]; // r3 = a[1]; r1 += r3; return r1
const REGISTER = [3, 1, 1, 3, 5, 1]; // r1 += r3; return r1

async function codeOf(source, args) {
  const script = `${source}(${args})`;
  const { chosen, others } = await chooseVm((await traceOf(script))[0], resultOf);
  const lifted = lift((await traceOf(script, (chosen ?? others[0]).dispatch.fetch))[0]);
  return decompile(lifted, explain(lifted));
}
/** `args`: what was recorded. `inputs`: each with what our code gets, if that is something else. */
const right = (name, source, args, inputs) =>
  test(name, { skip }, async () => {
    const { code } = await codeOf(source, args);
    const [ours, own] = [code, source].map((text) => vm.runInNewContext(`(${text})`));
    for (const [input, given = input] of inputs) assert.equal(ours(...given), own(...input), `${input}\n${code}`);
    assert.ok(new Set(inputs.map(([input]) => own(...input))).size > 1);
  });
const INPUTS = [[[6, 1]], [[0, 10]], [[1, -3]], [[9, 9]], [[2, 0.5]]]; // prettier-ignore

right('an argument that nobody gave', vmOf(mainOf(ARGUMENT)), [6], INPUTS);
right('an argument that was given and never read', vmOf(mainOf(ARGUMENT)), [6, 11], INPUTS);

const HOLDS = "const r = [0, 0, 0, 40];"; // prettier-ignore
const ONE = [[[6]], [[0]], [[5]], [[-1]]]; // prettier-ignore
test('a register that the code of the interpreter filled', { skip }, async () => {
  const source = vmOf(mainOf(REGISTER), { head: HOLDS });
  const { code, params } = await codeOf(source, [6]);
  const [ours, own] = [code, source].map((text) => vm.runInNewContext(`(${text})`));
  assert.equal(own(0), 51);
  for (const [input] of ONE) assert.equal(ours(...input), own(...input), code);
  assert.equal(params.length, 1, code); // It is no input.
});
// Only a way that never ran leaves out the instruction that sets it.
test('a variable that the code of the interpreter filled', { skip }, async () => {
  const more = 'case 9: kept = C[p++]; break; case 10: r[C[p++]] += kept; break;';
  const source = vmOf([...FIRST, ...over([9, 5], FIRST.length), 10, 1, 5, 1], {
    head: 'const r = []; let kept = 40;',
  }).replace('case 1:', `${more} case 1:`);
  const { code, params } = await codeOf(source, [0]);
  const [ours, own] = [code, source].map((text) => vm.runInNewContext(`(${text})`));
  assert.deepEqual([own(0), own(6)], [16, 51]);
  for (const [input] of ONE) assert.equal(ours(...input), own(...input), code);
  assert.equal(params.length, 1, code);
});
test('a register that holds what was given', { skip }, async () => {
  const source = vmOf(mainOf(REGISTER), { head: 'const r = [0, 0, 0, x];', takes: 'x, ...a' });
  const { code, params } = await codeOf(source, [3, 6]);
  const [ours, own] = [code, source].map((text) => vm.runInNewContext(`(${text})`));
  // The arguments of the code have the order of its registers and not that of the interpreter.
  const at = params.findIndex(({ value }) => value === 3);
  assert.ok(at >= 0, code);
  const inputs = [[3, 6], [3, 0], [8, 1], [-2, 2]]; // prettier-ignore
  for (const [x, a] of inputs) assert.equal(ours(...(at ? [a, x] : [x, a])), own(x, a), code);
});
test('a register that nobody filled is nothing, and no input', { skip }, async () => {
  const source = vmOf(mainOf(REGISTER));
  const { code, params } = await codeOf(source, [6]);
  assert.equal(params.length, 1, code);
  assert.ok(Number.isNaN(vm.runInNewContext(`(${code})`)(0)), code);
});

// A function of the program: r1 = 1; r2 = a[0]; the jump; r1 += a[1]; return r1
const inner = (at, unread) => [1, 1, 1, 2, 2, 0, ...over(unread, at + 6), 5, 1];
const withInner = (call, unread) => {
  const before = [...FIRST, 2, 4, 1, 6, 5];
  const at = before.length + 1 + call.length + 2;
  return [...before, at, ...call, 5, 1, ...inner(at, unread)];
};
right(
  'an argument of a function that was given and never read',
  vmOf(withInner([8, 1, 5, 2, 4], ARGUMENT)),
  [6, 11],
  INPUTS,
);
right(
  'an argument of a function that nobody gave',
  vmOf(withInner([7, 1, 5, 2], ARGUMENT)),
  [6, 11],
  [...INPUTS, [[7]]],
);
