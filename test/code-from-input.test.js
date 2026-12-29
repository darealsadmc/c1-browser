// Code that a handler makes out of the input is known for the recorded one only, so the program asks for it (305).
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
})(${x})`;
const FORMS = {
  'new Function': "r = new Function('return ' + r + ' * 2')()",
  Function: "r = Function('return ' + r + ' * 2')()",
  'a direct eval': "r = eval(r + ' * 2')",
  'Function through apply': "r = Function.apply(null, ['return ' + r + ' * 2'])()",
  'Function through Reflect': "r = Reflect.construct(Function, ['return ' + r + ' * 2'])()",
  'eval through call': "r = eval.call(null, r + ' * 2')",
  'an indirect eval': "r = (0, eval)(r + ' * 2')",
};
for (const [name, handler] of Object.entries(FORMS))
  test(`a program stops where code was made of another input: ${name}`, { skip }, async () => {
    const source = script(handler);
    const [records] = await traceOf(source(5));
    const choice = await chooseVm(records, resultOf);
    const reading = readingOf(choice);
    assert.match(reading.state, /^(fits|assumed)$/, JSON.stringify(reading));
    const { code, params } = decompile(choice.chosen.lifted, choice.chosen.explained);
    const made = new Function('stopped', `return ${code}`)((why) => {
      throw new Error(`stops: ${why}`);
    });
    const at = params.findIndex(({ value }) => value === 5);
    assert.ok(at >= 0, code);
    const say = (x) => made(...params.map(({ value }, n) => (n === at ? x : value)));
    assert.equal(say(5), (0, eval)(source(5)), code); // Our own code, see above
    assert.throws(() => say(6), /^Error: stops/, code);
  });
