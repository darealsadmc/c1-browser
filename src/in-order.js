// Pairs two lists of the same things, of which either can lack some, without changing their order.
const MOST = 4_000_000; // Comparisons
const ALONE = 1; // What it costs to leave one without a partner

/**
 * The pairs [a, b] that cost least in all. `apart(a, b)` is what a pair costs: 0 for the same thing, Infinity for two
 * that cannot be one. Lists too long to compare all with all are paired from the front.
 */
export function inOrder(first, second, apart) {
  const [n, m] = [first.length, second.length];
  if (n * m > MOST) return fromTheFront(first, second, apart);
  const wide = m + 1;
  const least = new Float64Array((n + 1) * wide); // Of what is left from here on
  for (let i = n; i >= 0; i--) {
    for (let j = m; j >= 0; j--) {
      if (i === n || j === m) {
        least[i * wide + j] = (n - i + m - j) * ALONE;
        continue;
      }
      const alone = Math.min(least[(i + 1) * wide + j], least[i * wide + j + 1]) + ALONE;
      least[i * wide + j] = Math.min(alone, least[(i + 1) * wide + j + 1] + apart(first[i], second[j]));
    }
  }
  const pairs = [];
  for (let i = 0, j = 0; i < n && j < m;) {
    const now = least[i * wide + j];
    if (now === least[(i + 1) * wide + j + 1] + apart(first[i], second[j])) pairs.push([first[i++], second[j++]]);
    else if (now === least[(i + 1) * wide + j] + ALONE) i++;
    else j++;
  }
  return pairs;
}

const AHEAD = 50;
function fromTheFront(first, second, apart) {
  const pairs = [];
  let j = 0;
  for (const a of first) {
    let best;
    for (let k = j; k < Math.min(j + AHEAD, second.length); k++) {
      const cost = apart(a, second[k]);
      if (cost < ALONE && !(cost >= best?.cost)) best = { k, cost };
    }
    if (!best) continue;
    pairs.push([a, second[best.k]]);
    j = best.k + 1;
  }
  return pairs;
}
