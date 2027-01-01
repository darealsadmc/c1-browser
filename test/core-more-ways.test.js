// The ways of more inputs in one program, in Rust beside src/more-ways.js. C1_COUNT=<n> makes so many random scripts,
// C1_SEED=<n> others, C1_SHOW=<n> prints so many that differ.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { resultOf } from '../src/run-script.js';
import { traceOf } from '../src/step-traces.js';
import { skip as noCore } from './built-core.js';
import { skip as noHook } from './hook.js';
import { randomBeginning } from './random-beginnings.js';
import { differenceOfMoreWays } from './whole-choices.js';

const skip = noHook || noCore;
const COUNT = Number(process.env.C1_COUNT ?? 8);
const SEED = Number(process.env.C1_SEED ?? 1);
const SHOW = Number(process.env.C1_SHOW ?? 0);
const trace = async (script) => (await traceOf(script))[0];

const FUNCTION = `function f(x) { const c = [1, 3, 5, 100, 12, 2, 3, 6, 5, 7, 12, 7, 6, 4], regs = [x]; let p = 0, h = 7, n = 0;
  while (true) switch (c[p++]) { case 1: h = Math.imul(h, 31) + c[p++] | 0; break; case 2: h = h ^ regs[0]; break;
    case 3: n++; h = h * 3 | 0; break; case 5: { const k = c[p++], t = c[p++]; if (regs[0] > k) p = t; break; }
    case 4: return h; case 6: h = h + 1 | 0; if (n < 3) p = 1; break; case 7: h = h * 7 | 0; break; } }`;
// Behind each comparison stands an instruction that runs nowhere else, and then the next comparison.
const DEEP = `function g(x) { const regs = [x], c = [1, 3, 2, 1, 4, 2, 3, 1, 5, 2, 1, 8, 3, 5, 100, 16, 4, 7, 1, 2, 5, 1000, 23, 4, 8, 2, 1, 6,
    5, 9000, 32, 4, 9, 2, 4]; let p = 0, h = 7;
  while (true) switch (c[p++]) { case 1: h = Math.imul(h, 31) + c[p++] | 0; break; case 2: h = h ^ regs[0]; break;
    case 3: h = h * 3 | 0; break; case 4: return h; case 5: { const k = c[p++], t = c[p++]; if (regs[0] > k) p = t + 1; break; }
    case 7: h = h * 5 | 0; break; case 8: h = h - regs[0] | 0; break; case 9: h = h << 2; break; } }`;
const CASES = {
  'a program with two more ways': [`${FUNCTION}\nf(9)`, /^$/],
  'the second call': [`${FUNCTION}\n[1].map(() => 0); f(9)`, /^$/],
  'comparisons behind comparisons': [`${DEEP}\ng(9)`, /^$/, 2],
  'a program without another way': [
    `(function (x) { const c = [1, 3, 2, 1, 4, 3, 1, 9, 4]; let p = 0, h = 7; while (true) switch (c[p++]) {
      case 1: h = Math.imul(h, 31) + c[p++] | 0; break; case 2: h ^= x; break; case 3: h = h * 3 | 0; break;
      case 4: return h; } })(9)`,
    /led it anywhere else/,
  ],
};
for (const [name, [script, why, rounds = 0]] of Object.entries(CASES))
  test(`the same ways are added to ${name}`, { skip, timeout: 300_000 }, async (t) => {
    const found = await differenceOfMoreWays(await trace(script), trace, resultOf);
    t.diagnostic(`${found.rounds} traces, ${found.inputs ?? 0} other inputs. ${found.why ?? ''}`);
    assert.equal(found.difference, null);
    assert.match(found.why ?? '', why);
    assert.ok(found.rounds >= rounds, 'it was to need more traces');
  });

// Nobody answers with a wider trace here, so the first further one shows that it does not help.
test('the same is said when more inputs do not help', { skip, timeout: 300_000 }, async () => {
  const records = await trace(`${FUNCTION}\nf(9)`);
  const found = await differenceOfMoreWays(records, () => records, resultOf);
  assert.equal(found.difference, null);
  assert.equal(found.why, 'more inputs did not make it wider');
});

const randomFrom = (seed) => {
  let state = seed;
  return (n) => {
    state = (Math.imul(state, 1103515245) + 12345) >>> 0;
    return Math.floor((state / 2 ** 32) * n);
  };
};
test('the same ways are added to random scripts', { skip, timeout: 3_600_000 }, async (t) => {
  const seen = new Map();
  const differ = [];
  for (let seed = SEED; seed < SEED + COUNT; seed++) {
    const script = randomBeginning(randomFrom(seed * 7919));
    const records = await trace(script).catch((error) => {
      // A script can fail before its VM begins.
      if (!/TypeError|ReferenceError|RangeError/.test(error.message)) throw error;
    });
    if (!records) continue;
    const { why, rounds, difference } = await differenceOfMoreWays(records, trace, resultOf);
    const key = why ?? `wider after ${rounds}`;
    seen.set(key, (seen.get(key) ?? 0) + 1);
    if (!difference) continue;
    differ.push(seed);
    if (differ.length <= SHOW) t.diagnostic(`${seed}\n${script}\n${difference}`);
  }
  t.diagnostic(JSON.stringify([...seen]));
  assert.deepEqual(differ, []);
});
