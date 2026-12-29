// Whether a person could read a text as it stands. That has to be shown piece by piece: words, numbers between signs,
// ids and digests. What is left over is not called readable, and a long stretch of it looks packed.
const LEAST = 32; // Letters. A shorter value is an ordinary number or name
const LEAST_OPEN = 24; // Letters that nothing explains, less two for each that a word among them does
const LEAST_BITS = 100; // A long row of zeros and ones says little
const MANY_NUMBERS = 32; // In a row. So many can be bytes, whatever they are called
const DIGEST = /^(?:0x)?(?:[\da-f]{32}|[\da-f]{40}|[\da-f]{64}|[\da-f]{128})$/i; // Nothing is in it
const UUID = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i;

// How often a letter follows another one in words of European languages, 0 is hardly ever: a row for each first letter.
// Counted in the texts and names of this repository and in common words of ten languages.
const FOLLOWS =
  `35662362616777260777455353 52216200430510500532510040 61337107406501720536401021 52147120610303510463411040 74785542412668354887355641 50115500610402500534500020 52016024500314500543400010 60107000701120600424300020 54666562214668650577252334 20004000300000400030300000 60016001502103410240400020 72357310702620720154530040 74117020601233650241400030 61677372514324630277531032 45563552415668560766656332 60326003500611650655400120 00000000000000000000500000 73458340704445730466542051 61527116605432651368614041 71528207710422730675513050 44445331423557340666000011 50107010500020300111100000 60005005500004410440001000 30203100200001140005000110 52113000200224440044201000 30004000200000300000300000`.split(
    ' ',
  );
const USUAL = 4.2; // On average in a word. Letters by chance have 3
const LONGEST_WORD = 30;
// Chinese and Japanese have no blanks between words, but these stand in every longer text.
const COMMON =
  /[的一是不了在人有我他这中大来上国个到说们为子和你地出道也时年得就那要下以生会自着去之过家学\u3040-\u30ff，。、]/gu;
const USUAL_COMMON = 0.12;

const usual = (word) => {
  const plain = word.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
  let sum = 0;
  for (let n = 1; n < plain.length; n++)
    sum += Number(FOLLOWS[plain.charCodeAt(n - 1) - 97]?.[plain.charCodeAt(n) - 97] ?? 3);
  return sum / (plain.length - 1);
};
// What stands between signs, and how many letters of it are explained: words, also `innerWidth` and `NVIDIA`, and
// numbers. `isShort`: too short to tell, such as `x64` or `ps`.
function explainedIn(piece) {
  if (/^\d{1,13}$/.test(piece)) return { explained: piece.length, isShort: piece.length < 3 };
  if (/^\p{Script=Han}|^[\u3040-\u30ff]/u.test(piece))
    return { explained: (piece.match(COMMON)?.length ?? 0) >= piece.length * USUAL_COMMON ? piece.length : 0 };
  if (/^\p{L}{1,3}\d{0,4}$|^\d{1,4}\p{L}{1,3}$/u.test(piece) && !(piece.length === 3 && usual(piece) >= USUAL))
    return { explained: piece.length, isShort: true };
  let explained = 0;
  for (const [word] of piece.matchAll(/\p{Lu}?\p{Ll}+|\p{Lu}+(?!\p{Ll})|\p{Lo}+/gu)) {
    if (word.length > LONGEST_WORD) continue;
    const isLatin = /^\p{Script=Latin}+$/u.test(word);
    if (isLatin ? word.length > 2 && usual(word) >= USUAL : word.length === piece.length) explained += word.length;
  }
  return { explained: explained && /^\p{L}+\d{1,4}$/u.test(piece) ? piece.length : explained };
}
const bitsOf = (text) => {
  const count = new Map();
  for (const char of text) count.set(char, (count.get(char) ?? 0) + 1);
  let bits = 0;
  for (const n of count.values()) bits -= (n / text.length) * Math.log2(n / text.length);
  return { signs: count.size, bits };
};

// The pieces of a text: { from, to, explained, open }, the letters that are for it being readable and against.
function piecesOf(text) {
  const all = [...text.matchAll(/[\p{L}\p{N}\p{M}]+|[^\p{L}\p{N}\p{M}]+/gu)].map(({ 0: piece, index }) => {
    const isSigns = /^[^\p{L}\p{N}\p{M}]/u.test(piece);
    return { piece, isSigns, from: index, to: index + piece.length, ...(!isSigns && explainedIn(piece)) };
  });
  const isShown = (one) => one && !one.isSigns && !one.isShort && one.explained === one.piece.length;
  const isApart = (one) => !one || /^\s|^[.,:;/|_-]$/.test(one.piece);
  return all.map(({ piece, isSigns, isShort, explained, from, to }, n) => {
    const [before, after] = [all[n - 1], all[n + 1]];
    if (isSigns) {
      // Signs are explained by the words beside them, and blanks by themselves.
      const isFine = isShown(before) || isShown(after) || /^(?:\s+|.\s+|\s+.|(.)\1*)$/u.test(piece);
      return { from, to, explained: /^\s+$/.test(piece) ? 1 : 0, open: isFine ? 0 : piece.length };
    }
    if (isShort) return { from, to, explained: isApart(before) && isApart(after) ? piece.length : 0, open: 0 };
    return { from, to, explained, open: piece.length - explained };
  });
}
// The stretch in which the most letters are not explained: { sum, from, to }. A few that are, by chance, do not end it.
function unexplained(text) {
  let best = { sum: 0, from: 0, to: 0 };
  let now = { sum: 0, from: 0 };
  for (const { from, to, explained, open } of piecesOf(text)) {
    const sum = now.sum + open - 2 * explained;
    now = sum > 0 ? { sum, from: now.from } : { sum: 0, from: to };
    if (sum > best.sum) best = { sum, from: now.from, to };
    if (sum > 0 && !open && from === now.from) now.from = to;
  }
  return best;
}

/** The same numbers for any text, or for bytes given as letters: { length, signs, bits }. */
export function measured(text) {
  const { signs, bits } = bitsOf(text);
  return { length: text.length, signs, bits: Math.round(bits * 10) / 10 };
}
/**
 * Null when the text can be read as it is, or is too short to hold anything. Otherwise why that is not shown:
 * { from, to, length, signs, bits } for the stretch that no words explain, `signs` being how many different ones it has
 * and `bits` how much one letter of it tells, or { numbers, least, most, different } for a long row of numbers.
 */
export function notProven(text) {
  if (text.length < LEAST || DIGEST.test(text) || UUID.test(text)) return null;
  const numbers = /^[[\s]*-?\d+(?:[\s,;|]+-?\d+)+[\]\s]*$/.test(text) && text.match(/-?\d+/g).map(Number);
  if (numbers?.length >= MANY_NUMBERS) {
    const [least, most] = numbers.reduce(([a, b], n) => [Math.min(a, n), Math.max(b, n)], [Infinity, -Infinity]);
    const different = new Set(numbers).size;
    if (different > 2) return { numbers: numbers.length, least, most, different, limit: { numbers: MANY_NUMBERS } };
  }
  const { from, to, sum } = unexplained(text);
  const part = text.slice(from, to);
  const { bits } = bitsOf(part);
  if (sum < LEAST_OPEN || bits * part.length < LEAST_BITS) return null;
  return { from, to, ...measured(part), unexplained: sum, limit: { unexplained: LEAST_OPEN, all_bits: LEAST_BITS } };
}
