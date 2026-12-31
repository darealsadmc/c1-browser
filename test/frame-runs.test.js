// A program does the same with functions that have parameters as with a list that all calls keep their frames in.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { behaviour, opened, programOf } from './frame-programs.js';
import { writtenAs } from './flow-shortened.js';

const COUNT = Number(process.env.C1_COUNT ?? 1500);
const SEED = Number(process.env.C1_SEED ?? 1);
const INPUTS = [{ u0: 1, u1: 'in' }, { u0: 0, u1: 3 }, { u0: undefined, u1: -1 }]; // prettier-ignore

test('random programs do the same without the list of their frames', (t) => {
  const counts = {};
  const wrong = [];
  for (let seed = SEED * 100_000; seed < SEED * 100_000 + COUNT; seed++) {
    const program = programOf(seed);
    const { way } = program;
    counts[way] ??= { programs: 0, opened: 0 };
    counts[way].programs++;
    const found = opened(program);
    if (!found) continue;
    counts[way].opened++;
    for (const given of INPUTS) {
      const [before, after] = [behaviour(program, given), behaviour({ ...found, entry: program.entry }, given)];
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
