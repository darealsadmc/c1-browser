// What instructionsOf() of src/instructions.js found, as core/src/bin/c1-compare/nodes.rs writes it.
import { UNKNOWN, walk } from '../src/formula.js';
import { SAME_PLACE } from '../src/unroll.js';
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
export const nodesOf = (made) => ({ ...answersOf(made), ...foundIn(made) });
const foundIn = ({ found, starts }) => ({
  nodes: [...found.values()].map(node),
  starts: starts.map(({ run, initial, written }) => {
    return [run.index, initial.cells.size + initial.variables.size, written.size];
  }),
});
