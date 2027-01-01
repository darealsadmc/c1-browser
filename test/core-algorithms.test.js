// core/src/flow names the same algorithms in random programs as src/algorithms.js, which names them in WASM, with the
// same signs, doubts and places. `C1_SEED` and `C1_COUNT` choose other programs, `C1_ONLY` some names.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { randomFrom } from '../bench/blind/random.js';
import { algorithmsIn } from '../src/algorithms.js';
import { tableNamed, TABLES, valuesOf } from '../src/algorithm-list.js';
import { num } from '../src/formula.js';
import { ALGORITHMS, programsOf } from './algorithm-programs.js';
import { skip } from './built-core.js';
import { saidOf, withSteps } from './named-by-core.js';

const COUNT = Number(process.env.C1_COUNT ?? 6);
const SEED = Number(process.env.C1_SEED ?? 1);
const ONLY = new RegExp(process.env.C1_ONLY ?? '');
const str = JSON.stringify;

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
function compare(all) {
  const mine = saidOf(all);
  const says = all.map((one) => algorithmsIn(one.functions, one.initial).map(toldOf));
  const pairs = all.map(({ about }, n) => ({ about, says: says[n], mine: mine[n] }));
  const wrong = pairs.filter((one) => str(one.mine) !== str(one.says));
  const shown = wrong.slice(0, 3).map((one) => `=${one.about}\nJavaScript ${str(one.says)}\nRust       ${str(one.mine)}`); // prettier-ignore
  assert.equal(wrong.length, 0, `${wrong.length} of ${all.length} differ\n${shown.join('\n\n')}`);
  return says;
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
