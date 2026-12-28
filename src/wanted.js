// The text somebody looks for, and where it is in what a recording holds.
import { digests, looksLikeDigest } from './digests.js';

const AROUND = 40;
const MOST_COUNTED = 1000; // In one text. Beyond that it only says "at least".
const escaped = (text) => text.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&');
// In bytes that are no text, words are kept as UTF-8 or as UTF-16.
const inBytes = (text, encoding) => escaped(Buffer.from(text, encoding).toString('latin1'));

// `exact` also tells upper and lower case apart. A number is only found as a whole number: 192 is not in 1920.
export class Wanted {
  #text;
  #bytes;
  #digests;
  constructor(text, exact = false) {
    this.text = text;
    const flags = exact ? 'g' : 'gi';
    const isNumber = /^\d+$/.test(text);
    this.#text = new RegExp(isNumber ? `(?<!\\d)${text}(?!\\d)` : escaped(text), flags);
    this.#bytes = new RegExp(`${inBytes(text, 'utf8')}|${inBytes(text, 'utf16le')}`, flags);
  }
  async prepare() {
    this.#digests = new Map(
      (await digests(new TextEncoder().encode(this.text))).map(([name, digest]) => [digest, name]),
    );
    return this;
  }

  // The first places in a text, and how many there are.
  placesIn(text, most = 1) {
    return this.#look(this.#text, text, most);
  }
  // The same for bytes, where places count bytes.
  placesInBytes(bytes, most = 1) {
    return this.#look(this.#bytes, bytes.toString('latin1'), most);
  }
  #look(pattern, text, most) {
    const places = [];
    let count = 0;
    pattern.lastIndex = 0;
    for (let m; count < MOST_COUNTED && (m = pattern.exec(text)); count++) {
      if (places.length < most) places.push({ offset: m.index, near: around(text, m.index, m[0].length) });
    }
    return { count, places, ...(count === MOST_COUNTED && { more: true }) };
  }

  // How a single value holds it: whole, inside, as a digest of it, or not at all (undefined).
  inValue(text) {
    const [place] = this.placesIn(text).places;
    if (place) {
      const whole = text.length === this.text.length;
      return { how: whole ? 'as it is' : 'inside a longer text', whole, near: place.near };
    }
    const method = looksLikeDigest(text) && this.#digests.get(text.toLowerCase());
    return method ? { how: `as ${method}`, whole: true, near: text } : undefined;
  }
}

function around(text, at, length) {
  const [from, to] = [Math.max(0, at - AROUND), Math.min(text.length, at + Math.min(length, 200) + AROUND)];
  return `${from ? '...' : ''}${text.slice(from, to)}${to < text.length ? '...' : ''}`;
}
