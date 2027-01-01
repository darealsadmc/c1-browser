// Which of two places is taken whose programs nobody could check: the one where more of the work happens, also if it
// gave something that the script did not use as it was, and the other one gave nothing at all.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { traceOf } from '../src/step-traces.js';
import { programOf, vmOf } from './analysis.js';
import { skip as noCore } from './built-core.js';
import { skip as noHook } from './hook.js';

const skip = noHook || noCore;
const CODE = [
  0, 3, 1, 5, 2, 8, 3, 2, 4, 7, 0, 2, 1, 3, 0, 8, 5, 4, 2, 6, 1, 7, 0, 1, 4, 9, 2, 2, 0, 5, 3, 1, 1, 3, 0, 6, 6,
];
// An instruction of the long one starts the short one. What they end with depends on the clock or on a Set that is not
// in the recording, so no result tells which of them is the VM.
const scriptOf = ({ longEnds, shortEnds, end }) => `globalThis.INPUT = [7];
const seen = new Set();
const short = (k) => { const d = [1, 2, 0, 0, 3, 9]; let q = 0;
  const H = [() => { q = k < 900 ? d[q] : q + 1; }, () => { k = k + 2 | 0; }, () => { k = k * 3 | 0; },
    () => { seen.add(k); }];
  while (true) { const o = d[q++]; if (o > 3) { ${shortEnds} } H[o](); } };
const long = (c, x) => { let p = 0, a = x; while (true) switch (c[p++]) {
  case 0: a = a + c[p++] | 0; break; case 1: a = a * c[p++] | 0; break; case 2: a ^= c[p++]; break;
  case 3: a = a << c[p++] | 0; break; case 4: a = a - c[p++] | 0; break; case 5: short(c[p++]); break;
  case 6: ${longEnds} } };
const r = long(${JSON.stringify(CODE)}, INPUT[0]);
${end}`;
const WAYS = {
  'gives a number': { longEnds: 'return a + Date.now();', shortEnds: 'return;', end: "({ text: 'r' + r }).text;" },
  'gives nothing': {
    longEnds: 'seen.add(a); return;',
    shortEnds: 'return k + Date.now();',
    end: "({ text: 'r' + seen.size }).text;",
  },
};
for (const [name, how] of Object.entries(WAYS))
  test(`the longer one of two is taken that ${name}`, { skip, timeout: 120_000 }, async () => {
    const [records] = await traceOf(scriptOf(how));
    const vm = await vmOf(records);
    const { state, candidates } = vm.reading;
    assert.equal(state, 'open');
    const taken = candidates.filter((one) => !one.dropped);
    assert.deepEqual(taken.map(({ kind, times }) => [kind, times]), [['switch', 19]]); // prettier-ignore
    // The short one is there, and nothing speaks against it but that it was not checked either.
    assert.ok(candidates.some((one) => one.dropped?.startsWith('its result could not be checked')));
    assert.match(programOf(vm).code, /\+ 3 \| 0\) \* 5 \| 0\) \^ 8\) << 2/);
  });
