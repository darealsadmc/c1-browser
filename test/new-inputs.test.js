// A program whose state promises something gives the right result for an input that nobody recorded, or it stops and
// says so. `fits` promises less than `checked`, and a wrong answer on a recorded way is a fault of the lifter all the
// same. Each input here takes the recorded way through the program.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { asm, LIST } from '../bench/input-choices.js';
import { chooseVm, readingOf } from '../src/candidates.js';
import { decompile } from '../src/decompile.js';
import { resultOf } from '../src/run-script.js';
import { traceOf } from '../src/step-traces.js';
import { skip } from './hook.js';

const PROMISES = ['fits', 'checked'];

// `x` is the input. Handler 10 of each case is the one in question.
const script = ({ program, handler, more = '' }, x) => `(function (x) {
  const c = ${JSON.stringify(asm(program))}, d = ${JSON.stringify(LIST)};
  let p = 0, h = 77; ${more}
  while (true) switch (c[p++]) {
    case 1: h = Math.imul(h, 31) + c[p++] | 0; break;
    case 2: h = h ^ x[0]; break;
    case 3: h = h * 3 | 0; break;
    case 5: return h;
    case 8: h = Math.imul(h, 31) + d[c[p++]] | 0; break;
    case 10: ${handler}; break;
    case 11: h = Math.imul(h, 31) + bytes[1] | 0; break;
    case 12: h = Math.imul(h, 31) + (k | 0) | 0; break;
  }
})(${JSON.stringify(x)})`;
const BEGIN = '1 7 3 1 9 2';
// What handler 10 does, the program, and inputs of which the first is recorded.
const CASES = {
  'a list is changed by a method': {
    handler: 'd.fill(500, x[1], x[1] + 1)',
    program: `${BEGIN} 8 1 10 8 2 8 3 5`,
    inputs: [[5, 9], [9, 2], [9, 3]],
  },
  'a number is kept as a byte': {
    more: 'const bytes = new Uint8Array(4);',
    handler: 'bytes[1] = x[1]',
    program: `${BEGIN} 10 11 2 5`,
    inputs: [[5, 30], [9, 777], [1, -3]],
  },
  'an operand of the program is written': {
    handler: 'c[9] = x[1]',
    program: `${BEGIN} 10 3 1 9 1 8 2 5`,
    inputs: [[5, 9], [9, 7], [1, 2]],
    todo: true,
  },
  'the input says which operand is written': {
    handler: 'c[x[1]] = 40',
    program: `${BEGIN} 10 3 1 9 1 8 2 5`,
    inputs: [[5, 9], [9, 11], [1, 11]],
    todo: true,
  },
  'an instruction of the program is written': {
    handler: 'c[7] = x[1]',
    program: `${BEGIN} 10 3 1 9 1 8 2 5`,
    inputs: [[5, 3], [9, 2]],
    todo: true,
  },
  'an entry is deleted': {
    handler: 'delete d[x[1]]',
    program: `${BEGIN} 8 1 10 8 2 8 3 5`,
    inputs: [[5, 9], [9, 2], [9, 3]],
  },
  'one instruction writes to two places and reads the first': {
    handler: 'd[x[1]] = 500; d[x[2]] = 600; h = h + d[x[1]] | 0',
    program: `${BEGIN} 10 2 5`,
    inputs: [[5, 4, 7], [9, 3, 3], [9, 3, 2]],
    todo: true,
  },
  'two instructions write to two places and a third one reads': {
    handler: 'k++; if (k === 1) d[x[1]] = 500; else if (k === 2) d[x[2]] = 600; else h = h + d[x[1]] | 0',
    more: 'let k = 0;',
    program: `${BEGIN} 10 10 10 2 5`,
    inputs: [[5, 4, 7], [9, 3, 3], [9, 3, 2]],
  },
  'a variable that got a text is counted up': {
    more: 'let k = 0;',
    handler: 'if (c[p++]) k = x[1]; else k++',
    program: `${BEGIN} 10 1 10 0 12 2 5`,
    inputs: [[5, 1], [9, 100], [9, '1']],
  },
}; // prettier-ignore

