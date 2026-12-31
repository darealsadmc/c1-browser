// core/src/flow makes the same of random programs as src/flow.js: the same statements in the same order, the same
// places that have to be right at the beginning, and the same parameters of functions.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { dropUnseen, inOrder, interfaces } from '../src/flow.js';
import { pushes } from '../src/decompile.js';
import { withHeld } from '../src/held-values.js';
import { structure } from '../src/structure.js';
import { programOf as built, skip } from './core.js';
import { OWN, SHARED } from './flow-programs.js';
import {
  carried,
  cases,
  EVALUATED,
  joined,
  shorter,
  shortest,
  startOf,
  withoutLoops,
  writtenAs,
} from './flow-shortened.js';

const GIVEN = [
  [
    ['var', 'r0'],
    ['num', 24],
  ],
]; // What a place always holds, for src/held-values.js
const COUNT = Number(process.env.C1_COUNT ?? 2500);
const SEED = Number(process.env.C1_SEED ?? 1);

/** Formulas as src/bin/c1-compare.rs reads them */
function told(v) {
  if (Array.isArray(v)) return v[0] === 'num' && v.length > 3 ? ['num', told(v[1])] : v.map(told);
  if (v === undefined) return { u: 0 };
  if (typeof v === 'number' && (!Number.isFinite(v) || Object.is(v, -0)))
    return { n: Object.is(v, -0) ? '-0' : `${v}` };
  return v;
}
function toldEnd(end) {
  const pcs = end.pcs?.length ? { pcs: end.pcs } : {};
  if (end.test) return { test: told(end.test), yes: toldEnd(end.yes), no: toldEnd(end.no), ...pcs };
  const { go, back, returns } = end;
  return { ...(go !== undefined && { go }), ...(back && { back }), ...(returns && { returns: told(returns) }), ...pcs };
}
const toldStatement = ({ to, f, kept, wild, fn, flag, push, pcs }) => ({
  to: told(to),
  f: told(f),
  ...(kept && { kept }),
  ...(wild && { wild }),
  ...(fn !== undefined && { fn }),
  ...(flag && { flag: told(flag) }),
  ...(push && { push: told(push) }),
  pcs,
});
/** Nested code of src/structure.js */
const toldCode = (list) =>
  list.map(({ plain, test, yes, no, loop, block, cases, pcs, ...one }) => {
    const from = pcs?.length ? { pcs } : {};
    if (plain) return { plain: toldStatement(plain) };
    if (test) return { test: told(test), yes: toldCode(yes), no: toldCode(no), ...from };
    if (block) return { block: toldCode(block), label: one.label };
    if (cases) return { entry: one.entry, cases: cases.map(({ id, list }) => ({ id, list: toldCode(list) })) };
    if (one.returns || one.back) return toldEnd({ ...one, pcs });
    if (!loop) return one;
    const until = one.until ? { until: told(one.until) } : {};
    return { loop: toldCode(loop), label: one.label, ...(one.while && { while: told(one.while) }), ...until, ...from };
  });
const toldBlocks = (blocks) =>
  blocks.map(({ id, body, end }) => ({ id, body: body.map(toldStatement), end: toldEnd(end) }));
const toldAll = ({ functions }) => [...functions.values()].map(toldBlocks);
const inPushes = (blocks) => blocks.map((b) => ({ ...b, body: pushes(b.body) }));
const places = (all) => all.map((f) => JSON.stringify(told(f)));

function lineOf({ entry, functions }, effects, same) {
  const all = [...functions].map(([id, blocks]) => ({
    id,
    entry: id === 'main' ? entry : id,
    blocks: toldBlocks(blocks),
  }));
  const pairs = effects.map(({ to, f }) => [told(to), told(f)]);
  return JSON.stringify({
    functions: all,
    own: OWN,
    shared: SHARED,
    same,
    effects: pairs,
    evaluated: EVALUATED,
    given: GIVEN,
  });
}
function fromJavaScript(program, effects, same) {
  const isSame = (a, b) => [a, b].every((f) => same.some((g) => JSON.stringify(f) === JSON.stringify(g)));
  const started = startOf(program, isSame);
  let helpers = 100;
  // Written down now, because the effects are statements that become shorter later
  const order = inOrder(effects, () => ['var', `t${++helpers}`], started.places).map(({ to, f }) => [
    told(to),
    told(f),
  ]);
  const once = {
    ...started,
    functions: new Map([...started.functions].map(([id, blocks]) => [id, structuredClone(blocks)])),
  };
  shorter({ ...once, places: startOf({ ...once, functions: new Map(once.functions) }, isSame).places });
  const { live } = shortest(started);
  const faces = [...interfaces(started.functions, started.entry).values()];
  return {
    held: [...once.functions.values()].map((blocks) => {
      const known = withHeld(blocks, new Map(GIVEN.map(([to, f]) => [JSON.stringify(to), f[1]])));
      return known && { blocks: [toldBlocks(known.blocks)], orders: [...known.orders].sort().reverse() };
    }),
    order,
    first: toldAll(once),
    live: places([...live.values()]).sort(),
    faces: faces.map(({ takes, gives }) => [takes.map(told), gives.map(told)]),
    went: dropUnseen(started.functions, started.places, new Set(), live),
    last: toldAll(started),
    begins: places([...joined(started, started.places, live).values()]).sort(),
    joined: toldAll(started),
    pushed: toldAll({ functions: new Map([...started.functions].map(([id, blocks]) => [id, inPushes(blocks)])) }),
    run: (withoutLoops(started, started.places), toldAll(started)),
    carried: (carried(started, started.places), toldAll(started)),
    nested: [...started.functions].map(([id, blocks]) =>
      toldCode(structure(blocks, id === 'main' ? program.entry : id)),
    ),
  };
}

test('random programs become the same in Rust', { skip }, () => {
  const folder = mkdtempSync(path.join(os.tmpdir(), 'c1-flow-'));
  try {
    const all = [...cases(SEED, COUNT)].map(({ seed, program }) => {
      const written = writtenAs(program);
      const effects = [...program.functions.values()].flat().flatMap((b) => b.body).filter((s) => !s.kept && s.to[0] !== 'unused').slice(0, 5); // prettier-ignore
      const same =
        seed % 5
          ? []
          : [
              ['var', 'mem'],
              ['var', 'heap'],
            ]; // Views of the same bytes
      return { seed, written, line: lineOf(program, effects, same), says: fromJavaScript(program, effects, same) };
    });
    const file = path.join(folder, 'lines');
    writeFileSync(file, all.map(({ line }) => line).join('\n'));
    const out = execFileSync(built('c1-compare'), ['flow', file], { encoding: 'utf8', maxBuffer: 1 << 29 }).split('\n');
    const wrong = [];
    for (const [n, { seed, written, says }] of all.entries()) {
      const mine = JSON.parse(out[n]);
      for (const what of ['live', 'begins']) mine[what] = mine[what].map((f) => JSON.stringify(f)).sort();
      for (const what of Object.keys(says))
        if (JSON.stringify(mine[what]) !== JSON.stringify(says[what])) {
          wrong.push({ seed, what, written, says: JSON.stringify(says[what]), mine: JSON.stringify(mine[what]) });
          break;
        }
    }
    wrong.sort((a, b) => a.written.length - b.written.length);
    const shown = wrong
      .slice(0, 3)
      .map((one) => `=${one.seed} ${one.what}\n${one.written}\nJavaScript ${one.says}\nRust       ${one.mine}`);
    assert.equal(wrong.length, 0, `${wrong.length} of ${all.length} differ\n${shown.join('\n\n')}`);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});
