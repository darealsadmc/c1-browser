// The code of random programs in Rust is that of src/decompile.js, letter for letter: every line with the instructions
// it was made of. C1_COUNT and C1_SEED choose others.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { randomFrom } from '../bench/blind/random.js';
import { linesOf, marked } from '../src/decompile.js';
import { num, walk } from '../src/formula.js';
import { programOf as built, skip } from './core.js';
import { SHARED } from './flow-programs.js';
import { cases, shortest, startOf } from './flow-shortened.js';
import { told, toldBlocks } from './told-programs.js';

const COUNT = Number(process.env.C1_COUNT ?? 4000);
const SEED = Number(process.env.C1_SEED ?? 1);
const str = JSON.stringify;
const TEXTS = ['a\nb', '\n', 'one\n\ntwo\n', 'a\u2028"\n\\', 'x\ty', '\ud800\n', 'stopped(1)'];
const CALLED = ['stopped', 'x.stopped', '$missing', 'unexplained', 'functional', 'class', 'function', '{}'];
const NAMES = ['a', 'b1', 'b10', 'b2', 'B2', 'functions', 'classy', 'class$', '_c', 'mem2', '$d'];

/** What random programs of test/flow-programs.js do not have: other ways to write, to fail and to begin a line */
function decorated(program, { below, pick }) {
  const v = (name) => ['var', name];
  const odd = (f) =>
    [
      () => num(pick(TEXTS)),
      () => num(pick(TEXTS)),
      () => ['copy', f],
      () => ['global', pick(CALLED)],
      () => ['invoke', ['global', pick(CALLED)], num(undefined), f],
      () => [pick(['u32', 'i32', 'u8', 'u16', 'i8', 'i16', 'f64']), f],
      () => ['+', v('r0'), ['u8', pick([f, num(-1)])]],
      () => ['call', pick(['map', 'next', 'apply', 'get []', 'join', 'findLast', 'at']), v('mem'), f],
      () => ['new', pick([['global', 'Map'], v('r1')]), f],
      () => ['guest', 'f77'],
      () => Object.assign(num(pick([-3, 4, 'a\nb'])), { 2: 'assumed' }),
      () => ['cell', ['object', 'code'], f],
      () => ['cell', v('stack'), num(below(3))],
    ][below(13)]();
  const signs = ['+', '-', '*', '/', '%', '|', '^', '&', '<<', '>>', '>>>', '**', '&&'];
  const by = () => pick([num(-2), num(3), num(0), Object.assign(num(-2), { 2: 'assumed' }), v('r1')]);
  const changed = (s) => {
    if (below(3)) return s;
    const one = below(2) ? { ...s, f: odd(s.f) } : { ...s, f: [pick(signs), below(4) ? s.to : ['u32', s.to], by()] };
    if (!below(4)) one.to = pick([['unused'], ['cell', v('mem'), num('\0get x')], ['cell', v('stack'), num(1)]]);
    if (!below(4)) one.flag = pick([v('t9'), v('s0')]);
    return one;
  };
  const end = (one) => {
    if (one.test) return { ...one, yes: end(one.yes), no: end(one.no) };
    return below(12) ? one : pick([{ stop: 'why "\n' }, { back: true }, { returns: num(undefined) }, { returns: odd(v('r0')), pcs: [7, 8] }]); // prettier-ignore
  };
  for (const [id, blocks] of program.functions)
    program.functions.set(
      id,
      blocks.map((b, n) => ({ ...b, body: b.body.map(changed), end: end(b.end), ...(below(2) && { pc: n }) })),
    );
  if (!below(3)) for (const s of [...program.functions.values()].flat().flatMap((b) => b.body)) if (below(2)) s.pc = 5;
  return program;
}
/** What the places of a program are called: names as namesFor() gives them, and some without one */
function namesIn(program, { below, pick }) {
  const names = new Map();
  const all = [...program.functions.values()].flat();
  const inEnd = (end) => (end.test ? [end.test, ...inEnd(end.yes), ...inEnd(end.no)] : [end.returns]);
  const formulas = all.flatMap((b) => [...b.body.flatMap((s) => [s.to, s.f, s.flag]), ...inEnd(b.end)]).filter(Boolean);
  for (const f of formulas.flatMap((f) => [...walk(f)])) {
    if (!/^(var|object)$/.test(f[0]) || names.has(str(f)) || !below(4)) continue;
    const kind = f[1] === 'stack' ? 'own' : pick(['list', 'variable', 'own']);
    names.set(str(f), { name: `${pick(NAMES)}${below(3) ? '' : names.size}`, kind, f, isOne: !below(4) });
  }
  return names;
}
function caseOf({ seed, program: given }) {
  const random = randomFrom(seed + 7);
  const { below } = random;
  const program = below(3) ? decorated(given, random) : given;
  if (!below(3)) shortest(startOf(program, () => false));
  for (const one of [...program.functions.values()].flat().flatMap((b) => b.body))
    if (one.push && !below(3)) one.push = ['||', one.push, ['var', 'mem']];
  const names = namesIn(program, random);
  const takes = new Map();
  for (const id of program.functions.keys())
    if (id !== 'main' && below(2))
      takes.set(
        id,
        ['r0', 't2'].slice(below(3)).map((name) => ['var', name]),
      );
  // Which algorithms were found where, and which addresses no step came to
  const statements = [...program.functions.values()].flat().flatMap((b) => b.body);
  const pcs = statements.map((s) => s.pc).filter(Boolean);
  const found = Array.from({ length: below(4) }, (_, n) => ({
    ...{ name: `known ${n}`, sure: random.pick(['certain', 'likely']) },
    pc: below(4) ? random.pick([...pcs, 7e6]) : undefined,
  }));
  const unseen = new Set(pcs.filter(() => !below(6)));
  return { seed, names, takes, found, unseen, entry: program.entry, functions: program.functions };
}
const lineOf = ({ entry, functions, names, takes, found, unseen }) =>
  str({
    functions: [...functions].map(([id, blocks]) => ({
      ...{ id, entry: id === 'main' ? entry : id, blocks: toldBlocks(blocks) },
      ...(takes.has(id) && { takes: takes.get(id).map(told) }),
    })),
    names: [...names.values()].map(({ name, kind, f, isOne }) => [told(f), name, kind, !!isOne]),
    shared: SHARED,
    ...{ found: found.map(({ name, sure, pc }) => [name, sure, pc ?? null]), unseen: [...unseen] },
  });
