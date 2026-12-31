// Programs that write over the operands of their own instructions while they run, so that a number in the program is
// another one in each round.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chooseVm, readingOf } from '../src/candidates.js';
import { decompile } from '../src/decompile.js';
import { resultOf } from '../src/run-script.js';
import { traceOf } from '../src/step-traces.js';
import { skip } from './hook.js';

// r1 = 7; r2 = 3; do { <8 writes C[11]>; r3 = <C[11]>; r1 = r1 * 31 + r3; r2-- } while (r2); return r1 ^ r0
const PROGRAM = [1, 1, 7, 1, 2, 3, 8, 0, 0, 1, 3, 0, 4, 1, 3, 5, 2, 1, 6, 2, 6, 9, 0, 0];
const FETCH = {
  'read at once': ['const q = p, o = C[p++], a = C[p++], b = C[p++];', 'a', 'b'],
  'read by the handlers': ['const o = C[p], q = p; p += 3;', 'C[q + 1]', 'C[q + 2]'],
};
const script = ([fetch, a, b], write, program = PROGRAM) => `(function (x) {
  const C = [${program}], r = [x, 0, 0, 0]; let p = 0;
  while (true) { ${fetch} switch (o) {
    case 1: r[${a}] = ${b}; break;
    case 4: r[${a}] = Math.imul(r[${a}], 31) + r[${b}] | 0; break;
    case 5: r[${a}] = r[${a}] - ${b}; break;
    case 6: if (r[${a}]) p = ${b}; break;
    case 8: ${write}; break;
    case 9: return r[1] ^ r[0];
  } }
})`;
const read = async (source, x) => {
  const choice = await chooseVm((await traceOf(`${source}(${x})`))[0], resultOf);
  return { reading: readingOf(choice), chosen: choice.chosen };
};
// What the program gives for another input, or that it stops where nothing was recorded.
const programOf = ({ lifted, explained }, program = PROGRAM) => {
  const { code, params } = decompile(lifted, explained);
  const make = new Function('stopped', `return ${code}`);
  const run = make((why) => {
    throw Object.assign(new Error(why), { isStop: true });
  });
  return (x) => {
    const given = params.map(({ name, value }) => {
      if (value?.what === 'Array') return name === 'code' ? [...program] : [x, 0, 0, 0];
      return value === 5 ? x : value;
    });
    try {
      return run(...given);
    } catch (e) {
      if (e.isStop) return 'stopped';
      throw e;
    }
  };
};

const WRITES = {
  'a number of the round': ['C[11] = r[2] + 3', true],
  'what it held and one more': ['C[11] = C[11] + 1', true],
  'something of the input': ['C[11] = (r[0] & 1) + r[2]', false],
  'a register that changes': ['C[11] = r[1] & 255', true],
  'an operand of the one that writes, behind the position': ['C[q + 5] = r[2] * (C[q + 1] + 6)', true],
};
for (const [how, fetch] of Object.entries(FETCH))
  for (const [name, [write, isAlways]] of Object.entries(WRITES))
    test(`${how}: ${name} is written into the next operand`, { skip }, async () => {
      const source = script(fetch, write);
      const { reading, chosen } = await read(source, 5);
      assert.equal(reading.state, 'checked', JSON.stringify(reading));
      const run = programOf(chosen);
      for (const x of [5, 7, -3, 1001, 6, 0]) {
        const gave = run(x);
        if (gave !== 'stopped' || isAlways || x === 5) assert.equal(gave, (0, eval)(`${source}(${x})`), `for ${x}`);
      }
    });

// Here the number says which register is read, so it is no value: another input must not get a wrong answer.
for (const [how, fetch] of Object.entries(FETCH))
  test(`${how}: an operand that picks a register is never called right when it is wrong`, { skip }, async () => {
    const program = PROGRAM.with(10, 3).with(13, 1);
    const source = script(fetch, 'C[14] = r[0] > 9 ? 0 : 2', program);
    const { reading, chosen } = await read(source, 5);
    if (!chosen) return;
    const run = programOf(chosen, program);
    const wrong = [5, 7, -3, 1001, 6, 0].filter((x) => ![(0, eval)(`${source}(${x})`), 'stopped'].includes(run(x)));
    if (wrong.length) assert.ok(!/checked|fits/.test(reading.state), `${reading.state}, wrong for ${wrong}`);
  });
