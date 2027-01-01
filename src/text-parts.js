// Texts whose letters have sources of their own: { text, from, node, kids }. `from` has one entry for each letter,
// `kids` are the pieces it was put together of, see kidsOf() in src/taint.js. The functions here do on paper what those
// of the language do. Nothing (null) means that it is not known how a text was made.

import { filled } from './limit.js';

export const NOTHING_FROM = new Map(); // The sources of a constant
export const plain = (text) => ({ text, from: filled(text.length, NOTHING_FROM) });

export const join = (parts) => ({
  text: parts.map((p) => p.text).join(''),
  from: parts.flatMap((p) => p.from),
  kids: kidsIn(parts),
});
/** Where the pieces of a text stand in it. */
export function kidsIn(parts) {
  const out = [];
  let at = 0;
  for (const { text, node, kids, put } of parts) {
    const end = at + text.length;
    if (kids) for (const k of kids) out.push({ ...k, start: at + k.start, end: at + k.end, put: put ?? k.put });
    else if (node || put !== undefined) out.push({ node, start: at, end, put });
    at = end;
  }
  return out;
}
/** Adds one letter, or several of one node, to a list of pieces. Letters that follow each other are one piece. */
export function addKid(kids, node, start, size) {
  if (!node) return;
  const last = kids.at(-1);
  if (node.op !== 'part') {
    if (last?.node === node && last.end === start) last.end += size;
    else kids.push({ node, start, end: start + size });
    return;
  }
  const [whole] = node.args;
  const by = node.start - start;
  if (last?.node === whole && last.end === start && last.by === by) last.end += size;
  else kids.push({ node: whole, start, end: start + size, by, map: (a, b) => [a + start + by, b + start + by] });
}

// Changes groups of letters by themselves: `groups` are [start, end, text that comes out].
function regrouped({ text: { length }, from, node }, groups, unite) {
  const out = { text: '', from: [] };
  const letters = []; // For each new letter where the ones it was made of begin and end
  for (const [start, end, made] of groups) {
    out.text += made;
    const all = end - start === 1 ? from[start] : from.slice(start, end).reduce(unite);
    for (let k = 0; k < made.length; k++) {
      out.from.push(all);
      letters.push([start, end]);
    }
  }
  const map = (start, end) => (start < end ? [letters[start][0], letters[end - 1][1]] : [0, 0]);
  return { ...out, kids: node && length ? [{ node, start: 0, end: letters.length, map }] : undefined };
}
/** Changes each letter by itself; one can become several. Null when `change` gives null. */
export function letterwise(part, change) {
  const groups = [];
  const { text } = part;
  for (let n = 0; n < text.length;) {
    const char = String.fromCodePoint(text.codePointAt(n));
    const made = change(char);
    if (made === null) return null;
    groups.push([n, (n += char.length), made]);
  }
  return regrouped(part, groups, (a) => a); // Both halves of a letter come from the same place
}
/** decodeURIComponent and decodeURI: `decode` is one of them. */
export function unescaped(part, decode, unite) {
  const { text } = part;
  const groups = [];
  for (let n = 0; n < text.length;) {
    const start = n;
    let size = 1;
    if (text[n] === '%') {
      const first = Number.parseInt(text.slice(n + 1, n + 3), 16);
      size = 3 * (first < 0x80 ? 1 : first < 0xe0 ? 2 : first < 0xf0 ? 3 : 4);
    }
    n += size;
    try {
      groups.push([start, n, size > 1 ? decode(text.slice(start, n)) : text[start]]);
    } catch {
      return null;
    }
  }
  return regrouped(part, groups, unite);
}
// Sources of a letter that btoa made of two bytes -> { at, high, low }: which place it had among its four, and what its
// first and its last bits are made of.
const halves = new WeakMap();
/**
 * btoa: four letters for three bytes, the two in the middle hold bits of two of them. `isLoose`: whether these are the
 * sources of a text of which nobody knows which letter is of what.
 */
export function toBase64({ text, node, from }, unite, isLoose = () => false) {
  const length = Math.ceil(text.length / 3) * 4;
  const sources = Array.from({ length }, (_, n) => {
    const at = n % 4;
    const first = Math.floor(n / 4) * 3 + [0, 0, 1, 2][at];
    const [high, low] = [first, first + 1].map((byte) => from[byte] ?? NOTHING_FROM);
    if (at === 0 || at === 3) return halves.has(high) ? new Map(high) : high; // What it was in a text before is over
    if (high === low && (!high.size || isLoose(high))) return high;
    const own = new Map(unite(high, low)); // A map of its own, since it stands for this very letter
    halves.set(own, { at, high, low });
    return own;
  });
  const place = (n, inGroup) => Math.min(Math.floor(n / 4) * 3 + inGroup[n % 4], text.length);
  const map = (start, end) => [place(start, [0, 1, 2, 2]), place(end, [0, 1, 1, 2])];
  const kids = node && [{ node, start: 0, end: length, map }];
  return { text: btoa(text), from: sources, kids };
}
/**
 * atob: three bytes for four letters, each made of two of them. One of the two can hold bits of the next byte. What is
 * known of them is used. Of other letters nobody knows it, then a byte has for sure only what cannot be of a neighbour:
 * the first and the last of three have a letter of their own, the one between them has not. `isOne`: the text came in
 * one piece, so each of its letters stands for all of it.
 */
