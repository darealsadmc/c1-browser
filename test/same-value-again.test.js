// A function of the language writes the value that a place holds already, but from another source. The trace shows no
// change then, and only the call tells that the older source is over.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chooseVm, readingOf } from '../src/candidates.js';
import { resultOf } from '../src/run-script.js';
import { traceOf } from '../src/step-traces.js';
import { skip } from './hook.js';

// r[4] is the input and r[5] a number of the program, and both are 7 in the recording.
const script = (handler) => `(function (x) {
  const c = [0, 5, 7, 1, 2, 4, 5, 2, 2, 3, 3, 2, 2, 2, 2, 1, 4], r = [0, 0, 0, 0, x, 0];
  let p = 0, done = false;
  const H = [
    () => { r[c[p++]] = c[p++]; }, () => { const to = c[p++], a = r[c[p++]], b = r[c[p++]]; ${handler} },
    () => { const to = c[p++]; r[to] = r[to] * 3 + c[p++]; }, () => { const to = c[p++]; r[to] = r[c[p++]] ^ 9; },
    () => { done = true; },
  ];
  while (!done) H[c[p++]]();
  return r[2];
})(7)`;
const WAYS = {
  'Object.assign()': 'const o = { q: b }; Object.assign(o, { q: a }); r[to] = o.q;',
  'Object.defineProperty()': "const o = { q: b }; Object.defineProperty(o, 'q', { value: a }); r[to] = o.q;",
  'Reflect.set()': "const o = { q: b }; Reflect.set(o, 'q', a); r[to] = o.q;",
  'fill()': 'const l = [b, b]; l.fill(a); r[to] = l[1];',
  'fill() by call()': 'const l = [b, b]; Array.prototype.fill.call(l, a); r[to] = l[1];',
  'fill() by Reflect.apply()': 'const l = [b, b]; Reflect.apply(l.fill, l, [a]); r[to] = l[1];',
  'splice()': 'const m = [b]; m.splice(0, 1, a); r[to] = m[0];',
  'unshift()': 'const m = [b]; m.unshift(a); r[to] = m[0];',
  'shift()': 'const m = [b, a]; m.shift(); r[to] = m[0];',
  'reverse()': 'const m = [b, a]; m.reverse(); r[to] = m[0];',
  'set() of a typed array': 'const m = new Uint8Array(2); m[0] = b; m.set([a]); r[to] = m[0];',
};
for (const [name, handler] of Object.entries(WAYS))
  test(`the same value is written again by ${name}`, { skip }, async () => {
    const [records] = await traceOf(script(handler));
    const reading = readingOf(await chooseVm(records, resultOf));
    // `assumed`: that `Object` is still the one of the language, which this trace cannot prove.
    assert.match(reading.state, /^(checked|assumed)$/, reading.why.join('; '));
    assert.match(reading.why.join('; '), /for (\d+) of \1 other inputs it gives the same as the script/);
  });
