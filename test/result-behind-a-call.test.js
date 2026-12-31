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
  'push() behind the call':
    'const l = [h]; const t = l.join(); l.push(7); h = h * 3 + t.length * 9 + l.join().length | 0;',
  'an entry behind the end':
    "const l = [h, 3]; const t = l.join(''); l[2] = 77; h = h * 3 + t.length * 9 + l.join('').length | 0;",
  'a new length':
    "const l = [h, 3, 4]; const t = l.join(''); l.length = 1; h = h * 3 + t.length * 9 + l.join('').length | 0;",
  'pop() behind the call': "const l = [4, h]; const t = l.join(''); h = l.pop() * 3 + t.length + l.length | 0;",
  'a name more in an object':
    "const o = { k: h }; const n = o.hasOwnProperty('m'); o.m = h; h = h * 3 + n * 9 + o.hasOwnProperty('m') * 5 | 0;",
  'a list in a template text, written again behind it':
    'const l = [h, 3]; const t = `${l}`; l[1] = 777; l.push(4); h = h * 3 + t.length * 9 + `${l}`.length | 0;',
  'a condition behind a write': "const o = { k: h }; o.m = h; h = h * 3 + (o.hasOwnProperty('m') ? 5 : 7) | 0;",
  'a condition before and one behind a write':
    "const o = { k: h }; const n = o.hasOwnProperty('m') ? 1 : 2; o.m = h; h = h * 3 + n * 9 + (o.hasOwnProperty('m') ? 5 : 7) | 0;",
  'a list that is only made shorter': "const l = [h, 3, 4]; l.length = 1; h = h * 3 + l.join('').length | 0;",
  'two lists, one is written':
    "const l = [h], m = [h, 1]; const t = l.join(''), u = m.join(''); m.push(3); h = h * 3 + t.length * 9 + u.length * 5 + m.join('').length | 0;",
  'the list is written once more behind the call':
    'const a = [4, h]; const n = a.indexOf(h); a[1] = 9; h = h * 3 + n + a[1] | 0;',
  'a copy of a list behind push()': 'const l = [h, 3]; l.push(7); h = h * 3 + [...l].length + [...l][2] | 0;',
  'a copy of a list behind a write':
    'const l = [h, 3]; l[1] = 9; const m = [...l]; l[1] = 1; h = h * 3 + m.length + m[1] | 0;',
  'a text of the entries of a list between two writes':
    "const l = [h, 3]; l[1] = 9; const m = ''.concat(...l); l[1] = 1; h = h * 3 + m.length + ''.concat(...l).length | 0;",
  'a field that the instruction has just made':
    "const o = { k: h }; o.m = 5; if ('m' in o) o.k = h * 3; h = o.k + o.m | 0;",
  'a field that was made only sometimes': "const o = { k: h }; if (h > 9) o.m = 1; h = h * 3 + ('m' in o ? 5 : 7) | 0;",
  'a field that was taken away': "const o = { k: h }; o.m = 1; delete o.m; h = h * 3 + ('m' in o ? 5 : 7) | 0;",
  'a name that was worked out':
    "const o = { k: h }, name = h > 9 ? 'm' : 'n'; o[name] = 1; h = h * 3 + ('m' in o ? 5 : 7) | 0;",
};
// These ask something of the input, so another one can take a way that nobody recorded.
const ASKS = new Set(['a field that was made only sometimes', 'a name that was worked out']);
const STOPPED = new Error('never recorded');
const stopped = () => {
  throw STOPPED;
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
      let gave;
      try {
        gave = runInNewContext(`(${code})(...given)`, { given, stopped });
      } catch (e) {
        if (!ASKS.has(name) || x === 6 || e !== STOPPED) throw e;
        continue;
      }
      assert.equal(gave, runInNewContext(make(x)), `${x}\n${code}`);
    }
  });
