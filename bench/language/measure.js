// Puts operations of the language through the hook, the reader, the formulas and the decompiled code, as `c1 vm` does,
// and gives each a mark:
//   exact         the decompiled program answers inputs that nobody recorded and that take a recorded way
//   value only    it gives what was recorded, and says so
//   not handled   there is no program, or it stops or fails where the operation is
//   wrong         it gives another answer and does not say so
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { vmOpener } from '../../src/vm-recording.js';
import { tryProgram } from '../benchmark/analyse.js';
import { Shadow, stepsOf } from '../../src/shadow.js';
import { traceOf } from '../../src/step-traces.js';
import { answerOf, hostOf, quietly, settled } from './host.js';

export const MARKS = ['exact', 'value only', 'not handled', 'wrong'];
const PATIENCE = 3000; // Milliseconds for one run of a decompiled program
const OTHER_WAY = /never went another way/;
const AT_ONCE = 8; // Operations that share a VM as long as all of them are exact

// A remark in the code or beside it that something in it is not proven.
const saysSo = ({ code, assumed, leftOut, missing }, reading) =>
  (reading && reading.state !== 'checked') ||
  [assumed, leftOut, missing].some((some) => some?.length ?? some?.size ?? some) ||
  /\/\* assumed \*\/|unexplained\(|stopped\(/.test(code);

async function decompiled(operations) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'c1-language-'));
  try {
    const [seen, second] = [0, 1].map((which) => {
      const { script, isModule } = hostOf(operations, which);
      const file = path.join(folder, `${which}.${isModule ? 'mjs' : 'js'}`);
      fs.writeFileSync(file, script);
      return file;
    });
    const one = await vmOpener(null)(seen);
    const other = await vmOpener(null)(second);
    return { made: one.code(1, other.records), globals: one.lifted.globals, reading: one.reading };
  } finally {
    fs.rmSync(folder, { recursive: true });
  }
}

/** Names of the bytecodes that run when the operation gets its recorded input, in a VM that has nothing else. */
export async function bytecodesOf(operation) {
  const ran = new Set();
  const { script, isModule } = hostOf([operation], 0);
  const [records] = await traceOf(script, undefined, undefined, undefined, { isModule });
  new Shadow(records, { at: (step, frame, { name }) => ran.add(name) }).run(stepsOf(records));
  return ran;
}

// Each result after all promise jobs, or { stop } where the program had to stop in one of them.
const settledOrStop = async (one) => {
  try {
    return { value: await settled(one) };
  } catch (error) {
    return { stop: error.message };
  }
};

// What the decompiled program gives for these inputs, as { said } or { why }. `said` has { value } or { stop } for
// each of them.
async function answersOf(made, globals, given, input) {
  let said;
  const machine = {
    run: (script) => (said = script.runInThisContext({ timeout: PATIENCE })),
    computed: () => performance.now(),
  };
  const test = { seen: given, given: (args) => args, answer: () => null };
  const { verdict, why, said: error } = tryProgram(made, globals, test, input, { machine });
  if (Array.isArray(said)) return { said: await Promise.all(said.map(settledOrStop)) };
  // What could not be explained is thrown with the number of its instruction only.
  if (/^\d+$/.test(why)) return { why: `instruction ${why} of the program is not explained` };
  return { why: why ?? (verdict === 'broken' ? error : 'no answer') };
}

const reasonOf = ({ reading, message }) => {
  const [first] = reading?.candidates ?? [];
  return first ? [first.dropped, first.detail].filter(Boolean).join(': ') : message;
};

/** [{ mark, why }], one for each operation */
async function marksTogether(operations) {
  let result;
  try {
    result = await decompiled(operations);
  } catch (error) {
    return operations.map(() => ({ mark: 'not handled', why: reasonOf(error) }));
  }
  const { made, globals, reading } = result;
  const marks = operations.map(() => ({ mark: 'exact' }));
  const worse = (n, mark, why) => {
    if (MARKS.indexOf(mark) > MARKS.indexOf(marks[n].mark)) marks[n] = { mark, why };
  };
  const { given } = hostOf(operations, 0);
  // A program stops where an input takes a way that was not recorded. That says nothing about the operation, as long as
  // another new input was answered.
  const others = operations.map(() => null);
  const right = operations.map(() => 0);
  const most = Math.max(...operations.map(({ inputs }) => inputs.length));
  for (let which = 2; which < most; which++) {
    const inputs = operations.map((one) => ({ ...one, inputs: [one.inputs[Math.min(which, one.inputs.length - 1)]] }));
    const { said, why: reason } = await answersOf(made, globals, given, hostOf(inputs, 0).given);
    const known = await Promise.all(operations.map((one, n) => answerOf(one, inputs[n].inputs[0])));
    operations.forEach((_, n) => {
      const [input] = inputs[n].inputs;
      const { value, stop = reason ?? 'no answer' } = said?.[n] ?? {};
      if (!said?.[n] || 'stop' in said[n]) {
        if (OTHER_WAY.test(stop)) others[n] = stop;
        else worse(n, 'not handled', stop);
        return;
      }
      if (isDeepStrictEqual(value, known[n])) return right[n]++;
      const why = `for ${JSON.stringify(input)} it gives ${JSON.stringify(value)}, not ${JSON.stringify(known[n])}`;
      worse(n, saysSo(made, reading) ? 'value only' : 'wrong', why);
    });
  }
  operations.forEach((_, n) => {
    if (!right[n] && others[n]) worse(n, 'not handled', others[n]);
    marks[n].isOpen = others[n] !== null;
  });
  return marks;
}

/** Map from the name of each operation to { mark, why }. What is not exact beside others gets its mark alone. */
export async function measure(operations, tell = () => {}) {
  // A decompiled program that fails in a promise job of its own would end this one.
  const ignore = () => {};
  process.on('unhandledRejection', ignore);
  try {
    return await quietly(() => marksOf(operations, tell));
  } finally {
    process.off('unhandledRejection', ignore);
  }
}
async function marksOf(operations, tell) {
  const marks = new Map();
  for (let from = 0; from < operations.length; from += AT_ONCE) {
    const some = operations.slice(from, from + AT_ONCE);
    const together = await marksTogether(some);
    for (const [n, one] of some.entries()) {
      const { mark, why } =
        together[n].mark === 'exact' && !together[n].isOpen ? together[n] : (await marksTogether([one]))[0];
      marks.set(one.of, { mark, why });
      if (mark !== 'exact') tell(`${one.of}: ${mark}: ${String(why).slice(0, 200)}`);
    }
  }
  return marks;
}
