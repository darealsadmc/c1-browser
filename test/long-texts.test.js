// A text that a loop puts together letter by letter is a formula with thousands of levels.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chooseVm, readingOf } from '../src/candidates.js';
import { resultOf } from '../src/run-script.js';
import { traceOf } from '../src/step-traces.js';
import { skip } from './hook.js';

const SUM = `let s = ''; for (let i = 0; i < 6000; i++) s += 'abc'[i % 3];
  let t = 0; for (let i = 0; i < s.length; i++) t += s.charCodeAt(i);`;
const VM = `const c = [1, 7, 3, 1, 9, 2, 1, 4, 3, 2, 5]; let p = 0, h = x;
  while (true) switch (c[p++]) {
    case 1: h = Math.imul(h, 31) + c[p++] | 0; break;
    case 2: h = h ^ t; break;
    case 3: h = h * 3 | 0; break;
    case 5: return h;
  }`;
const stateOf = async (source) => readingOf(await chooseVm((await traceOf(source))[0], resultOf));

test('a script that builds a long text and reads it gets an answer', { skip }, async () => {
  assert.equal((await stateOf(`(function () { ${SUM} return t; })()`)).state, 'none');
});

test('a VM behind such a text is found and tried', { skip }, async () => {
  const { state, why } = await stateOf(`(function (x) { ${SUM} ${VM} })(5)`);
  assert.equal(state, 'checked', why.join());
});
