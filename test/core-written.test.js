// All instructions of random VMs, also those that no step reached, where each of them goes, and which lists are used
// for nothing but their entries: the core compared with src/decompile.js. random-lifts.js says what can be set.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compile } from '../bench/compile.js';
import { blocksOf, namesFor, needsOf, ownLists, writtenOf } from '../src/decompile.js';
import { explain } from '../src/explain.js';
import { UNKNOWN, walk } from '../src/formula.js';
import { Places } from '../src/flow.js';
import { Guests } from '../src/guests.js';
import { addressLists, functionsOf, instructionsOf } from '../src/instructions.js';
import { NamedFunctions } from '../src/named-functions.js';
import { nameScopes } from '../src/scope-copies.js';
import { skip as noCore } from './core.js';
import { skip } from './hook.js';
import { compareLifts, stackVm } from './random-lifts.js';
import { waysOf } from './told-instructions.js';
import { fresh, liftOf, valueOf } from './told-lifts.js';
import { told, toldBlocks, toldText } from './told-programs.js';

const lineOf = (lifted) =>
  liftOf(fresh(lifted), {
    programs: lifted.programs.map(({ object, elements }) => ({ object, numbers: elements.map(valueOf) })),
    read: lifted.steps.map(({ read }) => valueOf(read.v)),
  });
// The input goes one way at each choice behind the loop, and the other sides are only in the program.
const HALF = `function f(n, m) { let k = m * 3 - 1;
  for (let i = 0; i < 2; i++) { k = k + i; } if (n > 100) { n = n - 50 * m; k = k + 7; } else { n = n + k; }
  while (n > 40) { n = n - k * 2; if (k < 0) { n = 0; } } return n * 7 + k; }`;
const HALVES = Object.entries({ list: {}, merged: { merged: true }, text: { inText: true } }).flatMap(([name, how]) =>
  [1, 2, 3].map((seed) => [`half/${name} ${seed}`, compile(HALF, { seed, ...how }).source([seed * 30, 4])]),
);
// The same with a stack: 11 adds as many numbers of the program as it says, 12 takes one or two off the stack, 13 is
// what its number is, 14 writes twice, 15 jumps if there is more than 5, 16 goes round a loop.
const more = `case 11: { let n = C[p++], s = 0; while (n--) s += C[p++]; S.push(s); break; }
  case 12: { const n = S.pop(); if (n > 5) S.pop(); S.push(n * C[p++]); break; }
  case 13: S.push(C[p - 1] + C[p++]); break;
  case 14: { const n = S.pop(); S.push(n); S[S.length - 1] = n + 1; S.push(C[p++]); break; }
  case 15: { const to = C[p++]; if (S.pop() > 5) p = to; break; }
  case 16: { let s = 0; for (let i = C[p++]; i > 0; i--) s += i; S.push(s); break; }`;
