// What the analysis says about its own reading of a VM, as numbers. The benchmark never counts them as right answers.
// They are compared between two runs, because a mistake in how it checks itself changes nothing else.

import { Shadow, stepsOf } from '../../src/shadow.js';
import { StepCheck } from '../../src/step-check.js';

/** Which state is worth more, see readingOf in src/candidates.js. */
const STATES = { none: 0, wrong: 0, differs: 0, open: 1, assumed: 2, fits: 3, fixed: 3, checked: 4 };

/** vm: from src/vm-recording.js, made: its code(). `word` is the state for a table. */
export function saysOf({ reading, explained, lifted }, made) {
  const { opcodes, explained: known, stepsExplained } = explained.score;
  const { tried = 0, same = 0 } = reading?.trial ?? {};
  return {
    word: reading?.state ?? 'none',
    state: STATES[reading?.state] ?? 0,
    steps: lifted.steps.length,
    explained: stepsExplained,
    opcodes,
    known,
    instructions: made.listing.length,
    missing: made.missing.length,
    assumed: made.rests.length,
    tried,
    same,
  };
}

/**
 * Whether every value that V8 wrote down comes out of the same calculation here, and every jump goes where V8 went. A
 * mistake in a table of calculations agrees with itself, so nothing else shows it. src/shadow.js and src/step-check.js
 * have one each. A usual trace holds few such values, one with `isWhole` all of them.
 */
export function valuesOf(records) {
  const steps = stepsOf(records);
  const followed = new Shadow(records).run(steps);
  const checked = new StepCheck(records, steps).run();
  return {
    odd: followed.odd + checked.odd,
    compared: followed.compared + checked.compared + checked.decided,
  };
}
