// What src/lift.js gives, as core/src/bin/c1-compare/lifts.rs reads it, and what src/explain.js makes of it.
import { UNKNOWN } from '../src/formula.js';
import { OWN, WORKED_OUT } from '../src/lift.js';
import { COPY } from '../src/scope-copies.js';
import { isCode, OTHER, Ref } from '../src/shadow.js';
import { told, toldText } from './told-programs.js';

const str = JSON.stringify;
/** Something that the core has no value for, such as a BigInt */
export class Untold extends Error {}

/** A value as c1-compare reads and writes it */
export function valueOf(v) {
  if (v === OTHER) return { x: 0 };
  if (/^(bigint|symbol)$/.test(typeof v)) throw new Untold(typeof v);
  if (!(v instanceof Ref)) return told(v);
  return v.what === 'text' ? { c: v.id } : { o: v.id };
}
/** The lift as one line, without its shapes and ways. `more`: what else belongs into that line */
export function liftOf(lifted, more = {}) {
  const { runs, steps, dispatch, isHandler, listed, literalOf, began, globals, variables, nameOf } = lifted;
  const [code, cuts, arrays, plain, handlers] = [new Set(), new Map(), new Set(), new Set(), new Set()];
  const copied = new Set();
  const natives = new Map();
  const views = new Map();
  const value = (v) => {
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
      if (v.what === 'native') natives.set(v.id, `${v.about}`);
      if (isHandler?.(v)) handlers.add(v.id);
    }
    return valueOf(v);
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
  const thingsOf = (things) => {
    for (const v of things.values()) if (v?.what === 'function') names.getOrInsert(v.id, `${v.what}:${v.about}`);
    return pairs(things);
  };
  const known = (places) => [...(places ?? [])].filter(Boolean);
  const endOf = (ends) => (ends?.returns ? { returns: told(ends.returns) } : ends && { loop: ends });
  const maybe = (name, f) => f && { [name]: told(f) };
  const stretch = (s) => ({
    at: s.at,
    path: s.path,
    asks: s.conditions.map(([f, answer]) => {
      if (typeof answer !== 'boolean') throw new Untold('an answer');
      return [told(f), answer];
    }),
    effects: s.effects.map(({ place, target, f, v, low, since, isHandler: puts, isSeen }) => {
      return {
        place,
        ...(target && { target: told(target) }),
        f: told(f),
        v: value(v),
        ...(low && { low: Number(low) }),
        ...(since && { since }),
        ...(puts && { handler: 1 }),
        ...(isSeen && { seen: isSeen }),
      };
    }),
    calls: s.calls.map(({ f, v, key, moves, isTried }) => {
      const more = {
        ...(key !== undefined && { key: value(key) }),
        ...(moves && { moves }),
        ...(isTried && { tried: 1 }),
      };
      return [told(f), value(v), ...(Object.keys(more).length ? [more] : [])];
    }),
    ...maybe('next', s.next),
    ...endOf(s.ends),
    ...maybe('here', s.here),
    aliases: s.aliases.map(([f, ...is]) => [told(f), ...is.map(Boolean)]),
    reads: pairs(s.reads),
    ...(s.began && { began: pairs(s.began) }),
    aside: pairs(s.aside),
    known: [...s.known].map(([f, v]) => [toldText(f), value(v)]),
    ...s.counter,
  });
  const held = (one) => (one ? [value(one.v), !!one.isSaid] : null);
  const all = {
    pausing: !!dispatch.isPausing,
    runs: runs.map(({ memory, program, pc, things, outputs, constants, unsaid, from, until, ...r }) => ({
      ...(Number.isFinite(from) && { from }),
      ...(Number.isFinite(until) && { until }),
      memory: value(memory),
      ...(Number.isInteger(program) && { program }),
      ...(pc && { pc }),
      things: thingsOf(things),
      outputs: [...outputs.values()].map(told),
      constants: [...(constants ?? [])],
      unsaid: [...(unsaid ?? [])],
      ...{ said: known(r.asWritten), named: known(r.asNamed), ahead: known(r.asRead) },
      entry: r.entry,
      ...(r.parent && { caller: callerOf(r.parent) }),
      ...(r.values && { values: r.values.map(value) }),
      ...(r.newest !== undefined && { newest: r.newest }),
      ...(r.before !== undefined && { before: r.before }),
      lists: [...(r.lists ?? [])].map(([id, { entries, isPassed }]) => [id, !!isPassed, entries.map(held)]),
      variables: [...(r.variables ?? [])].map(([name, one]) => [name, held(one)]),
      setUp: [...(r.setUp ?? [])].filter(([at]) => at).map(([at, one]) => [at, held(one)]),
      ...(r.home && { home: r.home }),
      ...(r.addressed?.size && { addressed: [...r.addressed] }),
      ...(!Object.is(r.gave, r.got) && { changed: 1 }),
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
    ...{
      sites: [...sites].map(([id, site]) => [id, `${site}`]),
      names: [...names],
      spoken: [...spoken],
      natives: [...natives],
    },
    globals: [...(globals ?? [])],
    originals: [...(variables ?? [])],
    ...{ evaluated: [...(lifted.evaluated ?? [])], lacks: [...(lifted.lacks ?? [])] },
    ...{ onlyAdded: (lifted.onlyAdded ?? []).map(String), ...(lifted.isOwnPicked && { ownPicked: 1 }) },
    ...{ rewrittenBy: lifted.rewrittenBy ?? [], unfollowed: lifted.unfollowed ?? [], views: [...views] },
    ...{ own: from(OWN), workedOut: from(WORKED_OUT), cuts: [...cuts.values()] },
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