// Every handler runs in each of its ways. Then the stack has one entry.
const BEFORE = [
  1, 9, 15, 4, 1, 2, 15, 8, 1, 4, 11, 2, 8, 9, 12, 3, 1, 2, 12, 5, 13, 1, 14, 3, 3, 3, 3, 16, 2, 16, 3, 3, 3,
];
const FIRST = BEFORE.length;
// What is jumped over, and what is behind it. A text stands for an address: `<` for the beginning of this part, `>`
// for its end.
const JUMPED = {
  'other numbers in a loop': [[11, 3, 1, 2, 3, 3, 9], [11, 2, 8, 9, 3, 9]],
  'other rounds of a loop': [[16, 4, 3, 9], [9]],
  'another height at the end': [[1, 8, 2, 1, 15, '>', 9], [1, 3, 3, 9]],
  'a height that a value decides': [[1, 7, 12, 2, 3, 9], [9]],
  'its own number': [[13, 2, 13, 3, 3, 3, 9], [9]],
  'two writes to a height': [[14, 4, 14, 5, 3, 3, 9], [14, 1, 3, 9]],
  'behind the end of the program': [[1, 2, 15, 500, 9], [9]],
  'an opcode that never ran': [[1, 2, 10, 9], [9]],
  'a number that is no opcode': [[1, 2, 99, 9], [9]],
  'a hole as an operand': [[1, undefined, 3, 9], [9]],
  'a hole as an opcode': [[1, 2, undefined, 9], [9]],
  'a way back to where it was': [[1, 9, 15, '<', 9], [9]],
  'a way back with more on the stack': [[1, 9, 1, 9, 15, '<', 9], [9]],
}; // prettier-ignore
// Also with a stack whose height is a variable, which is a number in the code
const withTop = (source) =>
  source
    .replace('const S = [];', 'const S = []; let t = 0;')
    .replaceAll('S.pop()', 'S[--t]')
    .replaceAll('S.length', 't')
    .replaceAll(/S\.push\(([^;{]*?)\);/g, 'S[t++] = $1;');
const JUMPS = Object.entries(JUMPED).flatMap(([name, [over, behind]]) => {
  const goals = { '<': FIRST, '>': FIRST + 4 + over.length };
  const code = [...BEFORE, 2, 0, 15, '>', ...over, ...behind].map((x) => goals[x] ?? x);
  const source = stackVm(code, { more });
  return [
    [name, source],
    [`${name}, with a height`, withTop(source)],
  ];
});
const SEEN = { unseen: 0, left: 0, stopped: 0, own: 0 };

function foundIn(lifted) {
  const guests = new Guests(lifted, 0);
  const explained = explain(lifted);
  const made = instructionsOf(lifted, explained, guests.main.runs, guests);
  const { found, visits, pointers, fixed: tables, live, untried, run } = made;
  const { operands } = explained;
  const isSame = (values) => values.size === 1 && !values.has(UNKNOWN);
  const fixed = pointers.filter((p) => [...found.values()].every((n) => isSame(n.pointers.get(p))));
  const functions = functionsOf(visits, operands);
  const lists = functions ? addressLists(explained) : new Set();
  const outputs = [...run.outputs.values()];
  const about = { live, fixed, operands, functions, lists, tables, leave: () => {}, outputs, byteAt: untried.byteAt };
  const before = found.size;
  const written = writtenOf(made, about, { lifted, explained });
  const own = [...ownLists(written)].map(toldText);
  const ends = written.flatMap((b) => b.ways.map((w) => w.end));
  SEEN.unseen += found.size - before;
  SEEN.left += ends.filter(({ go }) => go !== undefined && !found.has(go)).length;
  SEEN.stopped += ends.filter(({ stop }) => stop?.includes('something can be different')).length;
  SEEN.own += own.length;
  const said = written.map((b) => [b.id, b.count, waysOf(found.get(b.id), b), b.unexplained?.next ?? null]);
  return {
    written: said,
    own: own.map((f) => JSON.stringify(f)).sort().map((f) => JSON.parse(f)), // prettier-ignore
    unseen: found.size - before,
    ...named(lifted, made, written, { fixed, shared: guests.shared }),
  };
}
const str = JSON.stringify;
const sorted = (all) => all.map((one) => str(one)).sort().map((one) => JSON.parse(one)); // prettier-ignore
// What two functions call the same places, and what each finds there when it begins
function named(lifted, { fixed: tables, starts, initial, run }, written, { fixed, shared }) {
  nameScopes(written, tables, starts.map((s) => s.initial.cells), lifted.steps); // prettier-ignore
  const own = ownLists(written);
  const ways = written.flatMap((b) => b.ways);
  const effects = ways.flatMap((w) => w.effects);
  const formulas = ways.flatMap((w) => [
    ...w.conditions.map(([f]) => f),
    ...w.calls,
    ...w.effects.flatMap(({ to, f }) => [to, f]),
    ...(w.end.returns ? [w.end.returns] : []),
  ]);
  const targets = new Set(effects.map(({ to }) => str(to)));
  const live = new Set(ways.flatMap((w) => w.conditions.flatMap(([f]) => [...walk(f)].map((g) => str(g)))));
  const naming = {
    taken: new Set(),
    common: new Map(),
    variables: lifted.variables,
    functions: new NamedFunctions(() => null),
    registers: tables.registers,
  };
  const places = { own, shared };
  const names = [0, 1].map(() => namesFor(formulas, targets, places, run.memory, initial, fixed, naming));
  for (const { kind } of names[1].values()) SEEN[kind] = (SEEN[kind] ?? 0) + 1;
  const needs = needsOf(formulas, names[1], live, targets);
  SEEN.needs = (SEEN.needs ?? 0) + needs.length;
  return {
    names: names.map((all) => sorted([...all.values()].map((n) => [told(n.f), n.name, n.kind, !!n.isOne]))),
    needs: needs.map((n) => [n.name, told(n.f), n.kind, n.live]),
    ...blocksIn(written, own, shared),
  };
}

// Instructions that take entries off a list which is an input of the program: nobody knows how long another one is.
const ENDS = Object.entries({
  'two are taken off': 's.pop(); s.pop(); h += 1;',
  'two are taken off, one is put': 'const a = s.pop(), b = s.pop(); s.push(a * 2 + b);',
  'two are added': 'h += s.pop() + s.pop() * 3;',
  'three are taken off, two are put': 'const a = s.pop(), b = s.pop(), c = s.pop(); s.push(b, a + c);',
  'a call decides behind it': 'const a = parseInt(String(s.pop()), 12), b = s.pop(); if (a > 20) h += b; else h += 2;',
  'a call gets what is left': 's.pop(); s.pop(); if (Math.max(...s) > 20) s.pop(); h += s.pop();',
  'a call that throws':
    'const a = s.pop(); s.pop(); try { h += decodeURIComponent(a > 9 ? "%" : a).length; } catch { h ^= 9; }',
}).map(([name, handler]) => [
  `end/${name}`,
  `(function (s) {
  const c = [0, 1, 4, 2, 0, 1, 4, 1, 1, 3, 0, 1, 2, 4];
  let p = 0, h = 0, k = 3;
  const H = [
    () => { ${handler} },
    () => { k = k * 3 + 1; },
    () => { h = h * 7 + k; },
    () => { h ^= s.length; },
    () => { h = h * 5 + s[s.length - 1]; },
  ];
  while (p < c.length) H[c[p++]]();
  return h;
})([6, 5, 9, 14, 23, 31, 8, 40, 3, 17, 28, 9, 11])`,
]);

// The statements of the program, before anything is made shorter
function blocksIn(written, own, shared) {
  const places = new Places(own, shared);
  places.see(written.flatMap((b) => b.ways.flatMap((w) => w.effects)));
  let helpers = 0;
  const { instructions, blocks } = blocksOf(written, places, () => ['var', `t${helpers++}`]);
  const unnamed = instructions.filter((b) => b.unexplained).length;
  const statements = blocks.flatMap((b) => b.body);
  const add = (name, n) => (SEEN[name] = (SEEN[name] ?? 0) + n);
  add('unnamed', unnamed - written.filter((b) => b.unexplained).length);
  add('blocks', blocks.length);
  add('sides', blocks.filter((b) => b.id.includes('/')).length);
  add('helpers', helpers);
  add('calls', statements.filter((s) => s.kept).length);
  add('threw', statements.filter((s) => s.flag).length);
  add('popped', statements.filter((s) => s.isPopped).length);
  add('runs', statements.filter((s) => s.fn).length);
  return { unnamed, blocks: [toldBlocks(blocks)] };
}

test('all instructions of random VMs are the same in Rust', { skip: skip || noCore }, async (t) => {
  await compareLifts(t, 'written', lineOf, foundIn, { more: [...HALVES, ...JUMPS, ...ENDS], withCopy: true });
  t.diagnostic(JSON.stringify(SEEN));
  for (const [what, n] of Object.entries(SEEN)) assert.ok(n > 0, `the lifts have none: ${what}`);
});
