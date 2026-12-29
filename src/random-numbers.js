// Whether a long list of whole numbers looks like the output of a cipher: words of 16, 32 or any other number of bits.
// Such numbers fill the whole range of their bits evenly and none says anything about the next. Times rise, positions of
// a mouse stay near the one before, sizes and counts crowd somewhere.
//
// Not seen: fewer than 32 numbers, numbers of less than 14 bits, two kinds of numbers taking turns, and codes that a compression gives, which crowd.
const ENOUGH = 32;
const FEWEST_BITS = 14; // Readings of a page are often smaller and can lie evenly by accident
const PARTS = 4;
const UNEVEN = 21.1; // Chi-square of four parts: 1 in 10,000 random lists is above
const TIED = 4; // Standard deviations. How far a list by chance is from no tie to its neighbours
const NEAR = [1, 2, 3]; // Pairs and triples that take turns, such as x, y and time, show here
const MOST = 20_000; // Numbers. Later ones would change nothing

/** @param {number[]} list */
export function looksRandom(list) {
  if (list.length < ENOUGH || !list.every(Number.isInteger)) return false;
  const some = list.slice(0, MOST);
  const [least, most] = some.reduce(([a, b], n) => [Math.min(a, n), Math.max(b, n)], [Infinity, -Infinity]);
  if (new Set(some).size < some.length / 2) return false;
  const half = 2 ** Math.ceil(Math.log2(Math.max(most + 1, -least)));
  const [from, size] = least < 0 ? [-half, 2 * half] : [0, half];
  if (size < 2 ** FEWEST_BITS) return false;
  const places = some.map((n) => (n - from) / size);
  return isEven(places) && NEAR.every((far) => Math.abs(tieOf(places, far)) * Math.sqrt(places.length) < TIED);
}

function isEven(places) {
  const counts = new Array(PARTS).fill(0);
  for (const x of places) counts[Math.min(PARTS - 1, Math.floor(x * PARTS))]++;
  const usual = places.length / PARTS;
  return counts.reduce((sum, n) => sum + (n - usual) ** 2 / usual, 0) < UNEVEN;
}

// The correlation of each number with the one `far` behind it.
function tieOf(places, far) {
  const mean = places.reduce((sum, x) => sum + x, 0) / places.length;
  let [together, alone] = [0, 0];
  for (const [n, x] of places.entries()) {
    alone += (x - mean) ** 2;
    if (n + far < places.length) together += (x - mean) * (places[n + far] - mean);
  }
  return alone ? together / alone : 1;
}
