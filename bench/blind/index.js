// The blind VM: written before its author had read src/shadow.js or src/lift.js, so that it does not suit them by
// accident.
// build('cipher', { seed: 5, nested: true }) gives { code, truth, inputs, unseen }. `code` is an expression that
// gives the
// protected function; every seed gives other numbers, names, keys and orders for the same source.
import { instructionsOf } from './frontend.js';
import { buildInner } from './inner.js';
import { buildOuter } from './outer.js';
import { PROGRAMS } from './programs.js';

export { PROGRAMS };

export function build(name, { seed = 1, nested = true } = {}) {
  const { source, inputs, unseen } = PROGRAMS[name];
  const functions = instructionsOf(source);
  const inner = nested ? buildInner(functions, seed * 31 + 7) : undefined;
  const outer = buildOuter(inner ? instructionsOf(inner.source) : functions, seed);
  return { name, source, code: outer.code, inputs, unseen, truth: { outer: outer.truth, inner: inner?.truth } };
}

/** What the program answers without any VM. */
export const answerOf = (name, given) => new Function(`${PROGRAMS[name].source}\nreturn main(...arguments);`)(...given);
