// All instructions of random VMs, also those that no step reached, where each of them goes, and which lists are used
// for nothing but their entries: the core compared with src/decompile.js. random-lifts.js says what can be set.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compile } from '../bench/compile.js';
import {
  blocksOf,
  formulasIn,
  joinedListing,
  listing,
  namesAtStart,
  namesFor,
  needsOf,
  othersOf,
  ownLists,
  placesIn,
  startOfMain,
  writtenOf,
} from '../src/decompile.js';
import { explain } from '../src/explain.js';
import { UNKNOWN, walk } from '../src/formula.js';
import { num, Places } from '../src/flow.js';
import { Guests } from '../src/guests.js';
import { withObjects } from '../src/listing-names.js';
import { addressLists, functionsOf, instructionsOf } from '../src/instructions.js';
import { NamedFunctions } from '../src/named-functions.js';
import { OTHER, Ref } from '../src/shadow.js';
import { nameScopes } from '../src/scope-copies.js';
import { skip as noCore } from './core.js';
import { skip } from './hook.js';
import { compareLifts, randomFrom, stackVm } from './random-lifts.js';
import { waysOf } from './told-instructions.js';
import { fresh, liftOf, valueOf } from './told-lifts.js';
import { told, toldBlocks, toldText } from './told-programs.js';

// What lay in the variables and lists of the script when a run began: random values, also where no instruction read
// them, and nothing for some.
const CUT = Object.assign(new Ref(90002, 'text', 'ab'), { length: 9 });
const BEFORE_RUN = [5, -0, NaN, 'a"\n', null, undefined, true, OTHER, new Ref(90001, 'object'), CUT];
const begun = new WeakMap();
function withBefore(lifted) {
  if (begun.has(lifted)) return begun.get(lifted);
  const below = randomFrom(begunBefore++);
  const held = () => (below(6) ? { v: BEFORE_RUN[below(BEFORE_RUN.length)], isSaid: below(3) > 0 } : null);
  const stretches = lifted.steps.flatMap((step) => step.stretches);
  const places = new Set(stretches.flatMap((s) => [...s.reads.keys(), ...s.effects.map((e) => e.place)]));
  const names = [...places].filter((place) => place && !/^\d+\./.test(place));
  const ids = new Set([...places].map((place) => Number(/^\d+(?=\.)/.exec(place)?.[0])).filter(Boolean));
  const listOf = (id) => [id, { entries: Array.from({ length: below(9) }, held), isPassed: !below(3) }];
  const runs = lifted.runs.map((run) => ({
    ...run,
    variables: new Map(names.filter(() => below(4)).map((name) => [name, held()])),
    lists: new Map([...ids].filter(() => below(4)).map(listOf)),
  }));
  begun.set(lifted, runs.length > 1 ? lessRead({ ...lifted, runs }, below) : { ...lifted, runs });
  return begun.get(lifted);
}
let begunBefore = 1;
// Of several runs each reads other variables, or finds nothing there.
function lessRead(lifted, below) {
  const change = ([place, v]) => (/^\d/.test(place ?? '') || below(4) ? [[place, v]] : below(2) ? [] : [[place, below(3) ? undefined : null]]); // prettier-ignore
  const less = (s) => ({ ...s, reads: new Map([...s.reads].flatMap(change)) });
  const steps = lifted.steps.map((step) => ({ ...step, stretches: step.stretches.map(less) }));
  const now = new Map(lifted.steps.map((step, n) => [step, steps[n]]));
  const runs = lifted.runs.map((r) => (r.parent ? { ...r, parent: { ...r.parent, step: now.get(r.parent.step) } } : r));
  return { ...lifted, steps, runs };
}
const lineOf = (given) => {
  const lifted = withBefore(given);
  return liftOf(fresh(lifted), {
    programs: lifted.programs.map(({ object, elements }) => ({ object, numbers: elements.map(valueOf) })),
    read: lifted.steps.map(({ read }) => valueOf(read.v)),
  });
};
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
  const twice = stackVm(code, { more, calls: 'run(0, [6, 11]) + "," + run(0, [7, 2])' });
  return [
    [name, source],
    [`${name}, with a height`, withTop(source)],
    ...(over.length > 4 ? [[`${name}, twice`, twice]] : []),
  ];
});
const SEEN = { unseen: 0, left: 0, stopped: 0, own: 0 };

