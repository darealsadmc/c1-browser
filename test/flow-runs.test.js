// A program does the same after everything that core/src/flow does to make it shorter. C1_COUNT=<n> makes so many
// programs, C1_SEED=<n> others; C1_SHOW=<n> shows so many that do something else.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { num } from '../src/formula.js';
import { answersOf, skip } from './built-core.js';
import { behaviour, cases, lineOf, SHARED, writtenAs } from './flow-programs.js';
import { read, readBlocks, readCode } from './read-told.js';
import { sameAsStored } from './stored.js';
import { told } from './told-programs.js';

const COUNT = Number(process.env.C1_COUNT ?? 3000);
const SEED = Number(process.env.C1_SEED ?? 1);
const isUsual = !process.env.C1_SEED;
const STORED = 1000;
const withLists = true;
const textOf = JSON.stringify;

const all = [...cases(SEED, COUNT, { withLists })].map((one) => ({ ...one, line: lineOf(one.program, one.seed) }));
const answers = skip ? [] : answersOf('flow', all.map(({ line }) => line), { C1_REPAIRED: '1' }); // prettier-ignore
const sizeOf = (functions) => [...functions.values()].flat().reduce((sum, b) => sum + b.body.length, 0);

test('random programs do the same when they are shorter', { skip }, (t) => {
  const wrong = [];
  const counts = { run: 0, before: 0, after: 0, dropped: 0 };
  for (const [n, { seed, program }] of all.entries()) {
    const does = behaviour(program, { withLists });
    if (!does) continue;
    counts.run++;
    const says = answers[n];
    const ids = [...program.functions.keys()];
    const madeOf = (each, reads) => new Map(each.map((one, k) => [ids[k], reads(one)]));
    const isWild = [...program.functions.values()].flat().some((b) => b.body.some((s) => s.wild));
    const unsetBut = (needed) => {
      const all = new Set(needed.map((f) => textOf(read(f))));
      return (place) => !isWild && !SHARED.includes(place[1]) && !all.has(textOf(place));
    };
    const check = (what, { functions = madeOf(says[what], readBlocks), ...options } = {}) => {
      const now = behaviour({ ...program, functions }, { most: 1000, withLists, ...options });
      if (textOf(now) !== textOf(does))
        wrong.push({ seed, what, does, now, written: writtenAs(program), short: writtenAs({ functions }) });
      return functions;
    };
    check('first');
    const last = check('last', { isUnset: unsetBut(says.live) });
    check('joined', { isUnset: unsetBut(says.begins) });
    check('pushed');
    check('run');
    const functions = check('carried');
    check('nested', { functions, nested: madeOf(says.nested, readCode) });
    counts.before += sizeOf(program.functions);
    counts.after += sizeOf(last);
    if (says.went) counts.dropped++;
  }
  t.diagnostic(textOf(counts));
  wrong.sort((a, b) => a.written.length - b.written.length);
  const shown = wrong.slice(0, Number(process.env.C1_SHOW ?? 2)).map((one) => `=${one.seed} ${one.what}\n${one.written}\n--\n${one.short}\n-- does\n${one.does.join('\n')}\n-- now\n${one.now?.join('\n')}`); // prettier-ignore
  assert.equal(
    wrong.length,
    0,
    `${wrong.length} times one of ${counts.run} does something else\n${shown.join('\n\n')}`,
  );
  assert.ok(counts.run > COUNT / 2 && counts.after < counts.before * 0.9 && counts.dropped, textOf(counts));
});

// How short a program gets, which variables it keeps and in which order it writes is nothing that a run shows.
test('random programs become as short as they were', { skip: skip || !isUsual }, () => {
  const few = all.slice(0, STORED);
  sameAsStored('flow', few.map(({ line }) => line), answers.slice(0, STORED)); // prettier-ignore
});
test('a value that a place always holds is written there', { skip }, () => {
  const text = textOf(told(num(24)));
  assert.ok(answers.some(({ held }) => held.some((one) => one && textOf(one.blocks).includes(text))));
});
