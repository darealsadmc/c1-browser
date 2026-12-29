// A handler of a VM that puts two values on a list, of which the second is taken from the list itself. JavaScript works
// out both values before the list gets longer, so `q.push(a, q.length)` is not `q.push(a); q.push(q.length);`.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chooseVm, readingOf } from '../src/candidates.js';
import { resultOf } from '../src/run-script.js';
import { traceOf } from '../src/step-traces.js';
import { skip } from './hook.js';

const vm = (second) => `(function (x) {
  const c = [0, 1, 1, 2, 1, 1, 1, 2, 1, 1, 3], q = [];
  let p = 0;
  while (true) switch (c[p++]) {
    case 0: q.push(x, x + 1); break;
    case 1: q.push(q[0] * 2, ${second}); break;
    case 2: q[1] = q.length; break;
    case 3: return q.join('-');
  }
})(5)`;
const stateOf = async (script) => {
  const [records] = await traceOf(script);
  return readingOf(await chooseVm(records, resultOf)).state;
};

test('two values, the second from another entry', { skip }, async () => {
  assert.equal(await stateOf(vm('q[1] + 1')), 'checked');
});
test('two values, the second is the length', { skip, todo: 'VM decompiler' }, async () => {
  assert.equal(await stateOf(vm('q.length')), 'checked');
});
