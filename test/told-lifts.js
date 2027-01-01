// What core/src/walk/lift/mod.rs gives, as core/src/bin/c1-compare/lifts.rs reads it, and what core/src/explain/mod.rs
// makes of it.
import { UNKNOWN } from '../src/formula.js';
import { COPY } from '../src/scope-copies.js';
import { isCode, OTHER, Ref } from '../src/shadow.js';
import { told, toldText } from './told-programs.js';

const str = JSON.stringify;
const [OWN, WORKED_OUT] = ['own', 'worked out']; // Where the first value of a place came from
/** Something that the core has no value for, such as a BigInt */
export class Untold extends Error {}

/** A value as c1-compare reads and writes it */
export function valueOf(v, hasBig = false) {
  if (v === OTHER) return { x: 0 };
  if (typeof v === 'symbol' || (typeof v === 'bigint' && !hasBig)) throw new Untold(typeof v);
  if (!(v instanceof Ref)) return told(v);
  if (v.what === 'text') return { c: v.id };
  // A scope is `c116` here, and in Rust it has a number above all others: SCOPE of core/src/walk/place.rs.
  const [, scope] = /^c(\d+)$/.exec(v.id) ?? [];
  return { o: scope === undefined ? v.id : 2 ** 31 + Number(scope) };
}
// What else was seen while the VM ran, as core/src/bin/c1-compare/whole.rs writes it
const besideOf = (lifted) => ({
  onlyAdded: lifted.onlyAdded.map(String),
  ...{ unfollowed: lifted.unfollowed, rewrittenBy: lifted.rewrittenBy, strangers: [...lifted.strangers] },
  ...{ evaluated: [...lifted.evaluated], isOwnPicked: lifted.isOwnPicked, lacks: lifted.lacks && [...lifted.lacks] },
  counts: [lifted.cut, lifted.total, lifted.read],
  made: lifted.made.map(({ opcode, code, text = null, at, by, during }) => [
    ...[valueOf(opcode), code, text, at, by.code, by.script, by.offset],
    ...[during.step, `${during.opcode}`, during.pc, by.name],
  ]),
});
const { imul } = Math;
// A short sum of a formula: of its text with the sums of its parts in their place, so each part is worked out once.
// Written out, what many formulas share fills gigabytes for a long trace.
function sumOf(f, sums) {
  if (sums.has(f)) return sums.get(f);
  const isMarked = f[0] === 'num' && f.length > 3;
  const text = (isMarked ? told(f) : f)
    .map((part) => (Array.isArray(part) ? sumOf(part, sums) : str(told(part))))
    .join();
  let [a, b] = [0x811c9dc5, 0x9e3779b9];
  for (let i = 0; i < text.length; i++) {
    const unit = text.charCodeAt(i);
    a = imul(a ^ unit, 16777619);
    b = imul(b ^ unit, 1540483477);
    b = (b << 13) | (b >>> 19);
  }
  const sum = `#${(a >>> 0).toString(16)}.${(b >>> 0).toString(16)}`;
  sums.set(f, sum);
  return sum;
}
/**
 * The lift as one line, without its shapes and ways. `more`: what else belongs into that line. `hasSums`: a sum stands
 * for each formula. `hasBig`: a value can be a BigInt, which only the lift in Rust gives and nothing there reads yet.
 */
