// Whether a person could read a text as it stands. That has to be shown: by words, or by a form that is known, such as
// a number or a date. The rest looks packed when it is long enough to tell, and otherwise nothing is said of it.
const LEAST_OPEN = 24; // Letters that nothing explains, less two for each that a word among them does
const LEAST_BITS = 100; // A long row of zeros and ones says little
const FEW_OPEN = 8; // So many may stay without an explanation in a text of words that is four times as long
const MANY_NUMBERS = 32; // In a row. So many can be bytes, whatever they are called
const TINY = 3; // Signs that hold less than three bytes, such as `en`
const SURE = 3; // How far above chance the pairs of letters in the words are, in standard deviations
// From how many signs on a text by chance is noticed in 99 of 100 cases. Measured by test/proven-measure.js.
const LONG_ENOUGH = { few: 72, 'one case': 40, letters: 120, mixed: 112, many: 144 };
const DIGESTS = { 32: 'an MD5', 40: 'a SHA-1', 64: 'a SHA-256', 128: 'a SHA-512' }; // By hex digits
const UUID = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i;
const FORMS = {
  hex: /^0x[\da-f]{1,16}$/i,
  number: /^[-+]?\d{1,15}(?:\.\d{1,17})?(?:e[-+]\d+)?%?$/i,
  numbers: /^(?:\d{1,13}(?:\.\d+)?[\s.,:;/|x*+()-]{1,3}){1,30}\d{0,13}$/,
  date: /^\d{4}-\d\d-\d\d(?:T\d\d:\d\d(?::\d\d(?:\.\d+)?)?(?:Z|[-+]\d\d:?\d\d)?)?$/,
  colour: /^#(?:[\da-f]{3,4}|[\da-f]{6}|[\da-f]{8})$/i,
  version: /^v?\d+(?:\.\d+){1,4}$/,
  language: /^[a-z]{2,3}(?:-[A-Z][a-z]{3})?(?:-[A-Z]{2})?(?:,[a-z]{2,3}(?:-[A-Z]{2})?(?:;q=0\.\d)?)*$/,
};
// Values that pages send all the time and that are too short to be told from chance by their letters.
const KNOWN = new Set(
  `true false null none auto dark light high low left right home page post click load open close view user name type
  text html json http https utf8 utf-8 win32 linux mobile tablet desktop windows android webkit safari edge brave
  default prompt denied hidden visible screen window undefined nan`.split(/\s+/),
);

// How often a letter follows another one in words of European languages, 0 is hardly ever: a row for each first letter.
// Counted in the texts and names of this repository and in common words of ten languages.
const FOLLOWS =
  `35662362616777260777455353 52216200430510500532510040 61337107406501720536401021 52147120610303510463411040 74785542412668354887355641 50115500610402500534500020 52016024500314500543400010 60107000701120600424300020 54666562214668650577252334 20004000300000400030300000 60016001502103410240400020 72357310702620720154530040 74117020601233650241400030 61677372514324630277531032 45563552415668560766656332 60326003500611650655400120 00000000000000000000500000 73458340704445730466542051 61527116605432651368614041 71528207710422730675513050 44445331423557340666000011 50107010500020300111100000 60005005500004410440001000 30203100200001140005000110 52113000200224440044201000 30004000200000300000300000`.split(
    ' ',
  );
const USUAL = 4.2; // On average in a word. Letters by chance have 3
const LONGEST_WORD = 30;
const FEW_LETTERS = /^[acgt]{5,}$/i; // Usual pairs and no words
// Chinese and Japanese have no blanks between words, but these stand in every longer text.
const COMMON =
  /[的一是不了在人有我他这中大来上国个到说们为子和你地出道也时年得就那要下以生会自着去之过家学\u3040-\u30ff，。、]/gu;
const USUAL_COMMON = 0.12;

