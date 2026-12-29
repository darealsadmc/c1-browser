// What characters that draw nothing spell. Tag characters and variation selectors carry letters and bytes; two to four
// other ones in a long row carry bits. Emoji, flags and Han characters use some of them for what they are.
import { Buffer } from './platform.js';

// A selector behind a character that has two ways to be drawn, and the three flags that are written with tags.
// Two selectors in a row are never ordinary.
const ORDINARY = new RegExp(
  '(?:\\p{Emoji}[\\ufe0e\\ufe0f]|[\\p{Script=Han}\\p{S}][\\ufe00-\\ufe02\\u{e0100}-\\u{e010f}])' +
    '(?![\\ufe00-\\ufe0f\\u{e0100}-\\u{e01ef}])' +
    '|\\u{1f3f4}\\u{e0067}\\u{e0062}' +
    '(?:\\u{e0065}\\u{e006e}\\u{e0067}|\\u{e0073}\\u{e0063}\\u{e0074}|\\u{e0077}\\u{e006c}\\u{e0073})\\u{e007f}',
  'gu',
);
// Those of Mongolian are left out: four of them carry no bytes, but can stand for bits like any other sign.
const CARRIER = /[\ufe00-\ufe0f\u{e0100}-\u{e01ef}\u{e0020}-\u{e007e}]/gu;
const SELECTOR = /[\ufe00-\ufe0f\u{e0100}-\u{e01ef}]/u;
const LEAST_BYTES = 8; // Fewer selectors than that are a slip of the keyboard
const LEAST_ROW = 32; // Characters in one row
const LEAST_LETTERS = 4;
const MOST_KINDS = 4; // Signs that stand for bits
const MOST_ROW = 65536; // More of one row is not read
const WIDTHS = [8, 7, 16]; // Bits of a letter

/** Letters as tags, and bytes as selectors, wherever they stand in the text. */
function carried(text) {
  const bytes = [];
  let letters = '';
  for (const [c] of text.replace(ORDINARY, '').matchAll(CARRIER)) {
    const n = c.codePointAt(0);
    if (n >= 0xe0100) bytes.push(n - 0xe0100 + 16);
    else if (n >= 0xe0020) letters += String.fromCharCode(n - 0xe0000);
    else bytes.push(n - 0xfe00);
  }
  return letters + (bytes.length < LEAST_BYTES ? '' : Buffer.from(bytes).toString('utf8'));
}

const isWritten = (text) =>
  [...text].length >= LEAST_LETTERS &&
  !/[^\p{L}\p{M}\p{N}\p{P}\p{S}\p{Zs}\t\r\n]/u.test(text) &&
  text.match(/[\p{L}\p{N} ]/gu)?.length >= 0.8 * [...text].length;
const lettersIn = (text) => text.match(/[a-z ]/gi)?.length ?? 0;

function fromNumbers(numbers, width) {
  if (width !== 8) return numbers.some((n) => n > 0xffff) ? '' : String.fromCharCode(...numbers.slice(0, 4096));
  if (numbers.some((n) => n > 255)) return '';
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(Uint8Array.from(numbers));
  } catch {
    return '';
  }
}
const MOST_CODES = 64;
/** The characters of a row by their numbers, for one that was not read. */
export function codesOf(row) {
  const codes = Array.from(
    row.slice(0, MOST_CODES),
    (c) => `U+${c.codePointAt(0).toString(16).toUpperCase().padStart(4, '0')}`,
  );
  return `${codes.join(' ')}${row.length > MOST_CODES ? ` and ${row.length - MOST_CODES} more` : ''}`;
}
/** Every order in which these characters can stand for 0, 1, 2 and 3. */
const orders = (list) =>
  list.length < 2 ? [list] : list.flatMap((x) => orders(list.filter((y) => y !== x)).map((rest) => [x, ...rest]));

function* readings(row, kinds) {
  const base = kinds.length === 2 ? 2 : 4;
  const valueOf = (digits, order, isTurned) => {
    let n = 0;
    for (const c of isTurned ? [...digits].reverse() : digits) n = n * base + order.indexOf(c);
    return n;
  };
  for (const order of orders(kinds))
    for (const width of WIDTHS) {
      const size = base === 2 ? width : width / 2;
      if (!Number.isInteger(size) || row.length % size) continue;
      const parts = Array.from({ length: row.length / size }, (_, i) => row.slice(i * size, (i + 1) * size));
      for (const isTurned of [false, true]) {
        const numbers = parts.map((p) => valueOf(p, order, isTurned));
        yield fromNumbers(numbers, width);
      }
    }
  // Two for the bits, and the third one between two letters
  if (kinds.length !== 3) return;
  for (const between of kinds) {
    const groups = row.split(between).filter(Boolean);
    if (groups.some((g) => g.length > 16)) continue;
    for (const width of groups.every((g) => g.length <= 8) ? [8, 16] : [16])
      yield* inGroups(groups, kinds, between, width);
  }
}
function* inGroups(groups, kinds, between, width) {
  for (const order of orders(kinds.filter((k) => k !== between))) {
    const numbers = groups.map((g) => [...g].reduce((n, c) => n * 2 + order.indexOf(c), 0));
    yield fromNumbers(numbers, width);
  }
}
// One sign between groups of eight others is no accident: such a row is bytes, whatever else it could be read as.
function* bytesIn(row, kinds) {
  if (kinds.length !== 3) return;
  for (const between of kinds) {
    const groups = row.split(between).filter(Boolean);
    if (groups.length >= LEAST_LETTERS && groups.every((g) => g.length === 8))
      yield* inGroups(groups, kinds, between, 8);
  }
}
function bitsIn(signs) {
  const all = [...new Set(signs)];
  if (all.length < 2) return null; // It says nothing but its length
  if (signs.length > MOST_ROW || all.length > MOST_KINDS) return '';
  // Some signs are two units of a string, so each gets a letter.
  const row = Array.from(signs, (c) => 'abcd'[all.indexOf(c)]).join('');
  const kinds = [...new Set(row)];
  const sure = [...bytesIn(row, kinds)].filter(isWritten);
  const texts = sure.length ? sure : [...readings(row, kinds)].filter(isWritten);
  return texts.sort((a, b) => lettersIn(b) / b.length - lettersIn(a) / a.length)[0] ?? '';
}

// Few selectors among few other signs are bits too, and not the bytes that a row of selectors carries.
function areBits(row) {
  const signs = [...row];
  const kinds = new Set(signs).size;
  return (
    signs.length >= LEAST_ROW && kinds > 1 && kinds <= MOST_KINDS && SELECTOR.test(row) && !isWritten(carried(row))
  );
}

/**
 * { message: what was read, unread: rows that carry something that was not read }. `rows` are the characters without a
 * drawing that stand together. The bits of a message that is spread between the letters of a text are not found.
 */
export function hiddenIn(text, rows) {
  const mixed = rows.filter(areBits);
  const others = rows.filter((row) => !mixed.includes(row)).map((row) => row.replace(CARRIER, ''));
  const long = [...mixed, ...others.filter((row) => row.length >= LEAST_ROW)];
  const rest = mixed.reduce((left, row) => left.replace(row, ''), text);
  const found = long.map((row) => [row, bitsIn(row)]).filter(([, said]) => said !== null);
  const message = [carried(rest), ...found.map(([, said]) => said)].filter(Boolean).join('\n');
  return { message, unread: found.filter(([, said]) => !said).map(([row]) => row) };
}
