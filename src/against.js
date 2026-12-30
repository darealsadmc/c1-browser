// What speaks against a place that picks code by numbers being the dispatcher of a VM, as far as the lifted steps tell.
// Nothing is run here, so that the C1 page can ask it too. src/candidates.js asks more.
import { isVm } from './is-vm.js';

const HALF = 0.5;
const NEARLY = 0.9; // Of the steps
const WHY = {
  parser: 'the numbers it reads pick no instructions that differ',
  apart:
    'what its numbers pick uses nothing that the others left and does not say where to go on, as templates for the rows of a table',
  list: 'each number stands at one place of its list and always leads to the same next one, as in flattened code',
};
const TEXT =
  'it reads each list once, one piece after another, and most of the numbers do the same, as the letters of a text do';
const percent = (x) => `${Math.round(x * 100)}%`;

/** The share of the steps of V8 that ran inside the runs, from the moment when the first of them began. */
export const workOf = (lifted) => shareSince(lifted, lifted.runs.find((r) => !r.parent)?.from ?? 0);
/**
 * The same of all steps. What compares two loops of a script has to ask for this: of what comes after its beginning the
 * last loop always did nearly everything, however small it is.
 */
export const shareOf = (lifted) => shareSince(lifted, 0);
function shareSince({ runs, steps, total }, from) {
  if (!steps.length) return 0;
  const inside = runs.filter((r) => !r.parent).reduce((sum, r) => sum + Math.min(r.until, total) - r.from, 0);
  return inside / Math.max(1, total - from);
}

/** Whether most of what V8 did since the VM began happened outside of it, as a text, or null. */
export const elsewhereText = (work) =>
  work < HALF ? `${percent(1 - work)} of what the script did from then on happened outside of it` : null;

/** Whether the formulas leave many of the steps open, as a text, or null. */
export const unexplainedText = ({ steps, stepsExplained }) =>
  stepsExplained < steps * NEARLY ? `its formulas explain only ${stepsExplained} of its ${steps} steps` : null;

/**
 * { signs, work, share, missing, kind }: what src/is-vm.js says, the share of the work since it began and of all work,
 * how many steps could not be cut out, as a text or null, and why it is something else than a VM, or null.
 */
export function signsOf(lifted, { count }) {
  const signs = isVm(lifted);
  const missing = count - lifted.cut;
  return {
    signs,
    work: workOf(lifted),
    share: shareOf(lifted),
    missing: missing > 0 ? `${missing} of its ${count} steps could not be told apart from the one before` : null,
    kind: signs.isText ? TEXT : (WHY[signs.verdict] ?? null),
  };
}
