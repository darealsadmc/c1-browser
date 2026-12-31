// An instruction that makes a list and asks how long it is, before or after it puts something in. See src/list-ends.js.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chooseVm, readingOf } from '../src/candidates.js';
import { resultOf } from '../src/run-script.js';
import { traceOf } from '../src/step-traces.js';
import { skip } from './hook.js';

async function read(handler) {
  const script = `(function (x) {
    const c = [1, 0, 2, 1, 1, 0, 2, 1, 2, 1], s = [x, 5];
    let p = 0, r = x;
    const H = [() => { ${handler} }, () => { r = r * 3 + 1 | 0; }, () => { r = r ^ 9; }];
    while (p < c.length) H[c[p++]]();
    return r;
  })(6)`;
  const [records] = await traceOf(script);
  return readingOf(await chooseVm(records, resultOf));
}

const FIXED = {
  'an empty list is asked before it is filled':
    'const a = []; const n = a.length; a[0] = r; a[1] = r; r = (r | 0) + n * 10 + a.length;',
  'a list with a worked out entry is appended to':
    's.push(r); s.pop(); const m = [s.length]; m.push(r); r = m.length * 10 + m[1];',
  'a list of constants is appended to': 'const m = [1, 2]; m.push(r); r = m.length * 10 + m[2];',
  'each entry is the length of before':
    'const m = [r]; m.push(r + 2); m.push(m.length); r = m.length * 10 + m[2] + m[1];',
  'an entry of the literal is taken away': 'const m = [r, 7, 8]; r = m.pop() + m.length * 10 + m[m.length - 2];',
  'the literal is cut and filled again':
    'const m = [r, 7, 8]; m.length = 1; m.push(4); r = m.length * 10 + m[0] + m[1];',
};
for (const [name, handler] of Object.entries(FIXED))
  test(`the length is known: ${name}`, { skip }, async () => {
    const reading = await read(handler);
    assert.equal(reading.state, 'checked', reading.why.join('; '));
  });

// A number in place of the length would be wrong for other inputs, and these programs give what was recorded.
const OPEN = {
  'the place is worked out': 'const m = [1]; m[r & 7] = 2; r = r + m.length * 100;',
  'the new length is worked out': 'const m = [1, 2, 3]; m.length = r & 3; r = r + m.length * 100;',
  'a method takes a part away': 'const m = [1, 2, 3, 4]; m.splice(0, r & 3); r = r + m.length * 100;',
  'a function of the language fills it': '[...String(r)].forEach((l) => l); const m = []; m.push(...String(r)); r = r + m.length * 100;', // prettier-ignore
  'it is filled through another object':
    'const m = [1], o = { m }; Array.prototype.push.apply(o.m, String(r)); r = r + m.length * 100;',
};
for (const [name, handler] of Object.entries(OPEN))
  test(`the length depends on the input: ${name}`, { skip }, async () => {
    const reading = await read(handler);
    const said = `${reading.state}: ${reading.why.join('; ')}\n${reading.code ?? ''}`;
    assert.doesNotMatch(reading.state, /^(differs|fits|assumed)$/, said);
  });
