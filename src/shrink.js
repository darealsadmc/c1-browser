// The smallest part of a failing example that still fails in the same way, by leaving parts out (A. Zeller and R.
// Hildebrandt, "Simplifying and Isolating Failure-Inducing Input", 2002). Knows nothing of what the parts are.

/**
 * `parts` is a list of anything, and what is left keeps its order. `still(parts)` says whether the same thing still
 * happens; it is asked at most `tries` times, never twice about the same list, and also about the empty one.
 * Gives { parts, tried, isSmallest }: `isSmallest` when no single part can be left out any more, which does not mean
 * that no other, smaller example exists. It is false when `tries` ran out first.
 */
export async function shrink(parts, still, { tries = 500 } = {}) {
  let tried = 0;
  const known = new Set(); // Lists that did not do it, as the numbers of their parts
  // null when nobody may ask any more.
  const does = async (list) => {
    const key = list.join();
    if (known.has(key)) return false;
    if (tried >= tries) return null;
    tried++;
    const is = await still(list.map((n) => parts[n]));
    if (!is) known.add(key);
    return !!is;
  };
  let left = [...parts.keys()];
  const done = (isSmallest) => ({ parts: left.map((n) => parts[n]), tried, isSmallest });
  const first = await does(left);
  if (first === null) return done(false);
  if (!first) throw new Error('There is nothing to shrink: it does not happen with all the parts');

  let size = left.length; // How many parts are left out at once
  while (left.length) {
    let isShorter = false;
    // From the end, because what comes later more often hangs on what came before than the other way round.
    for (let end = left.length; end > 0;) {
      const start = Math.max(0, end - size);
      const rest = [...left.slice(0, start), ...left.slice(end)];
      const is = await does(rest);
      if (is === null) return done(false);
      if (is) {
        left = rest;
        isShorter = true;
      }
      end = start;
    }
    if (size > 1) size = Math.min(Math.ceil(size / 2), Math.max(1, left.length));
    else if (!isShorter) break;
  }
  return done(true);
}
