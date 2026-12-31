// What src/lift.js gives, as core/src/bin/c1-compare/lifts.rs reads it, and what src/explain.js makes of it.
import { isCode, OTHER, Ref } from '../src/shadow.js';
import { told, toldText } from './told-programs.js';

const str = JSON.stringify;
/** Something that the core has no value for, such as a BigInt */
export class Untold extends Error {}

/** The lift as one line, without its shapes and ways */
export function liftOf({ runs, steps, dispatch }) {
  const [code, cuts] = [new Set(), new Map()];
  const value = (v) => {
    if (v === OTHER) return { x: 0 };
    if (/^(bigint|symbol)$/.test(typeof v)) throw new Untold(typeof v);
    if (!(v instanceof Ref)) return told(v);
    if (v.what === 'text') cuts.set(v.id, { id: v.id, length: v.length, text: v.about });
    else if (isCode(v)) code.add(v.id);
    return v.what === 'text' ? { c: v.id } : { o: v.id };
  };
  const pairs = (all) => [...all].filter(([place]) => place).map(([place, v]) => [place, value(v)]);
  const endOf = (ends) => (ends?.returns ? { returns: told(ends.returns) } : ends && { loop: ends });
  const maybe = (name, f) => f && { [name]: told(f) };
  const stretch = (s) => ({
    at: s.at,
    path: s.path,
    asks: s.conditions.map(([f, answer]) => {
      if (typeof answer !== 'boolean') throw new Untold('an answer');
      return [told(f), answer];
    }),
    effects: s.effects.map(({ place, target, f, v, low }) => {
      return {
        place,
        ...(target && { target: told(target) }),
        f: told(f),
        v: value(v),
        ...(low && { low: Number(low) }),
      };
    }),
    calls: s.calls.map(({ f, v }) => [told(f), value(v)]),
    ...maybe('next', s.next),
    ...endOf(s.ends),
    ...maybe('here', s.here),
    aliases: s.aliases.map(([f, ...is]) => [told(f), ...is.map(Boolean)]),
    reads: pairs(s.reads),
    aside: pairs(s.aside),
    known: [...s.known].map(([f, v]) => [toldText(f), value(v)]),
    ...s.counter,
  });
  const all = {
    pausing: !!dispatch.isPausing,
    runs: runs.map(({ memory, program, pc, things, outputs, constants }) => ({
      memory: value(memory),
      ...(Number.isInteger(program) && { program }),
      ...(pc && { pc }),
      things: pairs(things),
      outputs: [...outputs.values()].map(told),
      constants: [...(constants ?? [])],
    })),
    steps: steps.map(({ kind, opcode, pc, next, run, stretches }) => {
      return { kind: String(kind), opcode: value(opcode), pc, next, run, stretches: stretches.map(stretch) };
    }),
  };
  return str({ ...all, code: [...code], cuts: [...cuts.values()] });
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
/** Nothing of an earlier explain() is left in it. */
export function fresh(lifted) {
  for (const { stretches } of lifted.steps) for (const s of stretches) delete s.whole;
  return lifted;
}
