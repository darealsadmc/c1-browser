// core/src/flow names the same algorithms in random programs as src/algorithms.js, with the same signs, the same doubts
// and the same place. `C1_SEED` and `C1_COUNT` choose other programs, `C1_ONLY` some names.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { randomFrom } from '../bench/blind/random.js';
import { compile } from '../bench/compile.js';
import { programs } from '../bench/programs.js';
import { algorithmsIn } from '../src/algorithms.js';
import { numbersOf } from '../src/algorithm-runs.js';
import { tableNamed, TABLES, valuesOf } from '../src/algorithm-list.js';
import { num } from '../src/formula.js';
import { ALGORITHMS, programsOf } from './algorithm-programs.js';
import { programOf as built, skip } from './core.js';
import { run, skip as noHook } from './hook.js';

const COUNT = Number(process.env.C1_COUNT ?? 6);
const SEED = Number(process.env.C1_SEED ?? 1);
const ONLY = new RegExp(process.env.C1_ONLY ?? '');
const str = JSON.stringify;

/** A formula as src/bin/c1-compare.rs reads it. A place that was a key has only the name of what JSON cannot write. */
function told(v) {
  if (Array.isArray(v) && v[0] === 'num' && v.length > 3) return ['num', v[3] === 'undefined' ? { u: 0 } : { n: v[3] }];
  if (Array.isArray(v)) return v.map(told);
  if (v === undefined) return { u: 0 };
  if (typeof v === 'bigint') return { b: String(v) };
  return v !== null && typeof v === 'object' ? { x: 0 } : v;
}
const toldEnd = ({ test, yes, no, go, returns }) =>
  test ? { test: told(test), yes: toldEnd(yes), no: toldEnd(no) } : { go, ...(returns && { returns: told(returns) }) };
const toldStatement = ({ to, f, pc, wild, fn, flag }) => ({
  to: told(to),
  f: told(f),
  pc,
  ...(wild && { wild }),
  ...(fn !== undefined && { fn }),
  ...(flag && { flag: told(flag) }),
});
const toldBlock = ({ id, pc, body, end }) => ({ id: String(id), pc, body: body.map(toldStatement), end: toldEnd(end) });
const toldStep = ({ pc, stretches }) => [pc, ...stretches[0].effects.map(({ v, target }) => [v, target])];
/** What src/algorithms.js takes, with the steps of a recording, as src/bin/c1-compare.rs reads it */
function lineOf({ functions, initial }) {
  return str({
    functions: functions.map(({ name, blocks, steps, given }) => ({
      id: String(name),
      entry: blocks[0]?.id ?? '',
      blocks: blocks.map(toldBlock),
      ...(steps && { steps: steps.map(toldStep) }),
      given: [...(given ?? [])].map(([place, v]) => [told(JSON.parse(place)), v]),
    })),
    cells: [...initial.cells].map(([place, v]) => {
      const [, id, key] = /^(\d+)\.(\d+)$/.exec(place) ?? [];
      return id === undefined ? [null, null, told(v)] : [Number(id), Number(key), told(v)];
    }),
  });
}
const toldOf = (a) => [
  [a.name, a.sure],
  a.found,
  a.missing,
  a.changed.map(({ entry, expected, is }) => [entry ?? null, [expected, is]]),
  a.compared === undefined ? [] : [a.compared],
  a.notCompared ?? [],
  a.pc ?? null,
  a.in ?? null,
  a.object ?? null,
];
/** The steps from which numbersOf() makes the numbers of a run again */
const stepsOf = ({ values, lines }) => [
  { pc: -1, stretches: [{ effects: [...values].map((v) => ({ v, target: false })) }] },
  ...[...lines].flatMap(([pc, times]) =>
    times.map((list) => ({ pc, stretches: [{ effects: list.map((v) => ({ v: v | 0, target: true })) }] })),
  ),
];
const withSteps = ({ functions, ...program }) => ({
  ...program,
  functions: functions.map((f) => {
    if (!f.run) return f;
    const steps = stepsOf(f.run);
    return { ...f, steps, numbers: () => numbersOf(steps) };
  }),
});

