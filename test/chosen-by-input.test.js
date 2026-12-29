// Lists, functions, places in the program and browser objects that the input chooses. The recording shows one choice,
// and that is no reason to build it into the program: for another input the code is right, or it stops.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CHOICES, choosing } from '../bench/input-choices.js';
import { chooseVm, readingOf } from '../src/candidates.js';
import { decompile } from '../src/decompile.js';
import { resultOf } from '../src/run-script.js';
import { traceOf } from '../src/step-traces.js';
import { skip } from './hook.js';

const result = (source) => (0, eval)(source); // Our own code, see bench/input-choices.js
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

for (const [name, [program, [recorded, ...others]]] of Object.entries(CHOICES)) {
  test(`the input chooses more than the recording shows: ${name}`, { skip }, async () => {
    const [records] = await traceOf(choosing(program, recorded));
    const choice = await chooseVm(records, resultOf);
    assert.ok(choice.chosen, JSON.stringify(readingOf(choice)));
    const made = decompile(choice.chosen.lifted, choice.chosen.explained);
    const stop = (why) => {
      throw Object.assign(new Error(why), { isStop: true });
    };
    const run = new Function('stopped', 'unexplained', `return ${made.code}`)(stop, stop);
    assert.equal(run(...argumentsFor(made, recorded)), result(choosing(program, recorded)), made.code);
    for (const x of others) {
      try {
        assert.equal(
          run(...argumentsFor(made, x)),
          result(choosing(program, x)),
          `${recorded}, then ${x}\n${made.code}`,
        );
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
  assert.equal(reading.state, 'differs', 'the trial met the other object');
  assert.match(reading.assumed.join(), /being Math/);
});
test('a browser object that the script names is a part of the program', { skip }, async () => {
  const [records] = await traceOf(working('Math'));
  const reading = readingOf(await chooseVm(records, resultOf));
  assert.equal(reading.assumed, undefined);
});