function foundIn(given) {
  const lifted = withBefore(given);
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
const orUnknown = (v) => (v === UNKNOWN ? '?' : valueOf(v));
// The names of the objects that were there when the program began, and which places have no other name
function othersIn(written, tables) {
  const places = placesIn(written);
  const names = namesAtStart(places, tables);
  const isOther = othersOf(places, tables, names);
  const alone = places.map((f) => isOther(f));
  SEEN.alone = (SEEN.alone ?? 0) + alone.filter(Boolean).length;
  SEEN.shared = (SEEN.shared ?? 0) + places.filter((f, n) => !alone[n] && tables.isSet(f)).length;
  SEEN.renamed = (SEEN.renamed ?? 0) + [...names.values()].filter((all) => all.size > 1).length;
  const ids = [...names.keys()].sort((a, b) => a - b);
  return [ids.map((id) => [id, [...names.get(id).values()].map(told)]), alone];
}
// What the program finds when it starts. Every second variable was made of an entry of an object.
function startIn(needs, starts) {
  const second = needs.flatMap(({ f }, n) =>
    n % 2 || f[0] !== 'var' ? [] : [[f[1], ['cell', ['object', 'o1'], num(n)]]],
  );
  const rests = new Set();
  const start = startOfMain({ needs, starts, begins: new Map(second), rests });
  const each = (all) => all.map((one) => [one.name, orUnknown(one.value), one.f ? told(one.f) : null]);
  const add = (name, n) => (SEEN[name] = (SEEN[name] ?? 0) + n);
  add('params', start.params.length);
  add('given', start.given.length);
  add('said', start.starts.filter((text) => text.includes('=')).length);
  add('unknown', rests.size);
  return [each(start.params), each(start.given), start.starts, [...rests], start.names.size];
}
const str = JSON.stringify;
const sorted = (all) => all.map((one) => str(one)).sort().map((one) => JSON.parse(one)); // prettier-ignore
// What two functions call the same places, and what each finds there when it begins
function named(lifted, { found, fixed: tables, starts, initial, run }, written, { fixed, shared }) {
  nameScopes(written, tables, starts.map((s) => s.initial.cells), lifted.steps); // prettier-ignore
  const others = othersIn(written, tables);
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
    start: startIn(needs, starts),
    others,
    ...blocksIn(written, own, shared, (known) => listed(known, names[1], { found, initial, program: run.memory })),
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

// The listing of two functions that share instructions. In the first one most objects have no name of the code, and
// what an instruction was counted differs.
function listed(known, names, { found, initial, program }) {
  const few = new Map([...names].filter(([, { f, name }]) => f[0] !== 'object' || /[13579]$/.test(name)));
  const formulas = known.flatMap((b) => b.ways.flatMap(formulasIn));
  const more = withObjects(few, formulas, { initial, program });
  const half = listing(
    known.filter((_, n) => n % 2 === 0),
    found,
    more,
  );
  half.forEach((row, n) => (row.count = Math.max(0, row.count + (n % 3) - 1)));
  const rows = joinedListing([half, listing(known, found, names)]);
  const ways = rows.flatMap((row) => row.ways);
  const add = (name, n) => (SEEN[name] = (SEEN[name] ?? 0) + n);
  add('named by what held it', more.size - few.size);
  add('written at once', ways.filter((w) => w.does.startsWith('[')).length);
  add('results with a name', ways.filter((w) => w.calls.some((text) => text.startsWith('result'))).length);
  add('open', ways.filter((w) => w.open.length).length);
  return rows.map(({ id, pc, opcode, count, goes, ways }) => [
    ...[id, pc, opcode, count, goes ?? null],
    ways.map((w) => [w.when, w.does, w.go ?? null, w.next.to ?? null, w.next.call ?? null, w.ran, w.calls, w.open]),
  ]);
}
// The statements of the program, before anything is made shorter
function blocksIn(written, own, shared, list) {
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
  return { unnamed, blocks: [toldBlocks(blocks)], listing: list(instructions) };
}

test('all instructions of random VMs are the same in Rust', { skip: skip || noCore }, async (t) => {
  await compareLifts(t, 'written', lineOf, foundIn, { more: [...HALVES, ...JUMPS, ...ENDS], withCopy: true });
  t.diagnostic(JSON.stringify(SEEN));
  for (const [what, n] of Object.entries(SEEN)) assert.ok(n > 0, `the lifts have none: ${what}`);
});
