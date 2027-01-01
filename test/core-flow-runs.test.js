// A program does the same after everything that core/src/flow does to make it shorter.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { skip } from './core.js';
import { lineOf, shortenedInCore } from './flow-in-core.js';
import { behaviour, SHARED } from './flow-programs.js';
import { cases, writtenAs } from './flow-shortened.js';

const COUNT = Number(process.env.C1_COUNT ?? 3000);
const SEED = Number(process.env.C1_SEED ?? 1);
// Each step works on what the one before it made.
const STEPS = ['last', 'joined', 'run', 'carried'];

const withLists = true;
const read = (v) => {
  if (Array.isArray(v)) return v.map(read);
  if (typeof v !== 'object' || v === null) return v;
  if ('u' in v) return undefined;
  if ('b' in v) return BigInt(v.b);
  if ('n' in v) return Number(v.n);
  return Object.fromEntries(Object.entries(v).map(([name, one]) => [name, read(one)]));
};
const sizeOf = (functions) => [...functions.values()].flat().reduce((sum, b) => sum + b.body.length, 0);

test('random programs do the same when the core made them shorter', { skip }, () => {
  const all = [...cases(SEED, COUNT, { withLists })].flatMap(({ seed, program }) => {
    const does = behaviour(program, { withLists });
    return does ? [{ seed, program, does, line: lineOf(program, [], []) }] : [];
  });
  const wrong = [];
  let [before, after] = [0, 0];
  const shortened = shortenedInCore(
    all.map(({ line }) => line),
    { isRepaired: true },
  );
  for (const [n, made] of shortened.entries()) {
    const { seed, program, does } = all[n];
    const ids = [...program.functions.keys()];
    const functionsOf = (list) => new Map(list.map((blocks, n) => [ids[n], read(blocks)]));
    const unsetBut = (places, functions) => {
      const needed = new Set(places.map((f) => JSON.stringify(f)));
      const isWild = [...functions.values()].flat().some((b) => b.body.some((s) => s.wild));
      return (place) => !isWild && !SHARED.includes(place[1]) && !needed.has(JSON.stringify(place));
    };
    const check = (what, functions, options) => {
      const now = behaviour({ ...program, functions }, { most: 1000, withLists, ...options });
      if (JSON.stringify(now) === JSON.stringify(does)) return;
      wrong.push({ seed, what, does, now, written: writtenAs(program), short: writtenAs({ functions }) });
    };
    for (const what of STEPS) {
      const functions = functionsOf(made[what]);
      check(what, functions, what !== 'last' && { isUnset: unsetBut(made.begins, functions) });
    }
    const last = functionsOf(made.last);
    check('with nothing in places that are not needed', last, { isUnset: unsetBut(made.live, last) });
    const nested = functionsOf(made.nested);
    check('nested', functionsOf(made.carried), { nested: (blocks, first, id) => nested.get(id) });
    before += sizeOf(program.functions);
    after += sizeOf(last);
  }
  wrong.sort((a, b) => a.written.length - b.written.length);
  const told = wrong.slice(0, Number(process.env.C1_SHOW ?? 2)).map((one) => `=${one.seed} ${one.what}\n${one.written}\n--\n${one.short}\n-- does\n${one.does.join('\n')}\n-- now\n${one.now?.join('\n')}`); // prettier-ignore
  assert.equal(wrong.length, 0, `${wrong.length} of ${all.length} programs do something else\n${told.join('\n\n')}`);
  assert.ok(all.length > COUNT / 2 && after < before * 0.9, `${all.length} ran, ${before} statements became ${after}`);
});
