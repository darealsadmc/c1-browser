// What instructionsOf() of src/instructions.js found, as core/src/bin/c1-compare/nodes.rs writes it.
import { UNKNOWN, walk } from '../src/formula.js';
import { addressLists, blockOf, functionsOf } from '../src/instructions.js';
import { nameScopes } from '../src/scope-copies.js';
import { SAME_PLACE } from '../src/unroll.js';
import { Ref } from '../src/shadow.js';
import { valueOf } from './told-lifts.js';
import { told, toldText } from './told-programs.js';

const str = JSON.stringify;
const value = (v) => (v === UNKNOWN ? '?' : valueOf(v));
const maybe = (f) => (f ? told(f) : null);
const endOf = (ends) => (ends?.returns ? [told(ends.returns)] : (ends ?? null));
const sorted = (all) => all.map((one) => str(one)).sort().map((one) => JSON.parse(one)); // prettier-ignore
const held = (all) => sorted([...all].map(([f, v]) => [toldText(f), value(v)]));

const way = (w) => [
  w.path,
  w.conditions.map(([f, answer, kind]) => [told(f), answer, kind === SAME_PLACE]),
  w.split.map(([f, answer]) => [told(f), answer]),
  w.effects.map(({ target, place, f, since, isHandler, low, isSeen }) => {
    return [target ? told(target) : place, told(f), since, !!isHandler, low ? Number(low) : null, !!isSeen];
  }),
  w.calls.map((c) => [told(c.f), c.place]),
  maybe(w.next),
  endOf(w.ends),
  maybe(w.here),
  w.proven,
  !!w.wasRecorded,
];
const node = (n) => [
  n.id,
  String(n.kind),
  n.count,
  n.ways.map(way),
  n.ways.map((w) => n.seen.has(w)),
  n.ways.map((w) => (n.next.has(w) ? [...n.next.get(w)] : null)),
  typeof n.here === 'number' ? n.here : null,
  held(n.operands),
  n.bytes instanceof Map ? sorted([...n.bytes].filter(([at]) => at >= 0).map(([at, v]) => [at, value(v)])) : null,
  sorted([...n.pointers].map(([f, values]) => [told(f), [...values].map(value)])),
  held(n.holds),
  held(n.key),
  sorted(n.leads),
  sorted(n.several),
  sorted([...(n.handlers ?? [])].map(([place, handler]) => [`${place}`, handler === UNKNOWN ? '?' : `${handler}`])),
  n.unexplained ? [...n.unexplained] : null,
];
const ASKING = /^(<|>|<=|>=|==|===|!)$/;
// What `fixed` and `live` answer about the formulas of all ways. The decompiler asks them later.
function answersOf({ found, fixed, live, untried }) {
  const formulas = new Map();
  const places = [];
  for (const { ways } of found.values()) {
    for (const w of ways) {
      const those = [w.next, w.ends?.returns, ...w.effects.flatMap((e) => [e.f, ...(e.target ?? [])])];
      for (const f of [...w.conditions.map(([f]) => f), ...w.calls.map((c) => c.f), ...those])
        if (f) for (const g of walk(f)) formulas.set(str(told(g)), g);
      places.push(w.conditions.map(([f]) => fixed.asksForPlace(f, w)));
    }
  }
  const all = [...formulas].sort(([a], [b]) => (a < b ? -1 : 1)).map(([, f]) => f);
  const is = (f) => [fixed.isSet(f), fixed.isKept(f), fixed.isArray(f), fixed.wasListed(f), fixed.isTable(f)];
  const set = all.filter((f) => fixed.isSet(f)).slice(0, 12);
  const read = [];
  for (const n of found.values())
    for (const key of n.operands.keys()) {
      const f = toldText(key);
      const plain = JSON.parse(key);
      if (n.at !== 'start' || !live.has(plain, n.kind, n.pc)) continue;
      let isKnown = true;
      const byte = (at) => {
        const v = untried.byteAt(at);
        isKnown &&= v !== UNKNOWN;
        return v === UNKNOWN ? 0 : v;
      };
      const now = live.asRead(plain, n.pc, byte);
      read.push([n.id, f, now && isKnown ? told(now) : null]);
    }
  return {
    all: all.map((f) => [told(f), ...is(f), ASKING.test(f[0]) ? fixed.asksForOwnPlace(f) : null]),
    apart: set.map((a) => set.map((b) => fixed.isApart(a, b))),
    places,
    bytes: Array.from({ length: 60 }, (_, at) => value(untried.byteAt(at))),
    read: sorted(read),
  };
}
const endTold = (end) => {
  if (end.test) return { test: told(end.test), yes: end.yes.go, no: endTold(end.no) };
  if (end.returns) return { returns: told(end.returns), isLeft: !!end.isLeft };
  if (end.back) return { back: true };
  return end.stop ? { stop: end.stop, call: end.call ?? null } : { go: end.go, call: end.call ?? null };
};
export const waysOf = (n, b) =>
  b.ways.map((w) => [
    w.conditions.map(([f, answer]) => [told(f), answer]),
    w.effects.map(({ to, f, since, isHandler, isSeen, low }) => {
      return [told(to), told(f), since, !!isHandler, !!isSeen, low ? Number(low) : null];
    }),
    endTold(w.end),
    n.ways.indexOf(w.way),
    w.calls.map(told),
    [...w.cuts].sort((x, y) => x - y),
    [...w.moves].sort((x, y) => x - y),
    [...w.tried].sort((x, y) => x - y),
    w.seen,
  ]);
