// What the analysis says about its own reading of a VM, as numbers. The benchmark never counts them as right answers.
// They are compared between two runs, because a mistake in how it checks itself changes nothing else.

import { followFrom } from '../../src/core.js';

/** Which state is worth more, see readingOf in core/src/trial/choice.rs. */
const STATES = { none: 0, wrong: 0, differs: 0, open: 1, assumed: 2, fits: 3, fixed: 3, checked: 4 };

/** vm: from src/vm-recording.js, made: from solved() of inside.js. `word` is the state for a table. */
export function saysOf({ reading }, made) {
  const { tried = 0, same = 0 } = reading?.trial ?? {};
  return {
    word: reading?.state ?? 'none',
    state: STATES[reading?.state] ?? 0,
    steps: made.steps.length,
    explained: made.stepsExplained,
    opcodes: made.opcodes,
    known: made.explained,
    instructions: made.listing.length,
    missing: made.missing.length,
    assumed: made.rests.length,
    tried,
    same,
  };
}

/**
 * Whether every value that V8 wrote down comes out of the same calculation in the core, and every jump goes where V8
 * went. A mistake in a table of calculations agrees with itself, so nothing else shows it. A usual trace holds few such
 * values, one with `isWhole` all of them.
 */
export function valuesOf(records) {
  const { odd, compared, decided } = followFrom(records);
  return { odd, compared: compared + decided };
}
