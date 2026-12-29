// The secrets that are known by their value, and every way a text can hold one: as it is, inside an address, JSON or
// HTML, as base64 at any position, as hex, as codes of characters, and cut off at either end.
import { Buffer } from './platform.js';
import { leaves } from './unwrap.js';

const BLOCK = 5; // Characters that are looked up at once
const RUN = 10; // So many characters of a longer secret in a row are hidden, wherever the text was cut.
const PLAIN_RUN = 24; // The same for sentences and code, whose parts are found everywhere.
const TELLING = 8; // A shorter value turns up by accident. It is hidden where it stands, see secrets.js.
const PACKED = 8192; // A longer value is only looked for as it is.
const CODES = 512;
const FILTER = 1 << 20;
const TRIVIAL = /^(?:true|false|null|undefined|none|yes|no|on|off|text|password|current-password|new-password)$/i;

const ORDINARY = [
  /^.{0,7}$/s,
  /^[\s\d.,:+-]{0,9}$/,
  /^\d+x\d+$/,
  /^\d{4}-\d\d-\d\d(?:[T ][\d:.]+Z?)?$/,
  /^[A-Z]?[a-z]+(?:[-_ ./][A-Z]?[a-z]+)*$/, // Words, such as "accepted" or "text/html"
  /^(?:https?:)?\/\/[^?#]*$/, // An address without anything about a visitor
];
export const isOrdinary = (value) => ORDINARY.some((form) => form.test(value));

const base64 = (bytes) => Buffer.from(bytes).toString('base64').replace(/=+$/, '');
// Only the characters that do not depend on what stands before and after it.
function base64At(bytes, offset) {
  const text = base64(Buffer.concat([Buffer.alloc(offset), bytes]));
  return text.slice([0, 2, 3][offset], (offset + bytes.length) % 3 ? -1 : undefined);
}
function* spellings(value) {
  const escaped = (text) => JSON.stringify(text).slice(1, -1);
  yield value;
  const percent = encodeURIComponent(value);
  for (const text of [percent, percent.replaceAll('%20', '+')]) {
    yield text;
    yield text.replace(/%../g, (code) => code.toLowerCase());
  }
  yield encodeURIComponent(percent);
  yield escaped(value);
  yield escaped(escaped(value));
  yield escaped(escaped(escaped(value)));
  yield value.replaceAll('/', '\\/');
  yield value.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;');
}
function* packed(value) {
  const bytes = Buffer.from(value, 'utf8');
  for (const offset of [0, 1, 2]) {
    const text = base64At(bytes, offset);
    yield [text, 14];
    yield [text.replaceAll('+', '-').replaceAll('/', '_'), 14];
  }
  yield [bytes.toString('hex'), 20];
  yield [bytes.toString('hex').toUpperCase(), 20];
  if (bytes.length > CODES) return;
  yield [bytes.join(','), 40];
  yield [bytes.join(', '), 50];
}

const hashAt = (text, i) =>
  (text.charCodeAt(i) +
    31 * text.charCodeAt(i + 1) +
    961 * text.charCodeAt(i + 2) +
    29791 * text.charCodeAt(i + 3) +
    923521 * text.charCodeAt(i + 4)) &
  (FILTER - 1);

export class SecretValues {
  #seen = new Set(); // What was already added
  #forms = new Map(); // text -> how many characters in a row give it away
  #blocks = new Map(); // five characters -> [text, place] of every form that holds them there
  #filter = new Uint8Array(FILTER);
  #short = new Set();
  #open = new Set(); // What a page may say aloud: the browser it runs in and the addresses of sites

  /** A text that is no secret, also when a secret holds it. */
  allow(text) {
    if (text.length >= BLOCK) this.#open.add(text);
  }

  /** What a cookie, a store of the page or a header holds, whole. Parts of JSON and forms count one by one. */
  add(value) {
    if (typeof value !== 'string' || value.length < TELLING || this.#seen.has(value)) return;
    this.#seen.add(value);
    const parts = leaves(value);
    if (/^\s*[[{"]/.test(value) || (parts[0]?.opened && /^[^=]+=.*&/s.test(value))) this.#form(value, Infinity);
    else this.#add(value);
    for (const { text, opened } of parts.slice(1)) if (!opened || !/^\s*[[{"]/.test(text)) this.#add(text);
  }
  /** A password or the like: also a short one is hidden everywhere. */
  addNamed(value) {
    if (typeof value !== 'string' || value.length < 4 || TRIVIAL.test(value) || this.#seen.has(`named ${value}`))
      return;
    this.#seen.add(`named ${value}`);
    this.#spell(value, RUN);
    try {
      this.#spell(decodeURIComponent(value.replaceAll('+', ' ')), RUN);
    } catch {}
  }

  #add(value) {
    if (isOrdinary(value) || this.#open.has(value)) return;
    const isPlain = /\s|:\/\/|=>|[{(;]/.test(value);
    this.#spell(value, isPlain ? PLAIN_RUN : RUN);
  }
  #spell(value, run) {
    for (const text of spellings(value)) this.#form(text, run);
    if (value.length < PACKED) for (const [text, least] of packed(value)) this.#form(text, Math.max(least, run));
  }
  #form(text, run) {
    const least = Math.min(run, text.length);
    if (text.length < BLOCK) {
      this.#short.add(text);
      return;
    }
    if (this.#forms.get(text) <= least) return;
    const isNew = !this.#forms.has(text);
    this.#forms.set(text, least);
    if (!isNew) return;
    // Whoever looks at every place of a text needs only every fifth place of the secret.
    for (let at = 0; at + BLOCK <= text.length; at += least === text.length ? text.length : BLOCK) {
      const block = text.slice(at, at + BLOCK);
      this.#filter[hashAt(block, 0)] = 1;
      const places = this.#blocks.get(block);
      if (places) places.push([text, at]);
      else this.#blocks.set(block, [[text, at]]);
    }
  }

  // The longest piece of a secret around this place, not before `from`.
  #around(text, at, from) {
    let best;
    for (const [secret, place] of this.#blocks.get(text.slice(at, at + BLOCK)) ?? []) {
      let [begin, end] = [at, at + BLOCK];
      while (begin > from && place - (at - begin) > 0 && text[begin - 1] === secret[place - (at - begin) - 1]) begin--;
      while (end < text.length && text[end] === secret[place + end - at]) end++;
      const isWhole = end - begin >= this.#forms.get(secret);
      if (isWhole && end - begin > (best ? best.end - best.begin : 0)) best = { begin, end };
    }
    if (!best) return undefined;
    const run = text.slice(best.begin, best.end);
    for (const open of this.#open) if (open.includes(run)) return undefined;
    return best;
  }

  /** The text with `put(length)` in place of every secret. */
  hide(text, put) {
    let out = '';
    let done = 0;
    for (let at = 0; at + BLOCK <= text.length;) {
      const found = this.#filter[hashAt(text, at)] && this.#around(text, at, done);
      if (!found) {
        at++;
        continue;
      }
      out += text.slice(done, found.begin) + put(found.end - found.begin);
      at = done = found.end;
    }
    out = done ? out + text.slice(done) : text;
    for (const secret of this.#short) if (out.includes(secret)) out = out.replaceAll(secret, () => put(secret.length));
    return out;
  }
}
