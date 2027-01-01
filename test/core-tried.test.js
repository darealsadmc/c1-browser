// Whole trials with other inputs in Rust beside those of src/trial.js. C1_COUNT=<n> makes so many random scripts,
// C1_SEED=<n> others, C1_SHOW=<n> prints so many that differ.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chooseVm } from '../src/candidates.js';
import { resultOf } from '../src/run-script.js';
import { traceOf } from '../src/step-traces.js';
import { skip as noCore } from './built-core.js';
import { skip as noHook } from './hook.js';
import { randomBeginning } from './random-beginnings.js';
import { differenceOf } from './whole-trials.js';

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
test('whole trials of random scripts are the same', { skip, timeout: 3_600_000 }, async (t) => {
  const seen = { tried: 0, whys: new Map() };
  const differ = [];
  for (let seed = SEED; seed < SEED + COUNT; seed++) {
    const script = randomBeginning(randomFrom(seed * 7919));
    const [records] = await traceOf(script).catch((error) => {
      // A script can fail before its VM begins.
      if (!/TypeError|ReferenceError|RangeError/.test(error.message)) throw error;
      return [];
    });
    if (!records) continue;
    const { chosen } = await chooseVm(records, resultOf);
    if (!chosen?.trial) continue;
    const { difference, said } = await differenceOf(records, chosen, resultOf);
    if (said.why) seen.whys.set(said.why, (seen.whys.get(said.why) ?? 0) + 1);
    else seen.tried++;
    if (!difference) continue;
    differ.push(seed);
    if (differ.length <= SHOW) t.diagnostic(`${seed}\n${script}\n${difference}`);
  }
  t.diagnostic(`${seen.tried} trials, and why there is none: ${JSON.stringify([...seen.whys])}`);
  assert.ok(seen.tried > COUNT / 4, 'too few scripts could be tried');
  assert.deepEqual(differ, []);
});
