// Whole numbers of a body that can be the words of a cipher. They can also be ids or colours that a page made by
// chance, so they are never called packed: what they stand for is not known, and that is all this says.
//
// Such numbers fill the whole range of their bits evenly, and none is near one just before it. Times are near each
// other, positions of a mouse are small, sizes and prices crowd at one end of every range.
//
// Not seen: fewer than 32 in fields of one name, words of less than 14 bits, and codes that a compression gives.
const ENOUGH = 32;
const [FEWEST_BITS, MOST_BITS] = [14, 64]; // Readings of a page are often smaller and can lie evenly by accident
const NEAR = 1 / 64; // Of the number itself
const BEFORE = 3; // Numbers. Fields that take turns, such as x, y and time, are near the last but one or two
const MOST_OF = 0.9; // The others are a time or a version before the words
const PARTS = 4;
const UNEVEN = 21.1; // Chi-square of four parts: 1 in 10,000 lists by chance is above
const RARE = 1e-4; // How seldom the bytes of a cipher leave so many values out side by side
const WHOLE = /^-?\d{1,20}$/;

/**
 * The fields that hold such numbers, as { at, numbers, bits }. `values` are { at, text } in the order of the body.
 * Places in lists do not tell fields apart: `d.0.1` and `d.7.0` are both `d.*.*`.
 */
export function chanceNumbers(values) {
  const fields = new Map();
  for (const { at, text } of values) {
    if (!WHOLE.test(text)) continue;
    const name = at.replace(/(^|\.)\d+(?=\.|$)/g, '$1*');
    if (!fields.has(name)) fields.set(name, []);
    fields.get(name).push(Number(text));
  }
  const found = [];
  for (const [at, all] of fields) {
    const bits =
      all.length >= ENOUGH &&
      rangeOf(
        all.filter((n, place) => !isNear(all, place, n)),
        all.length,
      );
    if (bits) found.push({ at, numbers: all.length, bits });
  }
  return found;
}

/**
 * Whether bytes lie as those of a cipher do: evenly, and without a wide range of values that none of them has. Pauses
 * between keys and steps of scrolling are below 256 too, but keep to a part of it.
 */
export function fillBytes(bytes) {
  if (!isEven([...bytes].map((n) => n / 256))) return false;
  const seen = [...new Set(bytes)].sort((a, b) => a - b);
  // Below zero they are at the end, so the values stand in a circle.
  const gaps = seen.map((n, i) => (i ? n - seen[i - 1] : n + 256 - seen.at(-1)) - 1);
  return 256 * (1 - Math.max(...gaps) / 256) ** bytes.length > RARE;
}

function isNear(all, place, n) {
  for (let back = 1; back <= Math.min(BEFORE, place); back++)
    if (Math.abs(all[place - back] - n) <= Math.abs(n) * NEAR) return true;
  return false;
}

// In how many bits most of the numbers lie evenly. A few others, such as a time before them, do not matter.
function rangeOf(list, of) {
  for (let bits = FEWEST_BITS; bits <= MOST_BITS; bits++) {
    for (const from of [0, -(2 ** (bits - 1))]) {
      const inside = list.filter((n) => n >= from && n < from + 2 ** bits);
      if (
        inside.length >= Math.max(ENOUGH / 2, list.length * MOST_OF, of / 2) &&
        isEven(inside.map((n) => (n - from) / 2 ** bits))
      )
        return bits;
    }
  }
  return undefined;
}

function isEven(places) {
  const counts = new Array(PARTS).fill(0);
  for (const x of places) counts[Math.floor(x * PARTS)]++;
  const usual = places.length / PARTS;
  return counts.reduce((sum, n) => sum + (n - usual) ** 2 / usual, 0) < UNEVEN;
}