// The handlers lie in a list, and handler 8 changes that list by a method.
const replacing = (x) => `(function (x) {
  const c = ${JSON.stringify(asm('0 7 1 9 6 8 0 5 1 6 3 0 6 5'))};
  let p = 0, h = 77, on = true;
  const H = [() => { h = Math.imul(h, 31) + c[p++] | 0; }, () => { h = h ^ c[p++]; }, () => { p = c[p]; },
    () => { h = h + x[0] | 0; }, () => { h = h * 5 | 0; }, () => { on = false; }, () => { h = h * 3 | 0; },
    () => { h = h - c[p++] | 0; }, () => { H.splice(x[1] & 1, 1, H[7]); }];
  while (on) H[c[p++]]();
  return h;
})(${JSON.stringify(x)})`;

const result = (source) => (0, eval)(source); // Our own code, see above
const isInput = (f) => f?.[0] === 'cell' && /\.a0$/.test(f[1][1]) && f[2][0] === 'num';

for (const [name, one] of Object.entries(CASES)) {
  test(`an input that nobody recorded: ${name}`, { skip, todo: one.todo && 'VM decompiler' }, async (t) => {
    const [recorded, ...others] = one.inputs;
    const [records] = await traceOf(script(one, recorded));
    const choice = await chooseVm(records, resultOf);
    // One that says that it rests on something may be wrong.
    const { state } = readingOf(choice);
    if (!PROMISES.includes(state)) return t.skip(`nothing was tested, its state is ${state}`);
    const made = decompile(choice.chosen.lifted, choice.chosen.explained);
    const stop = (why) => {
      throw Object.assign(new Error(why), { isStop: true });
    };
    const run = new Function('stopped', 'unexplained', `return ${made.code}`)(stop, stop);
    const valueFor = (x) => ({ name: q, value: v, f }) => {
      if (v?.what === 'Array') return q === 'code' ? asm(one.program) : [...LIST];
      return isInput(f) ? x[f[2][1]] : v;
    }; // prettier-ignore
    for (const x of [recorded, ...others]) {
      const expected = result(script(one, x));
      try {
        const said = run(...made.params.map(valueFor(x)));
        assert.equal(said, expected, `recorded with ${recorded}, tried with ${x}\n${made.code}`);
      } catch (error) {
        if (!error.isStop) throw error;
      }
    }
  });
}

test('a handler that a method replaces, where the input says which one', { skip }, async (t) => {
  const [recorded, other] = [[2, 1], [3, 0]]; // prettier-ignore
  assert.notEqual(result(replacing(recorded)), result(replacing([2, 0])));
  const [records] = await traceOf(replacing(recorded));
  const choice = await chooseVm(records, resultOf);
  const { state } = readingOf(choice);
  if (!PROMISES.includes(state)) return t.skip(`nothing was tested, its state is ${state}`);
  const { code, params } = decompile(choice.chosen.lifted, choice.chosen.explained);
  const isStop = { isStop: true };
  const stop = (why) => {
    throw Object.assign(new Error(why), isStop);
  };
  const run = new Function('stopped', 'unexplained', `return ${code}`)(stop, stop);
  // The list of the handlers holds functions, and the program may only move them.
  const held = Array.from({ length: 9 }, () => () => {});
  const isHandlers = ({ value: v }) => v?.what === 'Array' && Number(v.about) === held.length;
  const isEntry = ({ f, value }) => f?.[0] === 'cell' && f[2][0] === 'num' && typeof value === 'number';
  const plain = (q) => (isEntry(q) ? other[q.f[2][1]] : q.value); // The program can take the entries one by one
  const args = params.map((q) => (q.value?.what !== 'Array' ? plain(q) : isHandlers(q) ? [...held] : [...other]));
  try {
    assert.equal(run(...args), result(replacing(other)), code);
  } catch (error) {
    if (!error.isStop) throw error;
  }
});
