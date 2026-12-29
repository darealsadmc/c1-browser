// Puts operations of the language through the hook, the reader, the formulas and the decompiled code, as `c1 vm` does,
// and gives each a mark:
//   exact         the decompiled program answers inputs that nobody recorded
//   value only    it gives what was recorded, and says so
//   not handled   there is no program, or it stops or fails where the operation is
//   wrong         it gives another answer and does not say so
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { vmOpener } from '../../src/vm-recording.js';
import { runProgram } from '../benchmark/analyse.js';
import { answerOf, hostOf } from './host.js';

export const MARKS = ['exact', 'value only', 'not handled', 'wrong'];
const AT_ONCE = 8; // Operations that share a VM as long as all of them are exact

// A remark in the code or beside it that something in it is not proven.
const saysSo = ({ code, assumed, leftOut, missing }) =>
  [assumed, leftOut, missing].some((some) => some?.length ?? some?.size ?? some) ||
  /\/\* assumed \*\/|unexplained\(|stopped\(/.test(code);

async function decompiled(operations) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'c1-language-'));
  try {
    const [seen, second] = [0, 1].map((which) => {
      const file = path.join(folder, `${which}.js`);
      fs.writeFileSync(file, hostOf(operations, which).script);
      return file;
    });
    const one = await vmOpener(null)(seen);
    const other = await vmOpener(null)(second);
    return { made: one.code(1, other.records), globals: one.lifted.globals };
  } finally {
    fs.rmSync(folder, { recursive: true });
  }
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
  const { made, globals } = result;
  const marks = operations.map(() => ({ mark: 'exact' }));
  const worse = (n, mark, why) => {
    if (MARKS.indexOf(mark) > MARKS.indexOf(marks[n].mark)) marks[n] = { mark, why };
  };
  const test = { seen: hostOf(operations, 0).given, given: (args) => args };
  const most = Math.max(...operations.map(({ inputs }) => inputs.length));
  for (let which = 2; which < most; which++) {
    const inputs = operations.map((one) => ({ ...one, inputs: [one.inputs[Math.min(which, one.inputs.length - 1)]] }));
    const { said, unknown, error } = runProgram(made, globals, test, hostOf(inputs, 0).given);
    operations.forEach((operation, n) => {
      const [input] = inputs[n].inputs;
      if (!Array.isArray(said) || !(n in said)) return worse(n, 'not handled', unknown ?? error ?? 'no answer');
      const right = answerOf(operation, input);
      if (isDeepStrictEqual(said[n], right)) return;
      const why = `for ${JSON.stringify(input)} it gives ${JSON.stringify(said[n])}, not ${JSON.stringify(right)}`;
      worse(n, saysSo(made) ? 'value only' : 'wrong', why);
    });
  }
  return marks;
}

/** Map from the name of each operation to { mark, why }. What is not exact beside others gets its mark alone. */
export async function measure(operations, tell = () => {}) {
  const marks = new Map();
  for (let from = 0; from < operations.length; from += AT_ONCE) {
    const some = operations.slice(from, from + AT_ONCE);
    const together = await marksTogether(some);
    for (const [n, one] of some.entries()) {
      const { mark, why } = together[n].mark === 'exact' ? together[n] : (await marksTogether([one]))[0];
      marks.set(one.of, { mark, why });
      if (mark !== 'exact') tell(`${one.of}: ${mark}: ${String(why).slice(0, 200)}`);
    }
  }
  return marks;
}
