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
test('two values, the second is the length', { skip }, async () => {
  assert.equal(await stateOf(vm('q.length')), 'checked');
});

// Any write behind the end makes a list longer, and what an instruction asked before that is the old length.
const LENGTHS = {
  'three values, two of them the length':
    'const n = a.length; a.push(h, n, a.length); h = h * 3 + n + a[a.length - 1] | 0;',
  'an entry far behind the end': 'const n = a.length; a[7] = h; h = h * 3 + n | 0;',
  'an entry at a place counted from the end': 'const n = a.length; a[n + 3] = x; h = h * 3 + n | 0;',
  'an entry that the input chooses': 'const n = a.length; a[x & 7] = h; h = h * 3 + n | 0;',
  'a length that is set': 'const n = a.length; a.length = n + 2; a[n] = a.length; h = h * 3 + a[n] | 0;',
  'the length of another list':
    'const n = b.length; a.push(h, b.length); b.push(a.length, n); h = h * 3 + n + a.length | 0;',
  // Of what the instruction makes, the program speaks as it is when it is filled.
  'a list of its own that gets longer': 'const o = [h], n = o.length; o[3] = 1; h = h * 3 + n * 10 + o.length | 0;',
  'a list of its own, and one that was there':
    'const o = [h], n = a.length; a[n + 1] = 3; h = h * 3 + n + o.length | 0;',
};
for (const [name, handler] of Object.entries(LENGTHS))
  test(`the length before a write: ${name}`, { skip }, async () => {
    const script = `(function (x) {
      const c = [1, 5, 2, 3, 1, 7, 2, 3, 1, 9, 2, 4], a = [4, 5], b = [6];
      let p = 0, h = 1;
      while (true) switch (c[p++]) {
        case 1: h = Math.imul(h, 31) + c[p++] | 0; break;
        case 2: { ${handler} break; }
        case 3: h = h ^ x; break;
        case 4: return h;
      }
    })(9)`;
    assert.equal(await stateOf(script), 'checked');
  });

test('an entry behind the end of a list that came in is not put into it for the trial', { skip }, async () => {
  const script = `(function (v) {
    const c = [1, 5, 2, 3, 1, 7, 2, 4];
    let p = 0, h = 1;
    while (true) switch (c[p++]) {
      case 1: h = Math.imul(h, 31) + c[p++] | 0; break;
      case 2: h = h * 3 + (v[2] | 0) + v.length | 0; break;
      case 3: h = h ^ v.length; break;
      case 4: return h;
    }
  })([])`;
  assert.equal(await stateOf(script), 'checked');
});
