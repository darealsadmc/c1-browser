// A small VM with one instruction that a test fills in, and the question whether its decompiled program answers inputs
// that nobody recorded.
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { chooseVm, readingOf } from '../src/candidates.js';
import { decompile } from '../src/decompile.js';
import { resultOf } from '../src/run-script.js';
import { traceOf } from '../src/step-traces.js';

// 0: a number, 1: the input, 2: a new list, 3: an entry behind the end of a list, 4: the case, 5: end, 6: xor
const script = (body, code, before = '') => `(function (a) {
  const c = [${code}], s = []; let p = 0; ${before}
  for (;;) switch (c[p++]) {
    case 0: s.push(c[p++]); break;
    case 1: s.push(a); break;
    case 2: s.push([]); break;
    case 3: { const v = s.pop(); s[s.length - 1].push(v); break; }
    case 4: { ${body} break; }
    case 5: return s.pop();
    case 6: s.push(s.pop() ^ s.pop()); break;
  }
})`;
// The case is called with [input, 7, 11], then with [5, input], and both results are put together.
const TWICE = [2, 1, 3, 0, 7, 3, 0, 11, 3, 4, 2, 0, 5, 3, 1, 3, 4, 6, 5];
const OTHERS = [0, 1, 2, 9, 77, 1000, -5, 123456];

/** `body` is what the instruction does, with the stack `s`. `before` stands in front of the loop. Gives the code. */
export async function answersOthers(body, before) {
  const source = script(body, TWICE, before);
  const choice = await chooseVm((await traceOf(`${source}(41)`))[0], resultOf);
  const reading = readingOf(choice);
  assert.doesNotMatch(reading.state, /^(differs|wrong)$/, JSON.stringify(reading));
  assert.ok(choice.chosen, JSON.stringify(reading));
  const { code, params } = decompile(choice.chosen.lifted, choice.chosen.explained);
  const stop = (why) => {
    throw new Error(`stops: ${why}`);
  };
  const program = vm.runInThisContext(`(function (stopped, unexplained) { return ${code}; })`)(stop, stop);
  const original = vm.runInThisContext(source);
  const given = (x) => params.map(({ value }) => (value === 41 ? x : value?.what === 'Array' ? [] : value));
  for (const x of OTHERS) assert.equal(program(...given(x)), original(x), code);
  return code;
}
