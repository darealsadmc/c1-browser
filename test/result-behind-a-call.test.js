// The last instruction makes a list, writes into it, and calls a function that reads it: what the VM gives was worked
// out behind those writes, and the code has to keep that order.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { chooseVm, readingOf } from '../src/candidates.js';
import { decompile } from '../src/decompile.js';
import { resultOf } from '../src/run-script.js';
import { traceOf } from '../src/step-traces.js';
import { skip } from './hook.js';

const script = (does) => (x) => `(function (h) {
  const c = [1, 7, 2, 1, 5, 2, 1, 3, 2, 3, 1, 9, 2, 3, 1, 4, 2, 0];
  let p = 0;
  const H = [, () => { h = h + c[p++] | 0; }, () => { ${does} }, () => { h = h ^ 85; }];
  while (c[p]) H[c[p++]]();
  return h;
})(${x})`;
const FORMS = {
  'the length of a joined list': 'const a = [4, h]; h = h * 3 + [1].concat(a).length | 0;',
  'an entry of a joined list': 'const a = [4, h]; const b = [1].concat(a); h = h * 3 + b[2] | 0;',
  'a list that is written far behind its end': 'const a = [4, 5]; a[4] = h; h = h * 3 + [1].concat(a).length | 0;',
  'a text out of a list': "const a = [4, h]; h = h * 3 + a.join('').length | 0;",
  'a call between two writes, whose result another call gets':
    'const a = [4, h]; const n = a.indexOf(h); a[1] = 9; h = h * 3 + [n].concat(a).length + a[1] | 0;',
  'two calls between two writes':
    "const a = [4, h]; const n = a.indexOf(h), t = a.join('').length; a[1] = 9; h = h * 3 + n * 5 + t + a[1] | 0;",
  'three writes with a call behind each':
    'const a = [4, h]; let n = a.indexOf(4); a[0] = 9; n += a.indexOf(4) * 3; a[0] = 4; h = h * 3 + n + a.indexOf(4) | 0;',
  'one write behind the call': 'const a = [4, h]; const n = a.indexOf(4); a[2] = 9; h = h * 3 + n + a.length | 0;',
  'the list is written once more behind the call':
    'const a = [4, h]; const n = a.indexOf(h); a[1] = 9; h = h * 3 + n + a[1] | 0;',
};
for (const [name, does] of Object.entries(FORMS))
  test(`what the VM gives comes behind the call: ${name}`, { skip }, async () => {
    const make = script(does);
    const choice = await chooseVm((await traceOf(make(6)))[0], resultOf);
    const { state, why } = readingOf(choice);
    assert.equal(state, 'checked', why.join('; '));
    const { code, params } = decompile(choice.chosen.lifted, choice.chosen.explained);
    for (const x of [6, 0, 4, -3, 1e6]) {
      const given = params.map(({ value }) => (value === 6 ? x : value));
      assert.equal(runInNewContext(`(${code})(...given)`, { given }), runInNewContext(make(x)), `${x}\n${code}`);
    }
  });
