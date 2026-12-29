// Reads a text the way whoever it is for would: with everything decoded that hides what it says. Unlike unwrap.js it
// needs no whole value. It works on any piece of a text and knows for each character where that stood in the original.
import { NAMED } from './letters.js';
import { Buffer, unpack } from './platform.js';

const DEEP = 8;
const ESCAPED = { n: '\n', r: '\r', t: '\t', b: '\b', f: '\f', v: '\v' };
// %41 and %u0041, \x41 and \u0041 and \", &amp; and &#65;
const CODES = {
  percent: /%u([\da-f]{4})|%([\da-f]{2})/gi,
  escape: /\\(?:u([\da-f]{4})|x([\da-f]{2})|u\{([\da-f]{1,6})\}|([^]))/gi,
  entity: /&(?:#x([\da-f]{1,6})|#(\d{1,7})|(\w{2,8}));/gi,
};
const ALL = new RegExp(
  Object.values(CODES)
    .map((code) => code.source)
    .join('|'),
  'gi',
);
const isWide = /[^\0-\xff]/;
const utf8 = (text) => Buffer.from(text, 'utf8').toString('latin1');
const pointOf = (n) => (n <= 0x10ffff ? utf8(String.fromCodePoint(n)) : '');

const same = (i) => i;
const next = (i) => i + 1;

// A text with one character for each byte of its UTF-8. `begin(i)` and `end(i)` say where each stood in the original.
class View {
  isFirst = false; // The first reading with these letters in this order: others differ only in what stands between them
  isWritten = false; // The text itself, or it without its escapes: `\n` in JSON puts a letter between two pieces
  constructor(text, begin = same, end = next) {
    Object.assign(this, { text, begin, end });
  }
  static of(text) {
    if (!/[^\0-\x7f]/.test(text)) return new View(text);
    const [out, from, to] = [[], [], []];
    for (let at = 0; at < text.length;) {
      const char = String.fromCodePoint(text.codePointAt(at));
      for (const byte of utf8(char)) {
        out.push(byte);
        from.push(at);
        to.push(at + char.length);
      }
      at += char.length;
    }
    return View.at(out.join(''), from, to);
  }
  static at(text, from, to) {
    return new View(text, (i) => from[i], (i) => to[i]); // prettier-ignore
  }
  // `change(match)` gives the characters that stand for it.
  replaced(pattern, change) {
    const pieces = []; // [first place in the new text, place in this one, length here if it was replaced]
    const out = [];
    let [size, done] = [0, 0];
    const push = (text, ...piece) => {
      if (text) pieces.push([size, ...piece]);
      out.push(text);
      size += text.length;
    };
    for (const match of this.text.matchAll(pattern)) {
      push(this.text.slice(done, match.index), done);
      push(change(match), match.index, match[0].length);
      done = match.index + match[0].length;
    }
    if (!done) return undefined;
    push(this.text.slice(done), done);
    const pieceOf = (i) => {
      let [low, high] = [0, pieces.length - 1];
      while (low < high) {
        const middle = (low + high + 1) >> 1;
        if (pieces[middle][0] <= i) low = middle;
        else high = middle - 1;
      }
      return pieces[low];
    };
    const begin = (i) => {
      const [first, place, length] = pieceOf(i);
      return this.begin(length ? place : place + i - first);
    };
    const end = (i) => {
      const [first, place, length] = pieceOf(i);
      return this.end(length ? place + length - 1 : place + i - first);
    };
    return new View(out.join(''), begin, end);
  }
  // Bytes written with several characters each, from the place `at`. `spanOf(i)` gives the first and the last of them.
  coded(bytes, at, spanOf) {
    const begin = (i) => this.begin(at + spanOf(i)[0]);
    const end = (i) => this.end(at + spanOf(i)[1]);
    return new View(bytes.toString('latin1'), begin, end);
  }
  // Everything in it stands for the whole of a piece.
  whole(text, at, length) {
    return new View(text, () => this.begin(at), () => this.end(at + length - 1)); // prettier-ignore
  }
}

const code = (...hex) => {
  const found = hex.find((h) => h !== undefined);
  return found && parseInt(found, 16);
};
// One byte is a byte, whatever character it is part of.
const byteOr = (byte, ...points) => (byte === undefined ? pointOf(code(...points)) : String.fromCharCode(code(byte)));
function percent([, wide, byte]) {
  return byteOr(byte, wide);
}
function escape([, wide, byte, point, char]) {
  return char === undefined ? byteOr(byte, wide, point) : (ESCAPED[char] ?? char);
}
function entity([whole, hex, decimal, name]) {
  if (name) return utf8(NAMED.get(name) ?? NAMED.get(name.toLowerCase()) ?? whole);
  return pointOf(decimal === undefined ? code(hex) : Number(decimal));
}
const all = ([whole, ...g]) =>
  whole[0] === '%'
    ? percent([whole, ...g.slice(0, 2)])
    : whole[0] === '\\'
      ? escape([whole, ...g.slice(2, 6)])
      : entity([whole, ...g.slice(6)]);

function* replacements(view) {
  const { text } = view;
  const kinds = [
    text.includes('%') && [CODES.percent, percent],
    text.includes('\\') && [CODES.escape, escape],
    text.includes('&') && [CODES.entity, entity],
  ].filter(Boolean);
  // All at once first: only that is taken apart further, or every layer would triple the work.
  if (kinds.length) yield [view.replaced(ALL, all), true];
  if (kinds.length > 1) for (const [pattern, change] of kinds) yield [view.replaced(pattern, change), false];
  if (/\+/.test(text)) yield [view.replaced(/\+/g, () => ' '), false];
  // Two bytes for each character, as Windows keeps texts, and separators inside a value
  if (text.includes('\0')) yield [view.replaced(/\0/g, () => ''), true];
}

function opened(bytes) {
  const kind = bytes[0] === 0x1f && bytes[1] === 0x8b ? 'gzip' : bytes[0] === 0x78 ? 'deflate' : undefined;
  try {
    return kind && unpack(kind, bytes).toString('latin1');
  } catch {
    return undefined;
  }
}
function* packed(view, bytes, at, length) {
  const inner = opened(bytes);
  if (inner) yield [view.whole(inner, at, length), true];
}
function* segments(view) {
  const { text } = view;
  for (const { 0: found, index } of text.matchAll(/[\w+/-]{10,}/g)) {
    // A piece can begin anywhere inside the four characters that belong together.
    for (let shift = 0; shift < 4; shift++) {
      const bytes = Buffer.from(found.slice(shift), 'base64');
      const span = (i) => [shift + Math.floor((i * 8) / 6), shift + Math.floor((i * 8 + 7) / 6)];
      yield [view.coded(bytes, index, span), true];
      if (!shift) yield* packed(view, bytes, index, found.length);
    }
  }
  for (const { 0: found, index } of text.matchAll(/[\da-f]{14,}/gi)) {
    for (const shift of [0, 1]) {
      const bytes = Buffer.from(found.slice(shift), 'hex');
      yield [view.coded(bytes, index, (i) => [shift + 2 * i, shift + 2 * i + 1]), true];
      if (!shift) yield* packed(view, bytes, index, found.length);
    }
  }
  // Bytes one by one: 73 69 64, 0x73,0x69 or 73:69:64, and 115,105,100
  for (const { 0: found, index } of text.matchAll(/(?:(?:0x)?[\da-f]{2}[\s:,;-]{1,3}){6,}(?:0x)?[\da-f]{2}\b/gi)) {
    yield [listed(view, found, index, /(?:0x)?([\da-f]{2})/gi, 16), true];
  }
  for (const { 0: found, index } of text.matchAll(/(?:\d{1,5}[\s,;]{1,3}){6,}\d{1,5}/g)) {
    yield [listed(view, found, index, /()\d+/g, 10), true];
  }
}
function listed(view, found, index, pattern, base) {
  const [from, to] = [[], []];
  let text = '';
  for (const { 0: whole, 1: digits, index: at } of found.matchAll(pattern)) {
    const n = parseInt(digits || whole, base);
    const chars = n < 256 ? String.fromCharCode(n) : pointOf(n);
    text += chars;
    for (let i = 0; i < chars.length; i++) {
      from.push(view.begin(index + at));
      to.push(view.end(index + at + whole.length - 1));
    }
  }
  return View.at(text, from, to);
}
function backwards(view) {
  const last = view.text.length - 1;
  const text = Array.from(view.text).reverse().join('');
  return new View(text, (i) => view.begin(last - i), (i) => view.end(last - i)); // prettier-ignore
}

const APART = /[^a-z\d]+/gi;
const NOT_SMALL = /[^a-z\d]+/g;

// The pieces of a text, its rows of letters and digits, from the last to the first, or each from its own end.
// `placeOf(i)`: where a character stood in the text that was turned.
function turned(view, change) {
  const pieces = view.text.split(APART);
  if (pieces.length < 3) return undefined;
  const text = change(pieces).join(' ');
  let places;
  const placeOf = (i) => {
    if (!places) {
      const own = [];
      for (const { index, 0: piece } of view.text.matchAll(/[a-z\d]+|^(?![a-z\d])|(?<![a-z\d])$/gi))
        own.push(Array.from(piece, (_, n) => index + n));
      places = change(own).flatMap((list) => [...list, -1]); // -1 stands for what is between two pieces
    }
    return places[i];
  };
  return new View(text, (i) => view.begin(placeOf(i)), (i) => view.end(placeOf(i))); // prettier-ignore
}
const lastFirst = (pieces) => pieces.toReversed();
const eachTurned = (pieces) =>
  pieces.map((piece) => (typeof piece === 'string' ? Array.from(piece).reverse().join('') : piece.toReversed()));
/** Readings in which only a value that somebody took to pieces can show: its pieces were turned as well. */
export const turnedViews = (view) => [turned(view, lastFirst), turned(view, eachTurned)].filter(Boolean);

/** The letters and digits of a text in small letters: what is left of a value that somebody took to pieces. */
export const joined = (text) => text.replace(NOT_SMALL, '');
/** The same of a reading, with the places in the original. */
export const joinedView = (view) => view.replaced(APART, () => '');

/** Every reading of a text. `begin(i)` and `end(i)` give the place of its characters in the original. */
export function* readings(original) {
  const root = View.of(original);
  root.isFirst = root.isWritten = true;
  yield root;
  const back = backwards(root);
  back.isFirst = true;
  yield back;
  // The bytes of a text that was read with one character for each
  if (/[\x80-\xff]/.test(original) && !isWide.test(original)) yield new View(original);
  const rest = [[root, DEEP]];
  while (rest.length) {
    const [view, deep] = rest.pop();
    for (const [isEscape, from] of [
      [true, replacements(view)],
      [false, segments(view)],
    ]) {
      for (const [next, goesOn] of from) {
        if (!next?.text) continue;
        next.isFirst = goesOn;
        next.isWritten = goesOn && view.isWritten && isEscape;
        yield next;
        if (next.isWritten) {
          const turnedRound = backwards(next);
          turnedRound.isFirst = true;
          yield turnedRound;
        }
        if (goesOn && deep > 1) rest.push([next, deep - 1]);
      }
    }
  }
}
/** A text as the readings write it. */
export const bytesOf = utf8;