export function liftOf(lifted, more = {}, { hasSums = false, hasBig = false } = {}) {
  const sums = new Map();
  const formula = hasSums ? (f) => sumOf(f, sums) : told;
  const ofText = (f) => formula(toldText(f));
  const { runs, steps, dispatch, isHandler, listed, literalOf, began, globals, variables, nameOf } = lifted;
  const [code, cuts, arrays, plain, handlers] = [new Set(), new Map(), new Set(), new Set(), new Set()];
  const copied = new Set();
  const views = new Map();
  const [kinds, collections] = [new Map(), new Map()];
  const kindOf = (v) => {
    if (!(v instanceof Ref) || v.what === 'text') return;
    if (!kinds.has(v.id)) kinds.set(v.id, [v.id, v.what, `${v.about}`]);
    if (v.collection) collections.set(v.id, v.collection);
  };
  const value = (v) => {
    kindOf(v);
    if (v instanceof Ref) {
      const others = lifted.views?.others(v) ?? [];
      if (others.length)
        views.set(
          v.id,
          others.map(({ id }) => id),
        );
      if (v.what === 'text') cuts.set(v.id, { id: v.id, length: v.length, text: v.about });
      else if (isCode(v)) code.add(v.id);
      if (v.what === 'Array') arrays.add(v.id);
      if (v.what === 'object') plain.add(v.id);
      if (v.what === COPY) copied.add(v.id);
      if (isHandler?.(v)) handlers.add(v.id);
    }
    return valueOf(v, hasBig);
  };
  const valueSeen = (v) => {
    kindOf(v);
    return valueOf(v, hasBig);
  };
  // What a function that was called is, and where its code is
  const names = new Map();
  const spoken = new Map(); // The name of the object in formulas
  const named = (v) => {
    if (v instanceof Ref) names.set(v.id, `${v.what}:${v.about}`);
    if (v instanceof Ref && nameOf && nameOf(v) !== names.get(v.id)) spoken.set(v.id, nameOf(v));
    return value(v);
  };
  const callerOf = ({ run, step, callee, through, nth, call }) => ({
    ...{ run, step: steps.indexOf(step), stretch: nth, call },
    ...(callee instanceof Ref && { callee: named(callee) }),
    ...(through && { through: [through.name, through.at] }),
  });
  const sites = new Map(runs.map((r) => [r.program, literalOf?.(r.program)]).filter(([, site]) => site !== undefined));
  const from = (origin) => [...(began ?? [])].filter(([place, o]) => place && o === origin).map(([place]) => place);
  const pairs = (all) => [...all].filter(([place]) => place).map(([place, v]) => [place, value(v)]);
  const known = (places) => [...(places ?? [])].filter(Boolean);
  const endOf = (ends) => (ends?.returns ? { returns: formula(ends.returns) } : ends && { loop: ends });
  const maybe = (name, f) => f && { [name]: formula(f) };
  const stretch = (s) => ({
    at: s.at,
    path: s.path,
    asks: s.conditions.map(([f, answer]) => {
      if (typeof answer !== 'boolean') throw new Untold('an answer');
      return [formula(f), answer];
    }),
    effects: s.effects.map(({ place, target, f, v, low, since, isHandler: puts, isUnnamed, isSeen }) => {
      return {
        place,
        ...(target && { target: target.map(formula) }),
        f: formula(f),
        v: value(v),
        ...(low && { low: Number(low) }),
        ...(since && { since }),
        ...(puts && { handler: 1 }),
        ...(isUnnamed && { unnamed: 1 }),
        ...(isSeen && { seen: isSeen }),
      };
    }),
    calls: s.calls.map(({ f, v, callee, given = [], key, moves, isTried }) => {
      kindOf(callee);
      const more = {
        ...(key !== undefined && { key: value(key) }),
        ...(moves && { moves }),
        ...(isTried && { tried: 1 }),
        ...(callee !== undefined && { callee: valueOf(callee) }),
        ...(given.length && { given }),
      };
      return [formula(f), value(v), ...(Object.keys(more).length ? [more] : [])];
    }),
    ...maybe('next', s.next),
    ...endOf(s.ends),
    ...maybe('here', s.here),
    aliases: s.aliases.map(([f, ...is]) => [formula(f), ...is.map(Boolean)]),
    reads: pairs(s.reads),
    ...(s.began && { began: pairs(s.began) }),
    aside: pairs(s.aside),
    known: [...s.known].map(([f, v]) => [ofText(f), value(v)]),
    ...s.counter,
  });
  const held = (one) => (one ? [value(one.v), !!one.isSaid] : null);
  const all = {
    pausing: !!dispatch.isPausing,
    runs: runs.map(({ memory, program, pc, things, outputs, constants, unsaid, from, until, ...r }) => ({
      ...(Number.isFinite(from) && { from }),
      ...(Number.isFinite(until) && { until }),
      memory: value(memory),
      ...(r.handlers && { table: value(r.handlers) }),
      ...(Number.isInteger(program) && { program }),
      ...(pc && { pc }),
      things: pairs(things),
      left: [...outputs.keys()],
      outputs: [...outputs.values()].map(told),
      constants: [...(constants ?? [])],
      unsaid: [...(unsaid ?? [])],
      ...{ said: known(r.asWritten), named: known(r.asNamed), ahead: known(r.asRead) },
      entry: r.entry,
      ...{ gave: valueSeen(r.gave), got: valueSeen(r.got), ...('end' in r && { end: valueSeen(r.end) }) },
      ...(r.parent && { caller: callerOf(r.parent) }),
      ...(r.values && { values: r.values.map(value) }),
      ...(r.newest !== undefined && { newest: r.newest }),
      ...(r.made?.size && { madeBefore: [...r.made] }),
      ...(r.before !== undefined && { before: r.before }),
      lists: [...(r.lists ?? [])].map(([id, { entries, isPassed }]) => [id, !!isPassed, entries.map(held)]),
      variables: [...(r.variables ?? [])].map(([name, one]) => [name, held(one)]),
      setUp: [...(r.setUp ?? [])].filter(([at]) => at).map(([at, one]) => [at, held(one)]),
      ...(r.home && { home: r.home }),
      ...(r.addressed?.size && { addressed: [...r.addressed] }),
      scopes: [...(r.scopes ?? [])].map(([name, scope]) => [name, `${scope}`]),
    })),
    steps: steps.map(({ kind, opcode, pc, next, run, stretches, at, from, puts }) => ({
      ...{ kind: String(kind), opcode: value(opcode), pc, next, run, at },
      ...(from && { from: from.map(String) }),
      ...(puts && {
        puts: puts.map(([place, handler, was]) => [`${place}`, `${handler}`, was === null ? was : `${was}`]),
      }),
      stretches: stretches.map(stretch),
    })),
  };
  const sets = { code, arrays, plain, copied, handlers, listed: listed ?? [] };
  for (const [name, set] of Object.entries(sets)) all[name] = [...set];
  const about = {
    ...{ sites: [...sites].map(([id, site]) => [id, `${site}`]), names: [...names], spoken: [...spoken] },
    globals: [...(globals ?? [])],
    originals: [...(variables ?? [])],
    makers: [...(lifted.makers ?? [])],
    ...{ own: from(OWN), workedOut: from(WORKED_OUT), cuts: [...cuts.values()] },
    ...{ kinds: [...kinds.values()], collections: [...collections], unseen: [...(lifted.unseen ?? [])].map(valueOf) },
    ...(lifted.made && { beside: { ...besideOf(lifted), views: [...views] } }), // Not in one that a test made up
  };
  return str({ ...all, ...more, ...about });
}
const holderOf = (key) => (key.startsWith('[') ? toldText(key).slice(1) : key);
/** What explain() made of it, as c1-compare writes it */
export function explainedOf({ steps }, { opcodes, operands, state }) {
  const shapes = new Map();
  for (const { stretches } of steps)
    for (const { shape } of stretches) if (!shapes.has(shape)) shapes.set(shape, shapes.size);
  const asked = (all) => all.map(([f, answer]) => [told(f), answer]);
  const maybe = (f) => (f ? told(f) : null);
  const endOf = (ends) => (ends?.returns ? [told(ends.returns)] : (ends ?? null));
  const way = (w) => [
    shapes.get(w.shape) ?? null,
    w.path,
    asked(w.conditions),
    asked(w.split),
    asked(w.assumes),
    w.ending === 'end' ? true : (w.ending ?? null),
    w.effects.map((e) => [e.target ? told(e.target) : e.place, told(e.f)]),
    w.calls.map((c) => told(c.f)),
    maybe(w.next),
    endOf(w.ends),
    maybe(w.here),
    w.count,
    w.proven,
    w.open,
  ];
  return {
    opcodes: [...opcodes.values()].map((o) => {
      return [String(o.opcode), o.count, o.explained, [...o.blocks].map(([at, ways]) => [at, ways.map(way)])];
    }),
    keys: [...operands.keys].map((key) => str(holderOf(key))).sort().map((key) => JSON.parse(key)), // prettier-ignore
    constants: [...operands.constants].sort(),
    entries: operands.hasEntries,
    lasting: [...state].sort(),
  };
}
/** The rows of a listing as c1-compare writes them */
export const toldRows = (rows) =>
  rows.map(({ id, pc, opcode, operands, count, goes = null, ways }) => {
    const given = [...operands].map(([f, v]) => str([toldText(f), v === UNKNOWN ? '?' : valueOf(v)]));
    const told = ways.map(({ when, does, go = null, next: { to = null, call = null }, ran, calls, open }) => {
      return [when, does, go, to, call, ran, calls, open];
    });
    return [id, pc, String(opcode), given.sort().map((one) => JSON.parse(one)), count, goes, told];
  });
/** Nothing of an earlier explain() is left in it. */
export function fresh(lifted) {
  for (const { stretches } of lifted.steps) for (const s of stretches) delete s.whole;
  return lifted;
}
