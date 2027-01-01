// The printed code of a program, as core/src/bin/c1-compare/program.rs writes it, and the functions of the script that
// it can name.
import { UNKNOWN } from '../src/formula.js';
import { isClosed } from '../src/named-functions.js';
import { toldRows, valueOf } from './told-lifts.js';
import { told, toldText } from './told-programs.js';

const NAME = /"((function|maker):(\d*):(\d+))"/g;
const str = JSON.stringify;
const sorted = (all) => all.map(str).sort().map((one) => JSON.parse(one)); // prettier-ignore
const orUnknown = (v) => (v === UNKNOWN ? '?' : valueOf(v));

/** `line`: the lift as one line. Gives [place, text] of each function in it, or false for an open one, 0 for none. */
export function functionsIn(line, lifted) {
  const functions = new Map();
  for (const [, place, what, script, start] of line.matchAll(NAME)) {
    const text = what === 'maker' ? lifted.makers.get(place) : lifted.textOf(script, Number(start));
    functions.set(place, text ? (isClosed(text) ? text : false) : 0);
  }
  return [...functions];
}
/** `p`: what decompile() gives */
export const codeOf = (p) => ({
  lines: p.lines.map((l) => [l.text, l.pc ?? null, l.pcs ?? [], l.about === 'leftOut']),
  params: p.params.map(({ name, value, f }) => [name, orUnknown(value), f ? told(f) : null]),
  names: sorted([...p.names].map(([f, { name }]) => [toldText(f), name])),
  keys: sorted(p.keys.map(told)),
  addresses: p.addresses.map(({ name, list, k }) => name ?? [Number(list.replace('#', '')), ['num', k]]),
  algorithms: p.algorithms.map(({ name, sure, pc }) => [name, sure, pc ?? null]),
  missing: p.missing,
  leftOut: p.leftOut.map(({ text, pcs }) => [text, pcs]),
  assumed: p.assumed,
  rests: p.rests,
  functions: p.functions,
  isInterpreter: p.isInterpreter,
  listing: toldRows(p.listing),
});
