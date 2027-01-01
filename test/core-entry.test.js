// Where another input can go into a script, in Rust and in src/trial-entry.js. C1_COUNT=<n> makes so many random
// scripts, C1_SEED=<n> others, C1_SHOW=<n> prints so many that differ.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { decompile } from '../src/decompile.js';
import { explain } from '../src/explain.js';
import { findDispatch, lift } from '../src/lift.js';
import { peeled } from '../src/peel.js';
import { traceOf } from '../src/step-traces.js';
import { entryOf } from '../src/trial-entry.js';
import { skip as noCore } from './built-core.js';
import { skip as noHook } from './hook.js';
import { randomBeginning } from './random-beginnings.js';
import { inRust, saidOf, takenOf } from './trial-entries.js';

const skip = noHook || noCore;
const COUNT = Number(process.env.C1_COUNT ?? 60);
const SEED = Number(process.env.C1_SEED ?? 1);
const SHOW = Number(process.env.C1_SHOW ?? 0);

/** [what the JavaScript says, what Rust says], or null if the script has no program */
async function bothOf(script, isFoundPicked = false) {
  const [records] = await traceOf(script);
  const dispatch = findDispatch(records);
  const lifted = dispatch && lift(records, dispatch);
  if (!lifted?.runs.length) return null;
  const made = decompile(lifted, explain(lifted));
  const { names } = peeled(made, lifted.globals);
  const mine = saidOf(entryOf(records, lifted, made, names, isFoundPicked));
  return [mine, inRust(records, lifted, takenOf(lifted, made, names, isFoundPicked))];
}
const randomFrom = (seed) => {
  let state = seed;
  return (n) => {
    state = (Math.imul(state, 1103515245) + 12345) >>> 0;
    return Math.floor((state / 2 ** 32) * n);
  };
};

test('random scripts take their inputs at the same places', { skip, timeout: 3_600_000 }, async (t) => {
  const seen = { entries: 0, reasons: new Map(), none: 0 };
  const differ = [];
  for (let seed = SEED; seed < SEED + COUNT; seed++) {
    const script = randomBeginning(randomFrom(seed * 7919));
    for (const isFoundPicked of seed % 4 ? [false] : [false, true]) {
      const both = await bothOf(script, isFoundPicked).catch((error) => {
        // A script can fail before its VM begins.
        if (!/TypeError|ReferenceError|RangeError/.test(error.message)) throw error;
        return null;
      });
      if (!both) {
        seen.none++;
        continue;
      }
      const [mine, other] = both;
      if (mine.why) {
        const why = mine.detail?.split('; ')[0].replace(/^.*? is /, '') ?? mine.why;
        seen.reasons.set(why, (seen.reasons.get(why) ?? 0) + 1);
      } else seen.entries++;
      if (JSON.stringify(mine) === JSON.stringify(other)) continue;
      differ.push(seed);
      if (differ.length <= SHOW)
        t.diagnostic(`${seed} ${isFoundPicked}\n${script}\nJS ${JSON.stringify(mine)}\nRS ${JSON.stringify(other)}`);
    }
  }
  const reasons = [...seen.reasons].map(([why, count]) => `${count} ${why}`).join('\n  ');
  t.diagnostic(`${seen.entries} entries, ${seen.none} without a program, and why there is no entry:\n  ${reasons}`);
  assert.ok(seen.entries > COUNT / 4, 'too few scripts have a place for another input');
  assert.ok(seen.none < COUNT / 2, 'too few scripts have a program');
  assert.deepEqual(differ, []);
});
