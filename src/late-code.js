// Where in a long trace code runs that did not run at its beginning. The search for a dispatcher reads the steps with
// formulas, which takes some seconds for each million of them. A script without a VM would pay that for its whole
// trace, so behind the first steps only the beginnings of new code are read. src/step-check.js finds them, and reads
// forty times as fast.
import { StepCheck } from './step-check.js';

const MOST = 8; // Functions whose new code is read
const FEW = 6; // Stretches of new code that say nothing: a dispatcher picks more often
export const WINDOW = 200_000; // Steps that are read from each place on
const OFFSETS = 2 ** 24;

const known = new WeakMap(); // Records -> what was found, which the answer without a VM asks for again

/** { steps, starts }: how many steps there are, and for the busiest new code the state in which it begins. */
export function lateCode(records, bytes, first) {
  if (known.get(records)?.first === first) return known.get(records);
  const pieces = new Map(); // Function and offset -> whether it ran early
  const late = new Map(); // Function -> { stretch, count }
  const open = (stretch, f) => {
    const { number } = f.program.code;
    const piece = number * OFFSETS + f.next;
    const isEarly = pieces.get(piece);
    if (isEarly === undefined) pieces.set(piece, check.steps < first);
    if (isEarly ?? check.steps < first) return;
    if (!late.has(number)) late.set(number, { stretch, count: 0 });
    late.get(number).count++;
  };
  const check = new StepCheck(records, bytes, { open });
  check.run();
  const busiest = [...late.values()].filter(({ count }) => count >= FEW).sort((a, b) => b.count - a.count);
  const starts = busiest.slice(0, MOST).map(({ stretch }) => check.stateAt(stretch));
  const about = { first, steps: check.steps, starts };
  known.set(records, about);
  return about;
}
