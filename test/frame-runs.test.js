// A program does the same with functions that have parameters as with a list that all calls keep their frames in.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { answersOf, skip } from './built-core.js';
import { writtenAs } from './flow-programs.js';
import { behaviour, lineOf, programOf, readOpened } from './frame-programs.js';
import { sameAsStored } from './stored.js';

const COUNT = Number(process.env.C1_COUNT ?? 1500);
const SEED = Number(process.env.C1_SEED ?? 1);
const STORED = 600;
const INPUTS = [{ u0: 1, u1: 'in' }, { u0: 0, u1: 3 }, { u0: undefined, u1: -1 }]; // prettier-ignore

const all = Array.from({ length: COUNT }, (_, n) => {
  const seed = SEED * 100_000 + n;
  return { seed, program: programOf(seed) };
});
const lines = all.map(({ program }) => lineOf(program));
const answers = skip ? [] : answersOf('frames', lines);

test('random programs do the same without the list of their frames', { skip }, (t) => {
  const counts = {};
  const wrong = [];
  for (const [n, { seed, program }] of all.entries()) {
    const { way } = program;
    counts[way] ??= { programs: 0, opened: 0 };
    counts[way].programs++;
    const found = readOpened(answers[n], program);
    if (!found) continue;
    counts[way].opened++;
    for (const given of INPUTS) {
      const [before, after] = [behaviour(program, given), behaviour(found, given)];
      if (!before || !after || before.join('\n') === after.join('\n')) continue;
      const written = [program.bodies, found.bodies].map((functions) => writtenAs({ functions }));
      wrong.push({ size: written[0].length, text: `=${seed} ${way} ${JSON.stringify(given)}\n${written.join('\n  --\n')}\n-- does\n${before.join('\n')}\n-- now\n${after.join('\n')}` }); // prettier-ignore
      break;
    }
  }
  t.diagnostic(Object.entries(counts).map(([way, { programs, opened: some }]) => `${way}: ${some} of ${programs}`).join(', ')); // prettier-ignore
  wrong.sort((a, b) => a.size - b.size);
  const shown = wrong.slice(0, Number(process.env.C1_SHOW ?? 1)).map((one) => one.text);
  assert.equal(wrong.length, 0, `${wrong.length} programs do something else\n${shown.join('\n\n')}`);
});
test('the frames are opened as they were', { skip: skip || !!process.env.C1_SEED }, () => {
  sameAsStored('frames', lines.slice(0, STORED), answers.slice(0, STORED));
});
