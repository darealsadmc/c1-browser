// Lists, functions, places in the program and browser objects that the input chooses. The recording shows one choice,
// and that is no reason to build it into the program: for another input the code is right, or it stops.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chooseVm, readingOf } from '../src/candidates.js';
import { decompile } from '../src/decompile.js';
import { resultOf } from '../src/run-script.js';
import { traceOf } from '../src/step-traces.js';
import { skip } from './hook.js';

const result = (source) => (0, eval)(source); // Our own code, see below
// `name:` stands for an address, and `name` puts it into the program.
function asm(text) {
  const at = {};
  const words = text.split(' ').filter(Boolean);
  let n = 0;
  for (const w of words) w.endsWith(':') ? (at[w.slice(0, -1)] = n) : n++;
  return words.filter((w) => !w.endsWith(':')).map((w) => at[w] ?? Number(w));
}

// `x` is the input. It chooses a list, a function, or how far a jump goes.
const vm = (program, x) => `(function (x) {
  const c = ${JSON.stringify(asm(program))}, A = [3, 14, 15], B = [92, 65, 35], L = [A, B];
  const F = [Math.abs, Math.sqrt, Math.cbrt], m = [0, 0];
  let p = 0, h = 77, list = A, f = null, r = 0, i = 0;
  while (true) switch (c[p++]) {
    case 0: list = L[x[0]]; break;
    case 1: h = h * 3 + list[c[p++]] | 0; break;
    case 2: f = F[x[0]]; break;
    case 3: h = f(h) | 0; break;
    case 4: p = c[p] + x[0] * 3; break;
    case 5: return h;
    case 6: h = h * c[p++] | 0; break;
    case 7: p = c[p]; break;
    case 8: list[c[p++]] = h; break;
    case 9: h = h + A[c[p++]] | 0; break;
    case 11: r = p + 1; p = c[p] + x[0] * 3; break;
    case 12: p = r; break;
    case 13: i = i + 1; if (i < 4) p = c[p]; else p = p + 1; break;
    case 14: m[1] = m[1] + h | 0; if (h === 0) h = 1; p = c[p] + x[i] * 4; break;
    case 15: h = h + m[1] | 0; break;
  }
})(${JSON.stringify(x)})`;

const START = '6 7 9 0 6 3 9 1 ';
const JUMP = `${START} 4 t t: 6 5 5 6 9 5 6 11 5`;
const LOOP = '14 t t: 6 5 7 e 6 9 7 e 6 11 7 e e: 13 0 15 5';
const CASES = {
  'a list': [`${START} 0 1 1 1 2 6 5 1 0 5`, [[0], [1]]],
  'a list that is written to': [`${START} 0 8 1 6 5 9 1 5`, [[0], [1]]],
  'a list that is written to, the other one': [`${START} 0 8 1 6 5 9 1 5`, [[1], [0]]],
  'a function': [`${START} 2 3 6 3 5`, [[0], [1], [2]]],
  'a place to go to': [JUMP, [[0], [1], [2]]],
  'a place to go to, the last one': [JUMP, [[2], [1], [0]]],
  'a place to go to, in each round': [LOOP, [[0, 1, 1, 0], [0, 0, 0, 0], [1, 2, 0, 2], [1, 1, 1, 1]]],
  'a subroutine': ['6 7 11 t 6 3 5 t: 6 5 12 6 9 12 6 11 12', [[0], [1], [2]]],
  'a subroutine, called twice': ['6 7 11 t 6 3 11 t 5 t: 6 5 12 6 9 12 6 11 12', [[1], [0], [2]]],
}; // prettier-ignore

// What each parameter of the made program is, told by what the recording read from it.
function argumentsFor({ params, initial }, x) {
  const [A, B] = [[3, 14, 15], [92, 65, 35]]; // prettier-ignore
  return params.map(({ name, value }) => {
    if (value?.what !== 'Array') return name === 'r0' && value !== 3 ? x[0] : value;
    const cells = [...initial.cells].filter(([place]) => place.startsWith(`${value.id}.`));
    const [[place, held]] = cells;
    if (held?.what === 'Array') return [A, B];
    if (held?.what === 'native') return [Math.abs, Math.sqrt, Math.cbrt];
    return [A, B].find((list) => list[place.split('.')[1]] === held) ?? [...x];
  });
}

for (const [name, [program, [recorded, ...others]]] of Object.entries(CASES)) {
  test(`the input chooses ${name}`, { skip }, async () => {
    const [records] = await traceOf(vm(program, recorded));
    const choice = await chooseVm(records, resultOf);
    assert.ok(choice.chosen, JSON.stringify(readingOf(choice)));
    const made = decompile(choice.chosen.lifted, choice.chosen.explained);
    const stop = (why) => {
      throw Object.assign(new Error(why), { isStop: true });
    };
    const run = new Function('stopped', 'unexplained', `return ${made.code}`)(stop, stop);
    assert.equal(run(...argumentsFor(made, recorded)), result(vm(program, recorded)), made.code);
    for (const x of others) {
      try {
        assert.equal(run(...argumentsFor(made, x)), result(vm(program, x)), `${recorded}, then ${x}\n${made.code}`);
      } catch (error) {
        if (!error.isStop) throw error;
      }
    }
  });
}

// `o` is the browser object that the VM works with.
const working = (o) => `(function (x) { (function (o, y) {
  const c = [1, 3, 2, 1, 2, 2, 1, 7, 2, 1, 3, 2, 5]; let p = 0, h = 77;
  while (true) switch (c[p++]) {
    case 1: h = h * c[p++] | 0; break;
    case 2: h = o.abs(h - y); break;
    case 5: return h;
  }
})(${o}, 9) })(1)`;
test('a browser object that the input chooses is no part of the program', { skip }, async () => {
  const [records] = await traceOf(working('x ? Math : { abs: (v) => v * 2 }'));
  const reading = readingOf(await chooseVm(records, resultOf));
  assert.equal(reading.state, 'assumed');
  assert.match(reading.assumed.join(), /being Math/);
});
test('a browser object that the script names is a part of the program', { skip }, async () => {
  const [records] = await traceOf(working('Math'));
  const reading = readingOf(await chooseVm(records, resultOf));
  assert.equal(reading.assumed, undefined);
});