/** `all`: programs, or { about, line, says } for one that was read already */
function compare(all) {
  const folder = mkdtempSync(path.join(os.tmpdir(), 'c1-algorithms-'));
  try {
    const file = path.join(folder, 'lines');
    writeFileSync(file, all.map((one) => one.line ?? lineOf(one)).join('\n'));
    const out = execFileSync(built('c1-compare'), ['algorithms', file], { encoding: 'utf8', maxBuffer: 1 << 29 });
    const mine = out.trimEnd().split('\n').map((line) => JSON.parse(line)); // prettier-ignore
    assert.equal(mine.length, all.length);
    const says = all.map((one) => one.says ?? algorithmsIn(one.functions, one.initial).map(toldOf));
    const pairs = all.map(({ about }, n) => ({ about, says: says[n], mine: mine[n] }));
    const wrong = pairs.filter((one) => str(one.mine) !== str(one.says));
    const shown = wrong.slice(0, 3).map((one) => `=${one.about}\nJavaScript ${str(one.says)}\nRust       ${str(one.mine)}`); // prettier-ignore
    assert.equal(wrong.length, 0, `${wrong.length} of ${all.length} differ\n${shown.join('\n\n')}`);
    return says;
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

for (const name of Object.keys(ALGORITHMS).filter((x) => ONLY.test(x))) {
  test(`${name} is the same in Rust`, { skip }, () => {
    const all = [...programsOf(SEED, COUNT, name)].map((p) => withSteps({ ...p, about: `${name} ${p.seed}` }));
    const says = compare(all);
    assert.ok(
      says.filter((found) => found.some(([[is]]) => is.includes(name))).length >= all.length / 3,
      'it is found',
    );
  });
}

// Several in one program, numbers that a place always holds, and functions of the same recording
test('programs with several algorithms are the same in Rust', { skip }, () => {
  const names = Object.keys(ALGORITHMS).filter((name) => !/TEA/.test(name)); // These take the longest
  const all = Array.from({ length: COUNT * 4 }, (_, n) => {
    const { below, pick } = randomFrom(SEED + n);
    const one = (k) => [...programsOf(SEED + n * 7 + k, 1, pick(names))];
    const some = Array.from({ length: 2 + below(2) }, (_, k) => one(k)).flat();
    const functions = some.flatMap((p, k) => p.functions.map((f) => ({ ...f, name: `${f.name} of ${k}` })));
    // The first constants of some become places of the machine that nothing writes to.
    const given = new Map();
    const hidden = (f) => {
      if (f[0] !== 'num') return f.map((x) => (Array.isArray(x) ? hidden(x) : x));
      if (typeof f[1] !== 'number' || given.size > 9 || below(3)) return f;
      const place = ['cell', ['var', 'given'], num(given.size)];
      given.set(str(place), below(2) ? f[1] : String(f[1]));
      return place;
    };
    if (below(2)) for (const f of functions) for (const b of f.blocks) for (const s of b.body) s.f = hidden(s.f);
    const cells = new Map(some.flatMap((p, k) => [...p.initial.cells].map(([place, v]) => [`${k}${place}`, v])));
    cells.set('9.length', 0x9e3779b9);
    return withSteps({ functions: functions.map((f) => ({ ...f, given })), initial: { cells }, about: `several ${SEED + n}` });
  }); // prettier-ignore
  const says = compare(all);
  assert.ok(says.filter((found) => found.length > 1).length >= all.length / 3, 'several are found');
});

test('distances in lists are the same in Rust', { skip }, () => {
  const [x, by] = [
    ['var', 'x'],
    ['var', 's'],
  ];
  const [left, right] = [['<<', x, by], ['>>>', x, ['-', num(32), by]]]; // prettier-ignore
  const MD5 = [0x67452301, 0xefcdab89, 0x98badcfe, 0x10325476, ...valuesOf(tableNamed('MD5'))].map(num);
  const turns = [7, 12, 17, 22, 5, 9, 14, 20, 4, 11, 16, 23, 6, 10, 15, 21];
  const lists = [turns, turns.with(0, 5).with(4, 7), turns.with(0, 8), turns.with(3, 32), turns.slice(0, 3)];
  const all = [[left, right], [left], [right]].flatMap((shifts) =>
    lists.map((list, n) => {
      const body = [...MD5, ...shifts].map((f, pc) => ({ to: ['var', `v${pc}`], f, pc }));
      const cells = new Map(list.map((v, k) => [`7.${k}`, v]));
      const functions = [{ name: 'f', blocks: [{ id: 'b', pc: 0, body, end: {} }] }];
      return { functions, initial: { cells }, about: `list ${n}, ${shifts.length} shifts` };
    }),
  );
  const missing = compare(all).map(([[, , missing]]) => missing.length);
  assert.deepEqual(missing.slice(0, 3), [0, 1, 1]);
  assert.ok(missing.slice(3).every((count) => count > 3));
});

test('tables are the same in Rust, whole, in part and changed', { skip }, () => {
  const all = Array.from({ length: COUNT * 30 }, (_, n) => {
    const { below, pick } = randomFrom(SEED + n);
    const cells = new Map();
    for (let id = 0; id <= below(3); id++) {
      const values = valuesOf(pick(TABLES));
      const [share, wrong] = [1 + below(4), pick([0, 0, 40, 5, 3])];
      for (const [k, v] of values.entries()) {
        if (below(4) >= share) continue;
        const is = wrong && !below(wrong) ? v ^ (1 << below(32)) : v;
        cells.set(`${id + 3}.${k}`, below(2) ? is | 0 : is);
      }
    }
    return { functions: [], initial: { cells }, about: `tables ${SEED + n}` };
  });
  const says = compare(all);
  for (const { name } of TABLES)
    assert.ok(COUNT < 6 || says.some((found) => found.some(([[is]]) => is.startsWith(name))), name);
});

// What the decompiler makes of real machines, whose blocks have more in them than the random programs.
test('decompiled programs are the same in Rust', { skip: skip || noHook }, async (t) => {
  const heard = [];
  let about = '';
  globalThis.algorithmsOfTheTest = (functions, initial) => {
    const steps = functions.map((f) => stepsOf(f.numbers()));
    const line = lineOf({ functions: functions.map((f, n) => ({ ...f, steps: steps[n] })), initial });
    const found = algorithmsIn(functions, initial);
    heard.push({ about, line, says: found.map((a) => toldOf({ ...a, in: a.in && String(a.in) })) });
    return found;
  };
  const listener = 'export const algorithmsIn = (...given) => globalThis.algorithmsOfTheTest(...given);';
  const hooks = registerHooks({
    resolve: (name, context, next) =>
      name === './algorithms.js' && context.parentURL?.endsWith('/src/decompile.js')
        ? { url: `data:text/javascript,${listener}`, shortCircuit: true }
        : next(name, context),
  });
  t.after(() => {
    hooks.deregister();
    delete globalThis.algorithmsOfTheTest;
  });
  const { decompile } = await import('../src/decompile.js');
  const { explain } = await import('../src/explain.js');
  const { lift } = await import('../src/lift.js');
  const look = async (name, code, seen, options) => {
    about = `${name} ${str(options)}`;
    const { recording } = await run(compile(code, { merged: true, ...options }).source(seen), true, null, ['--steps']);
    const lifted = lift(recording.records);
    decompile(lifted, explain(lifted));
  };
  for (const [name, { code, seen }] of Object.entries(programs)) {
    await look(name, code, seen, { seed: 6 });
    if (name !== 'sort') await look(name, code, seen, { seed: 23, inText: true }); // src/instructions.js throws there
  }
  const { fnv1a, murmur3 } = programs;
  const halves = (x, c) => `((${x} & 65535) * ${c} + ((((${x} >>> 16) * ${c}) & 65535) << 16)) & -1`;
  const byHalves = (code) => code.replace(/Math\.imul\((\w), (0x\w{6,})\)/g, (_, x, c) => halves(x, Number(c)));
  const shifts = 'h + (h << 1) + (h << 4) + (h << 7) + (h << 8) + (h << 24)';
  await look('FNV-1a by halves', byHalves(fnv1a.code), fnv1a.seen, {});
  await look('MurmurHash3 by halves', byHalves(murmur3.code), murmur3.seen, {});
  await look('FNV-1a by shifts', fnv1a.code.replace('Math.imul(h, 0x01000193)', shifts), fnv1a.seen, {});
  const says = compare(heard);
  assert.equal(heard.length, Object.keys(programs).length * 2 + 2);
  assert.ok(says.filter((found) => found.some(([[, sure]]) => sure === 'strong')).length >= heard.length / 2);
});
