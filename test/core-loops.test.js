// core/src/loops takes the loops out of random instructions in the same way as src/unroll.js: the same formulas, the
// same questions and the same that it knows of the loops that stay.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { num } from '../src/formula.js';
import { unroll } from '../src/unroll.js';
import { programOf as built, skip } from './core.js';
import { lineOf, saidBy } from './told-loops.js';
import { instructionOf } from './unroll-programs.js';

const COUNT = Number(process.env.C1_COUNT ?? 4000);
const SEED = Number(process.env.C1_SEED ?? 1);

// What no random instruction has, at a few of them: nobody has to run these, both only have to say the same.
const BENDS = [
  // A round asks what a call in it gave, as `next()` does.
  ({ blocks }) => {
    for (const w of blocks.get('loop')) if (w.calls.length) w.conditions.push([['<', ['result', 0], ['num', 5]], true]);
  },
  // It doubles with every round.
  ({ blocks }) => blocks.get('loop')[0].effects.push({ place: 'big', target: null, f: ['+', BIG, BIG], since: 0 }),
  ({ blocks }) => blocks.get('loop').forEach((w) => delete w.here),
  ({ blocks }) => (blocks.get('loop').at(-1).proven = false),
  ({ n }) => (n.ways[0].proven = false),
  ({ blocks }) => blocks.get('loop')[0].conditions.push([['threw', 0], true]),
  // A read in a round failed, or is a step of its own.
  ({ blocks }) => blocks.get('loop').forEach((w) => w.calls.push({ f: ['cell', num(null), num('x')], isTried: true })),
  ({ blocks }) => blocks.get('loop').forEach((w) => w.calls.push({ f: ['cell', ['object', 'stack'], num(0)] })),
  // A call in a round moves what lies in a list.
  ({ blocks }) => blocks.get('loop').forEach((w) => w.calls.slice(-1).forEach((c) => (c.moves = true))),
  // The address where it goes on lies in memory, and the code behind it is asked for as well.
  ({ blocks }) => {
    const [w] = blocks.get('loop').slice(-1);
    [w.here, w.next] = [['cell', ['var', 'kept'], ['num', 2]], null];
    for (const o of blocks.get('search') ?? []) o.effects.push({ place: 'at', target: null, f: ['here', 3], since: 0 });
  },
];
const BIG = ['var', 'big'];
const bent = (given, seed) => {
  if (seed % 5 === 0) BENDS[(seed / 5) % BENDS.length](given);
  return given;
};
test('the loops of random instructions are taken apart in the same way in Rust', { skip }, (t) => {
  const folder = mkdtempSync(path.join(os.tmpdir(), 'c1-loops-'));
  try {
    const all = [];
    for (let seed = SEED * 100_000; all.length < COUNT; seed++) {
      try {
        const given = instructionOf(seed);
        if (given.n.paths.size) all.push({ seed, given: bent(given, seed) });
      } catch (e) {
        if (e.constructor.name !== 'Unclear') throw e;
      }
    }
    const file = path.join(folder, 'lines');
    writeFileSync(file, all.map(({ given }) => lineOf(given, given.says)).join('\n'));
    let began = performance.now();
    const made = all.map(({ given }) => unroll(given.n, given.blocks, given.lasting, given.tables));
    const mine = performance.now() - began;
    const says = all.map(({ given }, n) => saidBy(made[n], given));
    began = performance.now();
    const options = { encoding: 'utf8', maxBuffer: 1 << 29 };
    const out = execFileSync(built('c1-compare'), ['loops', file], options).split('\n');
    const rust = performance.now() - began;
    t.diagnostic(`JavaScript ${Math.round(mine)} ms, Rust with reading and writing ${Math.round(rust)} ms`);
    const wrong = [];
    for (const [n, { seed }] of all.entries()) {
      const [a, b] = [JSON.stringify(says[n]), JSON.stringify(JSON.parse(out[n]))];
      if (a !== b) wrong.push(`=${seed}\nJavaScript ${a}\nRust       ${b}`);
    }
    const kinds = { decided: 0, recorded: 0, partly: 0, stays: 0 };
    for (const one of says) kinds[!one ? 'stays' : one.known ? 'partly' : one.recorded ? 'recorded' : 'decided']++;
    t.diagnostic(JSON.stringify(kinds));
    assert.ok(Object.values(kinds).every(Boolean), 'one of the ways was never taken');
    wrong.sort((a, b) => a.length - b.length);
    const shown = wrong.slice(0, Number(process.env.C1_SHOW ?? 2)).join('\n\n');
    assert.equal(wrong.length, 0, `${wrong.length} of ${all.length} differ\n${shown}`);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});
