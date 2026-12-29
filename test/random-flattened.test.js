// Random flattened programs, before and after the clean-up: each gives the same, writes the same down in the same
// order, and throws the same. Give others with C1_SEEDS=from-to.
import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';
import { deobfuscate } from '../src/deobfuscate.js';
import { flatProgram } from './flat-programs.js';

const [FROM, TO] = (process.env.C1_SEEDS ?? '1-200').split('-').map(Number);
const PART = 25; // Programs in one test
const run = (code) => vm.runInNewContext(code, {}, { timeout: 2000 });

let opened = 0;
for (let from = FROM; from <= TO; from += PART) {
  const to = Math.min(from + PART - 1, TO);
  test(`programs ${from} to ${to} do the same after the clean-up`, async () => {
    const wrong = [];
    for (let seed = from; seed <= to; seed++) {
      const { source, kind } = flatProgram(seed);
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
  assert.ok(opened >= (TO - FROM + 1) * 0.9, `${opened} of ${TO - FROM + 1}`);
});