export function fromBase64(part, unite, isOne = false) {
  const { text, from, node } = part;
  // Blanks are allowed, and nobody writes them
  if (!/^([A-Za-z\d+/]{4})*([A-Za-z\d+/]{2}(==)?|[A-Za-z\d+/]{3}=?)?$/.test(text)) return null;
  const made = atob(text);
  const letter = (n) => Math.floor(n / 3) * 4 + (n % 3);
  const map = (start, end) => [letter(start), Math.min(letter(Math.max(end - 1, 0)) + 2, text.length)];
  const bitsOf = (n, half, other) => {
    const [set, at] = [from[n], n % 4];
    if (at === 0 || at === 3) return set; // All its bits are in one byte
    const known = halves.get(set);
    if (known?.at === at) return known[half];
    // The letter behind it, seen from this byte: what it does not have must be of this byte.
    const [beside, behind] = [from[other], from[half === 'low' ? n - 1 : n + 1]];
    const isOwn = (name) => (other % 4 === 0 || other % 4 === 3 ? beside.has(name) : !behind?.has(name));
    if (isOne || [...set.keys()].every(isOwn)) return set;
    return new Map([...set].map(([name, how]) => [name, isOwn(name) || how === 'choice' ? how : 'maybe']));
  };
  const sourcesOf = (_, n) => {
    const at = letter(n);
    return unite(bitsOf(at, 'low', at + 1), bitsOf(at + 1, 'high', at));
  };
  return {
    text: made,
    from: Array.from(made, sourcesOf),
    kids: node && [{ node, start: 0, end: made.length, map }],
  };
}

const MOST_FOUND = 100_000;
/** Where a text or a pattern { source, flags } is in a text: [{ start, end, groups }], or null. */
export function placesOf(text, what, isAll) {
  if (typeof what === 'string') {
    const out = [];
    for (let at = text.indexOf(what); at >= 0; at = text.indexOf(what, at + Math.max(what.length, 1))) {
      out.push({ start: at, end: at + what.length, groups: [] });
      if (!isAll || out.length > MOST_FOUND || at >= text.length) break;
    }
    return out.length > MOST_FOUND ? null : out;
  }
  const { source, flags } = what;
  if (flags.includes('y')) return null; // Where it begins is kept in the object
  const pattern = new RegExp(source, `${flags.replace(/[dg]/g, '')}dg`);
  const out = [];
  for (const { indices } of text.matchAll(pattern)) {
    const [[start, end], ...groups] = indices;
    out.push({ start, end, groups });
    if (!flags.includes('g')) break;
    if (out.length > MOST_FOUND) return null;
  }
  return out;
}
/** A text with something else in these places. `cut(start, end)` gives a piece of it, `put(n)` what comes there. */
export function replaced({ length }, places, cut, put) {
  const parts = [];
  let at = 0;
  for (const [n, { start, end }] of places.entries()) {
    parts.push(cut(at, start), put(n));
    at = end;
  }
  parts.push(cut(at, length));
  return parts.every(Boolean) ? join(parts) : null;
}
/** What a text such as "$1-$&" stands for in one place, or null for the rarer signs. */
export function written({ text, from, node }, { start, end, groups }, cut) {
  if (!text.includes('$')) return { text, from, node };
  const parts = [];
  let at = 0;
  for (const { 0: sign, index } of text.matchAll(/\$(?:\$|&|\d{1,2}|[`'<])/g)) {
    parts.push({ text: text.slice(at, index), from: from.slice(at, index) });
    at = index + sign.length;
    const number = Number(sign.slice(1));
    if (sign === '$$') parts.push({ text: '$', from: from.slice(index, index + 1) });
    else if (sign === '$&') parts.push(cut(start, end));
    else if (number >= 1 && number <= groups.length)
      parts.push(groups[number - 1] ? cut(...groups[number - 1]) : plain('')); // prettier-ignore
    else return null;
  }
  parts.push({ text: text.slice(at), from: from.slice(at) });
  return join(parts);
}
