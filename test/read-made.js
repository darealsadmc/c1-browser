// What c1-compare made of an instruction with loops of its own, as `run` of test/unroll-programs.js takes it.
import { read } from './read-told.js';

const textOf = JSON.stringify;
function wayOf({ first, asks, effects, calls, next, loop, returns }, { n }) {
  return {
    first: n.ways[first],
    conditions: asks.map(([f, answer]) => [read(f), answer]),
    effects: effects.map(({ name, target, f, since }) => {
      const to = target?.map(read) ?? null;
      return { place: name ?? textOf(to), target: to, f: read(f), since };
    }),
    calls: calls.map((f) => ({ f: read(f) })),
    next: next && read(next),
    ends: loop ?? (returns && { returns: read(returns) }),
  };
}
/** `{ ways, known }`, or null if the loops stay as they are. `known`: loop -> text of a variable -> its value */
export function readMade(says, given) {
  if (!says) return null;
  const valuesOf = ([id, here, pairs]) => {
    const values = pairs.map(([f, value]) => [textOf(f), read(value)[1]]);
    return [id, new Map(here === null ? values : [...values, ['here', here]])];
  };
  return {
    ways: says.ways.map((way) => wayOf(way, given)),
    ...(says.known && { known: new Map(says.known.map(valuesOf)) }),
  };
}
