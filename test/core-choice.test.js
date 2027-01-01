// Which place of a script is a VM and how sure its reading is, in Rust beside src/candidates.js. C1_COUNT=<n> makes so
// many random scripts, C1_SEED=<n> others, C1_SHOW=<n> prints so many that differ.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { resultOf } from '../src/run-script.js';
import { traceOf } from '../src/step-traces.js';
import { skip as noCore } from './built-core.js';
import { skip as noHook } from './hook.js';
import { randomBeginning } from './random-beginnings.js';
import { differenceOfChoice } from './whole-choices.js';

const skip = noHook || noCore;
const COUNT = Number(process.env.C1_COUNT ?? 20);
const SEED = Number(process.env.C1_SEED ?? 1);
const SHOW = Number(process.env.C1_SHOW ?? 0);

const randomFrom = (seed) => {
  let state = seed;
  return (n) => {
    state = (Math.imul(state, 1103515245) + 12345) >>> 0;
    return Math.floor((state / 2 ** 32) * n);
  };
};
test('the VM of random scripts and how sure it is are the same', { skip, timeout: 3_600_000 }, async (t) => {
  const states = new Map();
  const differ = [];
  for (let seed = SEED; seed < SEED + COUNT; seed++) {
    const script = randomBeginning(randomFrom(seed * 7919));
    const [records] = await traceOf(script).catch((error) => {
      // A script can fail before its VM begins.
      if (!/TypeError|ReferenceError|RangeError/.test(error.message)) throw error;
      return [];
    });
    if (!records) continue;
    const { said, difference } = await differenceOfChoice(records, resultOf);
    const state = said?.state ?? 'by its calls';
    states.set(state, (states.get(state) ?? 0) + 1);
    if (!difference) continue;
    differ.push(seed);
    if (differ.length <= SHOW) t.diagnostic(`${seed}\n${script}\n${difference}`);
  }
  t.diagnostic(`how sure they are: ${JSON.stringify([...states])}`);
  assert.ok((states.get('by its calls') ?? 0) < COUNT / 2, 'too few were compared');
  assert.deepEqual(differ, []);
});

// Scripts that are no VM, or whose first place is not the one
const NOT_ONE = {
  'flattened code': `(function (x) { let s = 0, r = 0; const o = [2, 0, 1, 3, 4, 5, 6]; let n = 0;
    while (true) { switch (o[n++]) { case 0: r = x * 3; break; case 1: r += 7; break; case 2: s = 1; break;
      case 3: r ^= 21; break; case 4: r += s; break; case 5: r |= 1; break; case 6: return r; } } })(9)`,
  'a reader of texts': `(function (text) { let n = 0, sum = 0;
    const H = { a: () => sum++, b: () => (sum += 2), c: () => (sum *= 2) };
    for (const c of text) { switch (c) { case 'a': H.a(); break; case 'b': H.b(); break; default: H.c(); } n++; }
    return sum * 1000 + n; })('abcabcabcaabbccabcabcabacbabcbabcbabcabcbabcabc')`,
  'a program whose result is used no more': `var out = 0; (function (c, x) { let p = 0, a = x;
    const H = [() => { a += c[p++]; }, () => { a *= c[p++]; }, () => { a ^= c[p++]; }, () => { out = a; p = -1; }];
    while (p >= 0) H[c[p++]](); })([0, 5, 1, 3, 2, 9, 0, 4, 1, 7, 2, 1, 3], 6); 5`,
  'two VMs, the second one larger': `(function (x) { const run = (c, a) => { let p = 0; while (true) switch (c[p++]) {
      case 0: a = a + c[p++] | 0; break; case 1: a = a * c[p++] | 0; break;
      case 2: a ^= c[p++]; break; case 3: return a; } };
    const other = (d, b) => { let q = 0;
      const H = [() => { b = b - d[q++] | 0; }, () => { b = b << 1; }, () => { b |= d[q++]; }];
      while (q < d.length) H[d[q++]](); return b; };
    return run([0, 3, 1, 5, 2, 8, 3],
      other([0, 4, 1, 2, 6, 0, 1, 1, 2, 3, 0, 9, 1, 0, 2, 2, 5, 1, 0, 7, 1, 1], x)); })(11)`,
};
for (const [name, script] of Object.entries(NOT_ONE))
  test(`the same is said of ${name}`, { skip, timeout: 300_000 }, async (t) => {
    const [records] = await traceOf(script);
    const { said, difference } = await differenceOfChoice(records, resultOf);
    t.diagnostic(said ? `${said.state}: ${said.why.join('; ')}` : 'by its calls');
    assert.equal(difference, null);
  });
