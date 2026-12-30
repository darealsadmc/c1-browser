// A VM whose function runs the same interpreter once more behind its own loop. The outer one has not returned then, but
// its last instruction is over, and what the inner one does is no part of it.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chooseVm, readingOf } from '../src/candidates.js';
import { resultOf } from '../src/run-script.js';
import { traceOf } from '../src/step-traces.js';
import { skip } from './hook.js';

const script = (end, { more = 1, begin = '' } = {}) => `(function (x) {
  const C = [0, 0, 1, 5, 2, 3, 1, 11, 0, 1, 2, 9, 1, 2, 3], H = [];
  let more = ${more};
  function run(h, n) {
    ${begin}
    let p = 0, out = h;
    H[0] = () => { out = out + C[p++] * n | 0; };
    H[1] = () => { out = Math.imul(out, C[p++]); };
    H[2] = () => { out ^= C[p++]; };
    H[3] = () => { p = -1; };
    while (p >= 0) H[C[p++]]();
    ${end}
  }
  return run(x, 2);
})(6)`;
const AGAIN = 'return more-- > 0 ? run(out, 3) : out;';
const WAYS = {
  'once more behind its loop': [script(AGAIN), 2],
  'three times behind its loop': [script(AGAIN, { more: 3 }), 4],
  'and it calculates on with the result': [
    script('const o = more-- > 0 ? run(out, 3) : out; return o * 2 + 1 | 0;'),
    2,
  ],
  'two calls, one behind the other': [script('return n === 2 ? run(run(out, 3), 4) : out;'), 3],
  'before its loop and behind it': [
    script(AGAIN, { begin: 'if (more === 1) { more = 0; h = run(h, 5); more = 1.5; }' }),
    4,
  ],
};
for (const [name, [source, runs]] of Object.entries(WAYS))
  test(name, { skip }, async () => {
    const [records] = await traceOf(source);
    const choice = await chooseVm(records, resultOf);
    const { state, why } = readingOf(choice);
    assert.ok(choice.chosen, why.join('; '));
    const { steps, stepsExplained } = choice.chosen.explained.score;
    assert.equal(stepsExplained, steps, `${stepsExplained} of ${steps}`);
    assert.match(state, /^(checked|assumed)$/, why.join('; '));
    assert.equal(choice.chosen.lifted.runs.length, runs);
    assert.ok(choice.chosen.lifted.runs.every(({ gave }) => gave !== undefined));
  });
