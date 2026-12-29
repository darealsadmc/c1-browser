// How a value of a VM was made, short enough for a card: its beginnings and the operations up to it.
const OPERATIONS = 14; // In the card
const BEGINNINGS = 6;
const FIRST = ['reading', 'outside', 'unknown', 'input', 'constant'];

/**
 * The lines of the card for the answer to `origin`: { begins, more, steps, gap, left, isCut }. `more` beginnings and
 * `left` operations are not among them. Operations are left out in the middle, or before all others when `made` itself
 * lacks the first ones; `gap` is that place in `steps`, or -1.
 */
export function chainOf({ ends = [], made = [], all = { made: 0 }, isCut = false }) {
  const used = ends.filter((e) => !(e.kind === 'constant' && e.how === 'choice'));
  const once = new Map(used.map((e) => [`${e.kind} ${e.name ?? ''} ${e.value}`, e]));
  const begins = [...once.values()].sort((a, b) => FIRST.indexOf(a.kind) - FIRST.indexOf(b.kind) || a.step - b.step);
  const steps = made.toSorted((a, b) => a.step - b.step);
  const lacksFirst = isCut || all.made > made.length;
  const before = lacksFirst ? 0 : OPERATIONS / 2;
  const isLong = lacksFirst || steps.length > OPERATIONS;
  const shown = isLong ? [...steps.slice(0, before), ...steps.slice(before - OPERATIONS)] : steps;
  return {
    begins: begins.slice(0, BEGINNINGS),
    more: Math.max(0, begins.length - BEGINNINGS),
    steps: shown,
    gap: isLong ? before : -1,
    left: all.made - shown.length,
    isCut,
  };
}