// What blockOf() makes of all instructions, as src/decompile.js calls it, and the functions of the program
function blocksOf(made, explained, steps) {
  const { found, visits, pointers, fixed: tables, live, untried, run } = made;
  const { operands } = explained;
  const isSame = (values) => values.size === 1 && !values.has(UNKNOWN);
  const fixed = pointers.filter((p) => [...found.values()].every((n) => isSame(n.pointers.get(p))));
  const functions = functionsOf(visits, operands);
  const lists = functions ? addressLists(explained) : new Set();
  const [blocks, written] = [[], []];
  for (const n of found.values()) {
    const left = [];
    const leave = (check, pc, isSure) => left.push([check, pc, isSure]);
    const { byteAt } = untried;
    const outputs = [...run.outputs.values()];
    const b = blockOf(n, { live, fixed, operands, functions, lists, tables, leave, outputs, byteAt });
    written.push(b);
    const ways = waysOf(n, b);
    blocks.push([b.id, b.count, ways, left, b.unexplained ? [value(b.unexplained.opcode), b.unexplained.next] : null]);
  }
  const { calls = [], returns = [], from = [] } = functions ?? {};
  return {
    blocks,
    functions: functions && [
      sorted([...calls].map(([id, { to, back }]) => [id, to ?? null, back === null ? null : Number(back)])),
      sorted([...returns]),
      sorted([...from].map(toldText)),
    ],
    lists: sorted([...lists].map(toldText)),
    ...scopesOf(made, written, steps),
  };
}
// The names of the scopes that there are copies of, and what else can reach those. nameScopes() changes the blocks.
function scopesOf({ found, fixed: tables, starts }, written, steps) {
  const all = [...found.values()];
  const cells = starts.map((s) => s.initial.cells);
  const scopes = nameScopes(written, tables, cells, steps);
  if (!scopes) return { scopes: null };
  const formulas = written.flatMap((b) => b.ways.flatMap((w) => w.effects.flatMap(({ to, f }) => [to, f])));
  const parts = new Map(formulas.flatMap((f) => [...walk(f)]).map((f) => [JSON.stringify(told(f)), f]));
  const out = [...parts.values()].filter((f) => scopes.isOut(f)).map(told);
  const registers = [...tables.registers].map(([name, { number, level }]) => [name, number ?? null, level]);
  return { scopes: [scopes.isSure, sorted(out), sorted(registers), written.map((b, n) => waysOf(all[n], b))] };
}
/** What the instructions make and call of the program's functions, for c1-compare */
const guestsOf = (guests, run, pcs) =>
  [...new Set(pcs)].map((pc) => {
    const ran = [...(guests.calledAt(run, pc) ?? [])];
    const calls = ran.map(([place, { name, self, isDirect, through }]) => {
      return [place, { name, self, isDirect, ...(through && { through: [through.name, through.at] }) }];
    });
    return [pc, [...(guests.madeAt(run, pc) ?? [])], calls];
  });
/** What Guests answers about each run, and what is seen from each function */
function guestsTold(guests, { runs, steps }) {
  const all = [...new Set(runs.map((r) => guests.of(r)))];
  const objects = [...new Set(steps.flatMap((step) => step.stretches.flatMap((s) => [...s.reads].map(([, v]) => v))))];
  const refs = objects.filter((v) => v instanceof Ref && v.what !== 'text').sort((a, b) => a.id - b.id);
  const ofRun = (r) => [
    guests.of(r).name,
    guests.root(r).index,
    guests.makerOf(r)?.index ?? null,
    all.map((guest) => guests.above(r, guest)?.index ?? null),
    refs.filter((v) => guests.isShared(v, r)).map((v) => v.id),
  ];
  const pcs = steps.map((step) => step.pc);
  const seen = all.map(({ runs: [first] }) => {
    const some = guestsOf(guests, first, pcs).filter(([, made, ran]) => made.length || ran.length);
    return sorted(some.map(([pc, made, ran]) => [pc, sorted(made), sorted(ran)]));
  });
  const closures = refs.filter((v) => guests.closure(v)).map((v) => [v.id, guests.closure(v).name]);
  return { runs: runs.map(ofRun), seen, closures, shared: sorted([...guests.shared]) };
}
export const nodesOf = (made, explained, guests, lifted) => ({
  guests: guestsTold(guests, lifted),
  ...answersOf(made),
  ...foundIn(made),
  ...blocksOf(made, explained, lifted.steps),
});
const foundIn = ({ found, starts }) => ({
  nodes: [...found.values()].map(node),
  starts: starts.map(({ run, initial, written }) => {
    return [run.index, initial.cells.size + initial.variables.size, written.size];
  }),
});
