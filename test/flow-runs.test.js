// A program does the same after everything that src/flow.js does to make it shorter.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { dropUnseen } from '../src/flow.js';
import { structure } from '../src/structure.js';
import { behaviour, SHARED } from './flow-programs.js';
import { carried, cases, joined, shortest, startOf, withoutLoops, writtenAs } from './flow-shortened.js';

const COUNT = Number(process.env.C1_COUNT ?? 3000);
const SEED = Number(process.env.C1_SEED ?? 1);

test('random programs do the same when they are shorter', () => {
  const wrong = [];
  let [run, before, after] = [0, 0, 0];
  for (const { seed, program } of cases(SEED, COUNT)) {
    const does = behaviour(program);
    if (!does) continue;
    run++;
    const size = () => [...program.functions.values()].flat().reduce((sum, b) => sum + b.body.length, 0);
    const written = writtenAs(program);
    before += size();
    const { places, live } = shortest(startOf(program));
    after += size();
    const isWild = [...program.functions.values()].flat().some((b) => b.body.some((s) => s.wild));
    const unsetBut = (needed) => (place) => !isWild && !SHARED.includes(place[1]) && !needed.has(JSON.stringify(place));
    const isUnset = unsetBut(live);
    const check = (what, options) => {
      const now = behaviour(program, { most: 1000, ...options });
      if (JSON.stringify(now) !== JSON.stringify(does))
        wrong.push({ seed, what, does, now, written, short: writtenAs(program) });
    };
    check('shorter');
    check('as nested code', { nested: structure });
    check('with nothing in places that are not needed', { isUnset });
    if (dropUnseen(program.functions, places, new Set(), live)) check('without objects that nobody sees');
    const begins = joined(program, places, live);
    check('with its texts joined', { isUnset: unsetBut(begins) });
    withoutLoops(program, places);
    check('with its loops run');
    carried(program, places);
    check('with numbers carried');
  }
  wrong.sort((a, b) => a.written.length - b.written.length);
  const told = wrong.slice(0, Number(process.env.C1_SHOW ?? 2)).map((one) => `=${one.seed} ${one.what}\n${one.written}\n--\n${one.short}\n-- does\n${one.does.join('\n')}\n-- now\n${one.now?.join('\n')}`); // prettier-ignore
  assert.equal(wrong.length, 0, `${wrong.length} of ${run} programs do something else\n${told.join('\n\n')}`);
  assert.ok(run > COUNT / 2 && after < before * 0.9, `${run} ran, ${before} statements became ${after}`);
});
