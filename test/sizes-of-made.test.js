// The length or size of an object that was just made from the input is read in the program, and is no constant (303).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chooseVm, readingOf } from '../src/candidates.js';
import { decompile } from '../src/decompile.js';
import { resultOf } from '../src/run-script.js';
import { traceOf } from '../src/step-traces.js';
import { skip } from './hook.js';

const script = (handler) => (x) => `(function (x) {
  const c = [0, 1, 5, 2, 9, 1, 4, 2, 3, 3]; let p = 0, r = x;
  while (true) switch (c[p++]) {
    case 0: ${handler}; break;
    case 1: r = r * 3 + c[p++] | 0; break;
    case 2: r = r ^ c[p++]; break;
    case 3: return r;
  }
})(${JSON.stringify(x)})`;
// The handler, and inputs of which the first is recorded. No large ones: some of these make memory.
const FORMS = {
  ArrayBuffer: ['r = new ArrayBuffer(r).byteLength', [5, 6, 0]],
  DataView: ['r = new DataView(new ArrayBuffer(r)).byteLength', [5, 6, 0]],
  slice: ['r = new ArrayBuffer(8).slice(r).byteLength', [5, 6, 0]],
  Array: ['r = new Array(r).length', [5, 6, 0]],
  'Array with an entry': ['r = { first: r }; r = new Array(r.first).length', [5, 6, 0]],
  Set: ['r = new Set(r).size', ['hello', 'aa', '']],
  String: ['r = new String(r).length', ['hello', 'aa', '']],
  split: ['r = r.split(".").length', ['a.b.c', 'a', '..']],
  message: ['r = new Error(r).message.length', ['aabb', 'a', '']],
  Map: ['r = new Map([[1, r]]).get(1)', [5, 6, 0]],
  // The input is an object itself, of which only the number stands in the trace.
  concat: ['r = [1].concat(r).length', [[5, 1, 2], [6, 1], []]], // prettier-ignore
};
for (const [name, [handler, inputs]] of Object.entries(FORMS))
  test(`what an object that was made from the input says is no constant: ${name}`, { skip }, async () => {
    const source = script(handler);
    const [records] = await traceOf(source(inputs[0]));
    const choice = await chooseVm(records, resultOf);
    const reading = readingOf(choice);
    assert.match(reading.state, /^(checked|fits)$/, JSON.stringify(reading));
    const { code, params } = decompile(choice.chosen.lifted, choice.chosen.explained);
    const made = new Function('stopped', `return ${code}`)(() => assert.fail(code));
    const at = params.findIndex(
      ({ value }) => value === inputs[0] || (Array.isArray(inputs[0]) && value?.what === 'Array'),
    );
    assert.ok(at >= 0, code);
    const say = (x) => made(...params.map(({ value }, n) => (n === at ? x : value)));
    for (const x of inputs) assert.equal(say(x), (0, eval)(source(x)), code); // Our own code, see above
  });
