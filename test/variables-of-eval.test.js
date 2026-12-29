// A variable that a direct eval made inside of a handler: what is calculated in it is part of the program (304).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chooseVm, readingOf } from '../src/candidates.js';
import { decompile } from '../src/decompile.js';
import { resultOf } from '../src/run-script.js';
import { traceOf } from '../src/step-traces.js';
import { skip } from './hook.js';

const script = (handlers) => (x) => `(function (x) {
  const c = [0, 1, 5, 4, 2, 9, 1, 4, 2, 3, 3]; let p = 0, r = x;
  while (true) switch (c[p++]) {
    case 0: ${handlers[0]}; break;
    case 1: r = r * 3 + c[p++] | 0; break;
    case 2: r = r ^ c[p++]; break;
    case 3: return r;
    case 4: ${handlers[1]}; break;
  }
})(${x})`;
const FORMS = {
  'read in the same text': ["eval('var q = r * 2; r = q + 1')", 'r = r + 1'],
  'its value is what eval gives': ["r = eval('var q = r * 2; q')", 'r = r + 1'],
  'read by a function in the text': ["r = eval('var q = r * 2; (function () { return q; })()')", 'r = r + 1'],
  'read by a later instruction': ["eval('var q = r * 2')", "r = eval('q + 1')"],
};
for (const [name, handlers] of Object.entries(FORMS))
  test(`a variable made by eval is followed: ${name}`, { skip }, async () => {
    const source = script(handlers);
    const [records] = await traceOf(source(5));
    const choice = await chooseVm(records, resultOf);
    const reading = readingOf(choice);
    // Its value must not be taken for the input, and where it is not followed no program is called right.
    assert.equal(reading.state, 'checked', JSON.stringify(reading));
    const { code, params } = decompile(choice.chosen.lifted, choice.chosen.explained);
    const made = new Function('stopped', `return ${code}`)(() => assert.fail(code));
    const at = params.findIndex(({ value }) => value === 5);
    assert.ok(at >= 0, code);
    const say = (x) => made(...params.map(({ value }, n) => (n === at ? x : value)));
    for (const x of [5, 6, 0, -7]) assert.equal(say(x), (0, eval)(source(x)), code); // Our own code, see above
  });
