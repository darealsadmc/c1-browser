// What an instruction puts on a list and takes away again leaves no trace in the code, and what stays on it does.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import vm from 'node:vm';
import { chooseVm, readingOf } from '../src/candidates.js';
import { decompile } from '../src/decompile.js';
import { ListEnds } from '../src/list-ends.js';
import { resultOf } from '../src/run-script.js';
import { traceOf } from '../src/step-traces.js';
import { skip } from './hook.js';

const script = (handler, x) => `(function (x) {
  const c = [0, 1, 4, 2, 0, 1, 4, 1, 1, 3, 0, 1, 2, 4], s = [x, 5];
  let p = 0, h = 0, k = x;
  const H = [
    () => { ${handler} },
    () => { k = k * 3 + 1; },
    () => { h = h * 7 + k; },
    () => { h ^= s.length; },
    () => { h = h * 5 + s[s.length - 1]; },
  ];
  while (p < c.length) H[c[p++]]();
  return h;
})(${x})`;
const FORMS = {
  'two are put and taken': 's.push(k & 1, 2); const a = s.pop(), b = s.pop(); h += a * 10 + b;',
  'and the length is asked': 's.push(k & 1, 2); const a = s.pop(), b = s.pop(); h += a * 10 + b + s.length;',
  'one of two stays': 's.push(k & 1, 2); const a = s.pop(); h += a * 10;',
  'one of three stays': 's.push(k & 3, 2, 9); h += s.pop() * s.pop();',
  'one more is taken, and one is put': 's.push(k & 1); const a = s.pop(), b = s.pop(); h += a * 10 + b; s.push(k & 7);',
  'emptied and filled again': 's.push(k & 3); s.length = 0; s.push(k & 7, h & 3); h += s.length + s[0];',
  'by another name of the list': 's.push(k & 1, 2); const t = s, a = t.pop(); t.pop(); h += a * 10;',
  'taken by splice': 's.push(k & 3, 2, 9); s.splice(s.length - 2, 2); h += s.length;',
  'written behind the end': 's[s.length] = k & 3; s[s.length] = 4; h += s.pop();',
  'taken, put and taken': 'h += s.pop(); s.push(k & 3); s.push(k & 1); h += s.pop() * 10;',
};
for (const [name, handler] of Object.entries(FORMS))
  test(name, { skip }, async () => {
    const choice = await chooseVm((await traceOf(script(handler, 6)))[0], resultOf);
    const { state, why } = readingOf(choice);
    assert.equal(state, 'checked', why.join('; '));
    const { code, params } = decompile(choice.chosen.lifted, choice.chosen.explained);
    // The list is an input as well, `[x, 5]`, and is made anew each time.
    const run = vm.runInNewContext(`(${code})`);
    for (const x of [6, 0, -3, 11, 2.5]) {
      const given = params.map(({ value }) => (value === 6 ? x : typeof value === 'object' ? [x, 5] : value));
      assert.equal(run(...given), vm.runInNewContext(script(handler, x)), `${x}\n${code}`);
    }
  });

// ---- Without a trace: what cannot be counted is never left out.
const list = { id: 5, what: 'Array' };
const length = (v) => ({ op: 'cell', args: [{ v: list }, { op: 'const', v: 'length', args: [] }], v });
const plus = (node, n) => ({ op: '+', args: [node, { op: 'const', v: n, args: [] }], v: node.v + n });
const number = (v) => ({ op: 'const', args: [], v });

test('two reads of the length are told apart by what was counted', () => {
  const ends = new ListEnds();
  ends.put(list, '5.2', length(2), 3);
  ends.put(list, '5.3', plus(length(2), 1), 4);
  assert.deepEqual(ends.cut(list, plus(length(2), 2), []), [], 'push says how long the list is now');
  assert.deepEqual(ends.cut(list, plus(length(4), -1), []), ['5.3']);
  assert.deepEqual(ends.cut(list, plus(length(3), -1), []), ['5.2']);
});
test('an entry at a place that was calculated, or a call with the list, ends the counting', () => {
  const calculated = new ListEnds();
  calculated.put(list, '5.2', length(2), 3);
  calculated.put(list, '5.3', { op: '*', args: [number(1), number(3)], v: 3 }, 4);
  assert.deepEqual(calculated.cut(list, length(2), []), []);
  const called = new ListEnds();
  called.put(list, '5.2', length(2), 3);
  assert.deepEqual(called.cut(list, length(2), [{ args: [{ v: list }] }]), []);
});
