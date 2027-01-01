// The names that an interpreter uses can come from a function that puts another one in its own place when it is called
// first. The script reads that variable before the call, to give the function another name, and sees nothing of what
// the call changes. It is a decoder all the same. The JavaScript does not take it for one, so only the core is asked.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import vm from 'node:vm';
import { decodersFrom } from '../src/core.js';
import { traceOf } from '../src/step-traces.js';
import { skip as noCore } from './built-core.js';
import { skip as noHook } from './hook.js';
import { givenBy, programIn } from './open-program.js';

const skip = noHook || noCore;
const WORDS = "['push', 'pop', 's', 'ip', 'c', 'out']";
const NAMES = {
  'the list and the function': `function l() { const n = ${WORDS}; return (l = function () { return n; })(); }
    function d(n) { const r = l(); return (d = function (n) { return r[n -= 414]; })(n); }`,
  'only the function': `const L = ${WORDS};
    function d(n) { const r = L; return (d = function (n) { return r[n -= 414]; })(n); }`,
  'only the list': `function l() { const n = ${WORDS}; return (l = function () { return n; })(); }
    function d(n) { return l()[n - 414]; }`,
};
const VIA = { 'another name': 'const q = other;', 'a function of its own': 'const q = (n) => d(n);' };
const top = 'm[q(416)]';
const BODIES = [
  '',
  `const i = m[q(418)][m[q(417)]++]; ${top}[q(414)](m.a[i]);`,
  `${top}[q(414)](m[q(418)][m[q(417)]++]);`,
  `const b = ${top}[q(415)](), a = ${top}[q(415)](); ${top}[q(414)](a + b | 0);`,
  `const b = ${top}[q(415)](), a = ${top}[q(415)](); ${top}[q(414)](a * b | 0);`,
  `m[q(419)] = [${top}[q(415)]()];`,
];
const each = (write, between = ' ') => BODIES.map(write).join(between);
const KINDS = {
  'a list of functions': (q) =>
    `const P = [${each((b) => `function (m) { ${q} ${b} }`, ', ')}]; while (!m.out) P[m.c[m.ip++]](m);`,
  'a switch': (q) => `${q} while (!m.out) switch (m.c[m.ip++]) { ${each((b, n) => `case ${n}: { ${b} break; }`)} }`,
  questions: (q) =>
    `${q} while (!m.out) { const op = m.c[m.ip++]; ${each((b, n) => `if (op === ${n}) { ${b} }`, ' else ')} }`,
};
const CODE = [1, 0, 2, 3, 4, 1, 1, 3, 1, 0, 3, 2, 9, 4, 5]; // ((x * 3 + y) + x) * 9
const INPUTS = [[4, 5], [0, 7], [-3, 2], [1e6, 1]]; // prettier-ignore

for (const [how, names] of Object.entries(NAMES))
  for (const [via, own] of Object.entries(VIA))
    for (const [kind, loop] of Object.entries(KINDS))
      test(`names from a function that writes itself again: ${how}, ${via}, ${kind}`, { skip }, async () => {
        const source = `${names} const other = d;
          function f(x, y) { const m = { a: [x, y], s: [], ip: 0, c: [${CODE}], out: undefined }; ${loop(own)} return m.out[0]; }`;
        const { reading, code } = await programIn(`${source}\nf(4, 5);`);
        assert.equal(reading.state, 'checked', `${reading.why}\n${code}`);
        const right = INPUTS.map(([x, y]) => vm.runInNewContext(`${source} f(${x}, ${y})`));
        assert.deepEqual(
          givenBy(
            code,
            INPUTS.map((a) => [{ a, s: [] }]),
          ),
          right,
          code,
        );
      });

// Behind the change, the script sees which call was the last.
for (const [when, isDecoder] of [
  ['before', true],
  ['behind', false],
])
  // prettier-ignore
  test(`a variable that a function changes is read ${when} the calls`, { skip }, async () => {
    const calls = 'for (let n = 0; n < 40; n++) seen.add(d(n % 6));';
    const read = 'seen.add(last);';
    const source = `const L = ${WORDS}, seen = new Set(); let last = 'none';
      function d(n) { last = L[n]; let text = ''; for (const c of last) text = c + text; return text; }
      ${when === 'before' ? `${read} ${calls}` : `${calls} ${read}`}`;
    const [records] = await traceOf(source);
    assert.equal([...decodersFrom(records).tables.values()].some(({ name }) => name === 'd'), isDecoder);
  });