const fromJavaScript = ({ entry, functions, names, takes, found, unseen }) =>
  marked(linesOf(new Map(functions), entry, names, takes, new Set(SHARED)), found, unseen).map(
    ({ text, pc, pcs = [] }) => [...[text, pc || 0, pcs]],
  );

test('the code of random programs is the same in Rust', { skip }, (t) => {
  const folder = mkdtempSync(path.join(os.tmpdir(), 'c1-lines-'));
  try {
    const all = [...cases(SEED, COUNT)].map(caseOf);
    const lines = all.map(lineOf);
    const says = all.map(fromJavaScript);
    const file = path.join(folder, 'lines');
    writeFileSync(file, lines.join('\n'));
    const out = execFileSync(built('c1-compare'), ['lines', file], { encoding: 'utf8', maxBuffer: 1 << 29 });
    const mine = out.trimEnd().split('\n');
    const wrong = says.flatMap((one, n) => {
      const other = JSON.parse(mine[n]);
      const at = one.findIndex((line, k) => str(line) !== str(other[k]));
      if (at < 0 && one.length === other.length) return [];
      return [`=${all[n].seed} line ${at}\nJavaScript ${str(one.at(at))}\nRust       ${str(other.at(at))}`];
    });
    const text = says.flat().map(([line]) => line);
    const SIGNS = { loop: /while \(/, label: /L\d+: /, 'break to a label': /break L/, 'else if': /else if/, try: /try \{/, switch: /switch \(at/, push: /\.push\(/, pop: /\.pop\(/, 'several lines': / \+$/, accessor: /defineProperty/, 'a function with parameters': /= \(.+\) => \{$/, 'shared ones': /takes /, 'known ones': /certain\)/, 'both notes': /never ran; / }; // prettier-ignore
    const seen = Object.entries(SIGNS).map(([what, sign]) => [what, text.filter((line) => sign.test(line)).length]);
    t.diagnostic(`${all.length} programs, ${text.length} lines, ${str(Object.fromEntries(seen))}`);
    assert.equal(wrong.length, 0, `${wrong.length} of ${all.length} differ\n${wrong.slice(0, 5).join('\n\n')}`);
    for (const [what, n] of seen) assert.ok(n > 0, `the programs have none: ${what}`);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});
