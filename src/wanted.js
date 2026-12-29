// The text somebody looks for, and where it is in what a recording holds.
import { digestIn, digests } from './digests.js';
import { Buffer } from './platform.js';

const AROUND = 40;
const MOST_COUNTED = 1000; // In one text. Beyond that it only says "at least".
const escaped = (text) => text.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&');
// In bytes that are no text, words are kept as UTF-8 or as UTF-16. Here every byte is one character.
const utf8 = (text) => Buffer.from(text).toString('latin1');
const utf16 = (text) =>
  Array.from({ length: text.length }, (_, i) => text.charCodeAt(i))
    .map((c) => String.fromCharCode(c & 255, c >> 8))
    .join('');
const hexOf = (text) => Array.from(text, (c) => c.charCodeAt(0).toString(16).padStart(2, '0')).join(' ');

function bytesOf(hex) {
  const pairs = hex.replaceAll(/\s|0x|,/gi, '');
  if (!pairs || pairs.length % 2 || /[^\da-f]/i.test(pairs)) throw new Error('Bytes are pairs of hex digits');
  return String.fromCharCode(...pairs.match(/../g).map((pair) => parseInt(pair, 16)));
}
function patternOf(source, flags) {
  try {
    return new RegExp(source, flags);
  } catch (e) {
    throw new Error(`Not a pattern: ${e.message}`, { cause: e });
  }
}

// `exact` also tells upper and lower case apart. A number is only found as a whole number: 192 is not in 1920.
// `as` says what the text is: "text", a "pattern" (regular expression), or "bytes" in hex.
export class Wanted {
  #text;
  #bytes;
  #digests = new Map();
  constructor(text, exact = false, as = 'text') {
    this.text = text;
    this.as = as;
    const flags = exact ? 'g' : 'gi';
    if (as === 'pattern') this.#text = this.#bytes = patternOf(text, flags);
    else if (as === 'bytes') this.#text = this.#bytes = new RegExp(escaped(bytesOf(text)), 'g');
    if (as !== 'text') return;
    const isNumber = /^\d+$/.test(text);
    this.#text = new RegExp(isNumber ? `(?<!\\d)${text}(?!\\d)` : escaped(text), flags);
    this.#bytes = new RegExp(`${escaped(utf8(text))}|${escaped(utf16(text))}`, flags);
  }
  async prepare() {
    if (this.as !== 'text') return this;
    this.#digests = new Map(
      (await digests(new TextEncoder().encode(this.text))).map(([name, digest]) => [digest, name]),
    );
    return this;
  }

  /** Every way a text that holds it can spell it, for an index. */
  get spellings() {
    const written = [...this.#digests.keys()].flatMap((digest) => {
      if (!/^(?:[\da-f]{2}){16,}$/.test(digest)) return [digest];
      const base64 = Buffer.from(digest, 'hex').toString('base64').replace(/=+$/, '');
      return [digest, base64, base64.replaceAll('+', '-').replaceAll('/', '_')];
    });
    return [...new Set([this.text, utf8(this.text), utf16(this.text), ...written])];
  }
  // The first places in a text, and how many there are.
  placesIn(text, most = 1) {
    return this.#look(this.#text, text, most);
  }
  // The same for bytes, where places count bytes.
  placesInBytes(bytes, most = 1) {
    return this.#look(this.#bytes, Buffer.from(bytes.buffer, bytes.byteOffset, bytes.length).toString('latin1'), most);
  }
  #look(pattern, text, most) {
    const places = [];
    let count = 0;
    pattern.lastIndex = 0;
    for (let m; count < MOST_COUNTED && (m = pattern.exec(text));) {
      const [{ length }] = m;
      if (!length) {
        pattern.lastIndex++; // A pattern can fit nothing at all
        continue;
      }
      count++;
      if (places.length >= most) continue;
      const near = around(text, m.index, length);
      places.push({ offset: m.index, length, near: this.as === 'bytes' ? hexOf(near) : near });
    }
    return { count, places, ...(count === MOST_COUNTED && { more: true }) };
  }

  // How a single value holds it: whole, inside, as a digest of it, or not at all (undefined).
  inValue(text) {
    const [place] = this.placesIn(text).places;
    if (place) {
      const whole = text.length === place.length;
      return { how: whole ? 'as it is' : 'inside a longer text', whole, near: place.near };
    }
    const method = this.#digests.size ? this.#digests.get(digestIn(text)) : undefined;
    return method ? { how: `as ${method}`, whole: true, near: text } : undefined;
  }
}

function around(text, at, length) {
  const [from, to] = [Math.max(0, at - AROUND), Math.min(text.length, at + Math.min(length, 200) + AROUND)];
  return `${from ? '...' : ''}${text.slice(from, to)}${to < text.length ? '...' : ''}`;
}
