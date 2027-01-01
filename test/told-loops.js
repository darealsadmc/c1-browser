// Instructions with loops of their own as core/src/bin/c1-compare/loops.rs reads and writes them.
import { UNKNOWN } from '../src/formula.js';
import { Ref } from '../src/shadow.js';
import { told, toldText } from './told-programs.js';

const str = JSON.stringify;
export const SAME_PLACE = 'asks if two places are the same'; // The kind of a condition that no value decides
const effectOf = ({ target, place, f, since, isSeen }) => ({
  ...(target ? { target: target.map(told) } : { name: place }),
  f: told(f),
  since,
  ...(isSeen && { seen: true }),
});
const endOf = ({ next, ends }) => ({
  ...(next && { next: told(next) }),
  ...(typeof ends === 'string' && { loop: ends }),
  ...(ends?.returns && { returns: told(ends.returns) }),
});
const wayOf = (w) => ({
  asks: w.conditions.map(([f, answer, kind]) => [told(f), answer, kind === SAME_PLACE]),
  effects: w.effects.map(effectOf),
  calls: w.calls.map(({ f }) => told(f)),
  moves: w.calls.flatMap(({ moves }, n) => (moves ? [n] : [])),
  tried: w.calls.flatMap(({ isTried }, n) => (isTried ? [n] : [])),
  ...endOf(w),
  ...(w.here && { here: told(w.here) }),
  ...(!w.proven && { unproven: true }),
});
const isPlain = (v) => v !== undefined && v !== UNKNOWN && !(v instanceof Ref);
const valuesOf = (all) => [...(all ?? [])].filter(([, v]) => isPlain(v)).map(([f, v]) => [toldText(f), told(v)]);
/**
 * An instruction as c1-compare reads it. `says`: `{ bytes, apart, arrays, kept }`, what the program holds at each
 * address and what its tables know: pairs of formulas that are never the same object, arrays, and what only the
 * interpreter has.
 */
export function lineOf({ n, blocks, lasting }, { bytes, apart, arrays, kept }) {
  const stepOf = (way) => {
    const [at, ways] = [[null, n.ways], ...blocks].find(([, all]) => all.includes(way)) ?? [];
    return ways && [at, ways.indexOf(way)];
  };
  return JSON.stringify({
    pc: n.pc,
    ...(n.isCaught && { caught: true }),
    opcode: told(n.opcode),
    bytes: [...bytes].filter(([, v]) => isPlain(v)).map(([at, v]) => [at, told(v)]),
    key: valuesOf(n.key),
    operands: valuesOf(n.operands),
    ways: n.ways.map(wayOf),
    blocks: [...blocks].map(([id, ways]) => ({ id, ways: ways.map(wayOf) })),
    paths: [...(n.paths?.values() ?? [])].map((steps) => steps.map(stepOf)),
    lasting: [...lasting],
    apart: apart.map((pair) => pair.map(told)),
    arrays: arrays.map(told),
    kept: kept.map(told),
  });
}
/** What core/src/loops/mod.rs made of it, as c1-compare writes it */
export function saidBy(made, { n }) {
  if (!made) return null;
  const { ways, known, isWhole } = made;
  const all = ways.map((w) => ({
    first: n.ways.indexOf(w.first),
    asks: w.conditions.map(([f, answer, kind]) => [told(f), answer, kind === SAME_PLACE]),
    effects: w.effects.map(effectOf),
    calls: w.calls.map(({ f }) => told(f)),
    ...endOf(w),
  }));
  const recorded = !!ways[0]?.wasRecorded;
  if (!known) return { ways: all, recorded };
  const sorted = (of) => {
    const pairs = [...of].filter(([f]) => f !== 'here').map(([f, v]) => `[${f},${str(['num', told(v)])}]`);
    return pairs.sort().map((pair) => JSON.parse(pair));
  };
  const begins = [...known].map(([id, of]) => [id, of.get('here') ?? null, sorted(of)]);
  return { ways: all, recorded, known: begins, whole: isWhole };
}