// How much more often its letters follow each other than letters by chance, over the whole word, and for how many
// pairs.
const pairsOf = (word) => {
  const plain = word.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
  let sum = 0;
  for (let n = 1; n < plain.length; n++)
    sum += Number(FOLLOWS[plain.charCodeAt(n - 1) - 97]?.[plain.charCodeAt(n) - 97] ?? 3);
  return { sum, pairs: plain.length - 1 };
};
const usual = (word) => {
  const { sum, pairs } = pairsOf(word);
  return sum / pairs;
};
// What stands between signs, and how many letters of it are explained: words, also `innerWidth` and `NVIDIA`, and
// numbers. `isShort`: too short to tell, such as `x64` or `ps`.
function explainedIn(piece) {
  if (FORMS.hex.test(piece)) return { explained: piece.length };
  if (/^\d{1,13}$/.test(piece)) return { explained: piece.length, isShort: piece.length < 3 };
  if (/^\p{Script=Han}|^[\u3040-\u30ff]/u.test(piece))
    return { explained: (piece.match(COMMON)?.length ?? 0) >= piece.length * USUAL_COMMON ? piece.length : 0 };
  if (/^\p{L}{1,3}\d{0,4}$|^\d{1,4}\p{L}{1,3}$/u.test(piece) && !(piece.length === 3 && usual(piece) >= USUAL))
    return { explained: piece.length, isShort: true };
  let explained = 0;
  for (const [word] of piece.matchAll(/\p{Lu}?\p{Ll}+|\p{Lu}+(?!\p{Ll})|\p{Lo}+/gu)) {
    if (word.length > LONGEST_WORD || FEW_LETTERS.test(word)) continue;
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
// In standard deviations, how far the pairs of letters in its words are above those of letters by chance.
const CHANCE = { mean: 2.54, deviation: 2.46 }; // Of one pair, measured with 200,000
function aboveChance(text) {
  let [above, pairs] = [0, 0];
  for (const [word] of text.matchAll(/\p{Lu}?\p{Ll}+|\p{Lu}+(?!\p{Ll})/gu)) {
    if (word.length < 3 || word.length > LONGEST_WORD || FEW_LETTERS.test(word)) continue;
    const one = pairsOf(word);
    above += one.sum - CHANCE.mean * one.pairs;
    pairs += one.pairs;
  }
  return pairs ? above / (CHANCE.deviation * Math.sqrt(pairs)) : 0;
}
const KINDS = [
  ['many', (part) => /[^\w+/=-]/.test(part)],
  ['few', (part, signs) => signs <= 16],
  ['one case', (part) => /^(?:[a-z]+|[A-Z]+)$/.test(part)],
  ['mixed', (part) => /\d/.test(part)],
  ['letters', () => true],
];
const kindOf = (part, signs) => KINDS.find(([, is]) => is(part, signs))[0];
function rowOf(text) {
  const numbers = /^[[\s]*-?\d+(?:[\s,;|]+-?\d+)+[\]\s]*$/.test(text) && text.match(/-?\d+/g).map(Number);
  if (!numbers || numbers.length < MANY_NUMBERS) return undefined;
  const [least, most] = numbers.reduce(([a, b], n) => [Math.min(a, n), Math.max(b, n)], [Infinity, -Infinity]);
  const different = new Set(numbers).size;
  return different > 2 ? { numbers: numbers.length, least, most, different } : undefined;
}
const IDEOGRAPHS = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/gu;
const OTHER =
  /[\p{Script=Cyrillic}\p{Script=Greek}\p{Script=Arabic}\p{Script=Hebrew}\p{Script=Hangul}\p{Script=Thai}]/gu;
// There are no pairs of letters to count for other scripts, so a single word of them is too short to tell.
function isWords(text) {
  const most = text.length / 2;
  if ((text.match(IDEOGRAPHS)?.length ?? 0) > most) return text.length >= 12;
  const others = text.match(OTHER)?.length ?? 0;
  if (others <= most) return aboveChance(text) >= SURE;
  const words = text.match(/\p{L}+/gu);
  return words.length >= 3 && others / words.length <= 10;
}

// By chance a word stands at the end of a packed text. So it is the whole text if there are no words around the
// stretch, and otherwise all up to the next blank.
function wholeOf(text, from, to) {
  if (!isWords(`${text.slice(0, from)} ${text.slice(to)}`)) return { from: 0, to: text.length };
  let before = from;
  while (before > 0 && !/\s/.test(text[before - 1])) before--;
  const after = text.slice(to).search(/\s/);
  return { from: before, to: after < 0 ? text.length : to + after };
}

/**
 * What can be said of a text as it stands: { is, ... }
 * - `readable`, `by` words, a form such as `date`, or being `tiny`.
 * - `unknown`, it looks packed: { from, to, length, signs, bits, unexplained, limit } for the stretch that no words
 *   explain, `signs` being how many different ones it has and `bits` how much one letter of it tells, or
 *   { numbers, least, most, different, limit } for a long row of numbers.
 * - `short`, too short to tell: { length, signs, bits, limit }, the length of that stretch and the one it would need.
 *   With `unexplained` as many letters as in one that looks packed are not explained.
 * - `digest` or `uuid`: { digits, as_long_as }. That can also be a token.
 */
export function judged(text) {
  const digits = text.replace(/^0x/i, '');
  if (/^[\da-f]+$/i.test(digits) && DIGESTS[digits.length] && !/^(.)\1*$/.test(digits))
    return { is: 'digest', digits: digits.length, as_long_as: DIGESTS[digits.length] };
  if (UUID.test(text)) return { is: 'uuid', digits: 32, as_long_as: 'a UUID' };
  const row = rowOf(text);
  if (row) return { is: 'unknown', ...row, limit: { numbers: MANY_NUMBERS } };
  if (text.length <= TINY) return { is: 'readable', by: 'tiny' };
  const [form] = Object.entries(FORMS).find(([, pattern]) => pattern.test(text)) ?? [];
  if (form) return { is: 'readable', by: form };
  // Hex digits with a letter among them can make a word by chance, and the short ones often do.
  const isHex = /^[\da-f]+$/i.test(text) && /\d/.test(text);
  if (KNOWN.has(text.toLowerCase())) return { is: 'readable', by: 'words' };
  const { from, to, sum } = unexplained(text);
  const isMostly = sum < 1 || (sum < FEW_OPEN && sum * 4 <= text.length);
  if (isMostly && !isHex && isWords(text)) return { is: 'readable', by: 'words' };
  const part = sum < 1 ? { from: 0, to: text.length } : wholeOf(text, from, to);
  const said = measured(text.slice(part.from, part.to));
  const needed = LONG_ENOUGH[kindOf(text.slice(part.from, part.to), said.signs)];
  const isOpen = sum >= LEAST_OPEN && said.bits * said.length >= LEAST_BITS;
  if (!isOpen || said.length < needed)
    return { is: 'short', ...part, ...said, ...(isOpen && { unexplained: sum }), limit: { length: needed } };
  const limit = { unexplained: LEAST_OPEN, all_bits: LEAST_BITS, length: needed };
  return { is: 'unknown', ...part, ...said, unexplained: sum, limit };
}
