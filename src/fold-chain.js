// The chain of an event ("because") goes through the functions that called each other, and most of them stand in the
// stack of the event already, or earlier in the chain. Such a run becomes one step that names the first place.
const CALLED = 'called from';
const FEWEST = 3; // Functions in a run; fewer are not worth a second look

/** The sentence of such a step, as a pattern. */
export const FOLDED = String.raw`called from the same \d+ functions as \d+ to \d+ of (?:stack|because)`;

const place = ({ fn, url, line, column }) => JSON.stringify([fn, url, line, column]);

/** The longest run of `places` that starts like `wanted`: { at, length }. */
function sameRun(places, wanted) {
  let best = { at: 0, length: 0 };
  for (let at = 0; at < places.length; at++) {
    let length = 0;
    while (length < wanted.length && places[at + length] === wanted[length]) length++;
    if (length > best.length) best = { at, length };
  }
  return best;
}

/**
 * The chain [{ what, who }] with every repeated run as one step. Numbers count from 1, in the stack [who] or in the
 * chain that is returned.
 */
export function foldChain(stack = [], because = []) {
  const stacked = stack.map(place);
  const out = [];
  const shown = []; // Places of `out`, undefined for a step that is no call or stands for many
  for (let i = 0; i < because.length;) {
    let end = i;
    while (because[end]?.what === CALLED && because[end].who) end++;
    const wanted = because.slice(i, end).map((step) => place(step.who));
    const inStack = sameRun(stacked, wanted);
    const inChain = sameRun(shown, wanted);
    const [{ at, length }, name] = inStack.length >= inChain.length ? [inStack, 'stack'] : [inChain, 'because'];
    if (length >= FEWEST) {
      out.push({ what: `${CALLED} the same ${length} functions as ${at + 1} to ${at + length} of ${name}` });
      i += length;
    } else out.push(because[i++]);
    const last = out.at(-1);
    shown.push(last.what === CALLED && last.who ? place(last.who) : undefined);
  }
  return out;
}
