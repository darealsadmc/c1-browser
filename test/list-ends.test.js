// What an instruction puts on a list and takes away again leaves no trace in the code, and what stays on it does.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import vm from 'node:vm';
import { traceOf } from '../src/step-traces.js';
import { programOf, vmOf } from './analysis.js';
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
    const found = await vmOf((await traceOf(script(handler, 6)))[0]);
    const { state, why } = found.reading;
    assert.equal(state, 'checked', why.join('; '));
    const { code, params } = programOf(found);
    // The list is an input as well, `[x, 5]`, and is made anew each time.
    const run = vm.runInNewContext(`(${code})`);
    for (const x of [6, 0, -3, 11, 2.5]) {
      const given = params.map(({ value }) => (value === 6 ? x : typeof value === 'object' ? [x, 5] : value));
      assert.equal(run(...given), vm.runInNewContext(script(handler, x)), `${x}\n${code}`);
    }
  });
