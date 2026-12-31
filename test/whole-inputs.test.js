// A program can hand a list or an object that it was given to a built-in function, which reads all of it. No bytecode
// says so: what lies in it is only in the text of the script. Each program is held against the script that it was made
// from, also for lists of another length.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chooseVm, readingOf } from '../src/candidates.js';
import { decompile } from '../src/decompile.js';
import { resultOf } from '../src/run-script.js';
import { Ref } from '../src/shadow.js';
import { traceOf } from '../src/step-traces.js';
import { skip } from './hook.js';

// Two values come in and are moved, one instruction works on them, and one hands the result out.
const PROGRAM = [7, 3, 0, 7, 4, 1, 6, 0, 3, 6, 1, 4, 9, 2, 0, 1, 6, 5, 2, 4, 5, 0];
const vm = (work, input) => `(function (code, given) {
  const slots = [];
  let at = 0, out;
  while (code[at] !== 0) {
    switch (code[at]) {
      case 7: slots[code[at + 1]] = given[code[at + 2]]; at += 3; break;
      case 9: { const x = slots[code[at + 2]], y = slots[code[at + 3]]; slots[code[at + 1]] = ${work}; at += 4; break; }
      case 6: slots[code[at + 1]] = slots[code[at + 2]]; at += 3; break;
      case 4: out = slots[code[at + 1]]; at += 2; break;
    }
  }
  return out;
})(${JSON.stringify(PROGRAM)}, ${JSON.stringify(input)})`;

async function programOf(script) {
  const choice = await chooseVm((await traceOf(script))[0], resultOf);
  const reading = readingOf(choice);
  assert.ok(choice.chosen, JSON.stringify(reading));
  const { code, params } = decompile(choice.chosen.lifted, choice.chosen.explained);
  assert.doesNotMatch(code, /unexplained/);
  return { reading, code, params };
}
const LISTS = [[[4, 9, 2], 9], [[4, 9, 2, 8, 1], 1], [[], 3], [[7], 7]]; // prettier-ignore
const OBJECTS = [[{ a: 4, b: 7 }, 'b'], [{ a: 4, b: 7 }, 'c'], [{ c: 1 }, 'c'], [{}, 'a']]; // prettier-ignore
const NESTED = [[[[4, 9], [2]], 1], [[[1], [2, 3, 5], [8]], 2], [[[]], 0]]; // prettier-ignore

const FORMS = {
  // A list as a whole
  'the largest number of a list': ['Math.max.apply(null, x) + y', LISTS],
  'a text made of the letters of a list': ['String.fromCharCode.apply(null, x) + y', LISTS],
  'a list put behind another one': ['[y].concat(x).length', LISTS],
  'a list joined after it was copied': ["x.slice().join('-') + y", LISTS],
  'a list of lists made flat': ['x.flat().length + y', NESTED],
  'a list of lists as a text': ['JSON.stringify(x) + y', NESTED],
  // An object as a whole
  'the names of an object': ['Object.keys(x).join() + y', OBJECTS],
  'the values of an object': ['Object.values(x).join() + y', OBJECTS],
  'whether a name is not there': ['!(y in x)', OBJECTS],
  'a method that every object has': ['Object.prototype.hasOwnProperty.call(x, y)', OBJECTS],
  'the kind of an object': ['x.toString() + y', OBJECTS],
  // The VM changes it before
  'a list that got another entry': ['(x.push(y), x.join())', LISTS],
  'a list that lost its last entry': ['(x.pop(), x.join())', LISTS],
  'a list that lost its first entry': ['(x.shift(), x.join())', LISTS],
  'a list that was sorted': ['(x.sort(), x.join())', LISTS],
  'a list that was turned round by a borrowed function': ['([].reverse.call(x), x.join())', LISTS],
  'a list that got the entries of another one': ['([].push.apply(x, [y, 5]), x.join())', LISTS],
  'a list with another first entry': ['(x[0] = y, x.join())', LISTS],
  'an object that lost a name': ['(delete x[y], Object.keys(x).join())', OBJECTS],
};

for (const [name, [work, inputs]] of Object.entries(FORMS)) {
  test(`${name} is read for every input`, { skip }, async () => {
    const { reading, code, params } = await programOf(vm(work, inputs[0]));
    assert.match(reading.state, /^(checked|fits|assumed|open)$/, JSON.stringify(reading));
    const run = new Function('stopped', `return ${code}`)(assert.fail);
    for (const input of inputs) {
      const [x, y] = structuredClone(input);
      const given = params.map(({ value }) => (value instanceof Ref ? x : y));
      assert.deepEqual(run(...given), (0, eval)(vm(work, input)), `${JSON.stringify(input)}\n${code}`);
    }
  });
}
