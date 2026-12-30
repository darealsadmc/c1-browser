// Random flattened programs, before and after the clean-up: each gives the same, writes the same down in the same
// order, and throws the same. Give others with C1_SEEDS=from-to.
import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';
import { deobfuscate } from '../src/deobfuscate.js';
import { flatProgram, sumProgram } from './flat-programs.js';
import { inTime } from './in-time.js';

const [FROM, TO] = (process.env.C1_SEEDS ?? '1-200').split('-').map(Number);
const PART = 25; // Programs in one test
const run = (code) => inTime((timeout) => vm.runInNewContext(code, {}, { timeout }));

let opened = 0;
const KINDS = { programs: flatProgram, 'programs with a list for a state,': sumProgram };
for (const [name, make] of Object.entries(KINDS))
  for (let from = FROM; from <= TO; from += PART) check(name, make, from);
function check(name, make, from) {
  const to = Math.min(from + PART - 1, TO);
  test(`${name} ${from} to ${to} do the same after the clean-up`, async () => {
    const wrong = [];
    for (let seed = from; seed <= to; seed++) {
      const { source, kind } = make(seed);
      const before = run(source);
      const { code, counts, notes } = await deobfuscate(source);
      const failed = notes.filter((n) => n.startsWith('the step '));
      let after;
      try {
        after = run(code);
      } catch (e) {
        after = `the script itself: ${e.message}`;
      }
      if (after !== before || failed.length) wrong.push({ seed, kind, before, after, failed });
      opened += counts.unflattened ?? 0;
    }
    assert.deepEqual(wrong, []);
  });
}
// A clean-up that leaves everything as it is would pass too.
test('most of the loops were opened', () => {
  const all = 2 * (TO - FROM + 1);
  assert.ok(opened >= all * 0.9, `${opened} of ${all}`);
});
