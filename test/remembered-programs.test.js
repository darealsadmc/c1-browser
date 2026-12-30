// Programs that are decoded number by number when they are read for the first time, and remembered: in a loop the
// second round reads another list than the first.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chooseVm, readingOf } from '../src/candidates.js';
import { decompile } from '../src/decompile.js';
import { liftByWays } from '../src/lift-by-ways.js';
import { findDispatch } from '../src/lift.js';
import { resultOf } from '../src/run-script.js';
import { traceOf } from '../src/step-traces.js';
import { skip } from './hook.js';

// r1 = 7; do { r1 = (r1 ^ x) * 31; x = x + 3; r2-- } while (r2); return r1
const PROGRAM = [1, 7, 2, 1, 3, 1, 3, 0, 4, 1, 31, 5, 2, 1, 3, 0, 1, 3, 6, 2, 0, 3, 2, 1, 99, 6, 2, 2, 3, 2, 7, 4, 8];
const key = (i) => (Math.imul(i ^ 91, 73244475) >>> 7) & 255;
const KEY = 'const key = (i) => (Math.imul(i ^ 91, 73244475) >>> 7) & 255;';
const HIDDEN = PROGRAM.map((n, i) => n ^ key(i));
const vm = (setup, read, more = '') => `(function (x) {
  const C = [${HIDDEN}]; ${KEY}
  ${setup}
  const S = [], R = [x, 0, 6];
  let p = 0, on = true, out;
  const at = (i) => { ${read} };
  const next = () => at(p++);
  const H = [,
    () => { const v = next(); S.push(v === 99 ? -1 : v); },
    () => { R[next()] = S.pop(); },
    () => { S.push(R[next()]); },
    () => { S.push(S.pop() ^ S.pop()); },
    () => { S.push(Math.imul(S.pop(), S.pop())); },
    () => { S.push(S.pop() + S.pop() | 0); },
    () => { const to = next(); if (S.pop()) p = to; },
    () => { out = R[1]${more}; on = false; },
  ];
  while (on) H[next()]();
  return out;
})(5)`;
const readingFor = async (script) => {
  const choice = await chooseVm((await traceOf(script))[0], resultOf);
  const { lifted, explained } = choice.chosen ?? {};
  return { choice, ...readingOf(choice), code: lifted && decompile(lifted, explained).code };
};

const FORMS = {
  'a list of what was seen': [
    'const D = [], seen = [];',
    'if (seen[i]) return D[i]; const v = C[i] ^ key(i); D[i] = v; seen[i] = 1; return v;',
  ],
  'bytes in typed arrays': [
    'const D = new Uint8Array(64), seen = new Uint8Array(64);',
    'if (!seen[i]) { D[i] = C[i] ^ key(i); seen[i] = 1; } return D[i];',
  ],
  'a list with holes': ['const D = [];', 'return D[i] === undefined ? (D[i] = C[i] ^ key(i)) : D[i];'],
  'an object and ??=': ['const D = {};', 'return D[i] ??= C[i] ^ key(i);'],
  'a list and in': ['const D = [];', 'if (!(i in D)) D[i] = C[i] ^ key(i); return D[i];'],
  'a Map': ['const D = new Map();', 'if (!D.has(i)) D.set(i, C[i] ^ key(i)); return D.get(i);'],
  'a Map that is asked for undefined': [
    'const D = new Map();',
    'const v = D.get(i); if (v !== undefined) return v; const w = C[i] ^ key(i); D.set(i, w); return w;',
  ],
  'a list turned round': ['const D = [];', 'const k = 40 - i; if (D[k] == null) D[k] = C[i] ^ key(i); return D[k];'],
  'decoded where it lies': ['const seen = [];', 'if (!seen[i]) { C[i] ^= key(i); seen[i] = true; } return C[i];'],
};
for (const [name, [setup, read]] of Object.entries(FORMS))
  test(`a program that is remembered in ${name}`, { skip }, async () => {
    const { state, why, code } = await readingFor(vm(setup, read));
    assert.equal(state, 'checked', why.join('; '));
    // Nothing of how the program is read stays in it.
    assert.doesNotMatch(code, /stopped|unexplained|if |73244475/, code);
    assert.ok(code.split('\n').length <= 13, code);
  });

test('a part of the trace does not know what an earlier one has remembered', { skip }, async () => {
  const [records] = await traceOf(vm(...FORMS['a list with holes']));
  const dispatch = findDispatch(records);
  assert.equal(dispatch.memories.lists.size, 1);
  assert.equal(liftByWays(records, dispatch, { evenUnsure: true }), null);
});

// What looks like it is no memory of the program: the VM uses how often a place was read.
test('how often a place was read is not left out when the program uses it', { skip }, async () => {
  const script = vm(
    'let again = 0; const seen = [];',
    'if (seen[i]) again++; seen[i] = 1; return C[i] ^ key(i);',
    ' + again',
  );
  const { state, code } = await readingFor(script);
  if (state === 'checked') assert.match(code, /\+/, code);
  assert.notEqual(state, 'fits');
  const asked = await readingFor(vm(...FORMS['a list with holes']));
  if (state !== 'none') assert.notEqual(code, asked.code);
});
