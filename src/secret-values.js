// The secrets that are known by their value, and where a text holds one.
//
// Whether a value is hidden depends on that value alone. Nothing else in a recording may ever make it readable: a page
// chooses what it stores, sends and names. So there is no list of exceptions here, and there must not be one. The
// name of the browser is the only thing taken out, because the browser says it and no page can change what it said.
import { bytesOf, joined, joinedView, readings, turnedViews } from './spellings.js';
import { ValuesInPieces } from './values-in-pieces.js';
import { leaves } from './unwrap.js';

const BLOCK = 4; // Characters that are looked up at once
const RUN = 8; // So many characters of a longer secret in a row are hidden, wherever the text was cut.
const CERTAIN = 16; // So many are hidden in answers that have nothing to do with where the secret comes from
const PLAIN_RUN = 24; // The same for sentences and code, whose parts are found everywhere.
const TELLING = 8; // A shorter value turns up by accident. It is hidden where it stands, see secrets.js.
const FILTER = 1 << 20;
const TRIVIAL = /^(?:true|false|null|undefined|none|yes|no|on|off|text|password|current-password|new-password)$/i;

const ORDINARY = [
  /^.{0,7}$/s,
  /^[\s\d.,:+-]{0,9}$/,
  /^\d+x\d+$/,
  /^\d{4}-\d\d-\d\d(?:[T ][\d:.]+Z?)?$/,
  /^[A-Z]?[a-z]{1,16}(?:[-_ ./][A-Z]?[a-z]{1,16}){0,3}$/, // Words, such as "accepted" or "text/html"
];
/** By its form alone: a value that says nothing about anybody. */
export const isOrdinary = (value) => ORDINARY.some((form) => form.test(value));

const foldOf = (text) => text.toLowerCase();
const hashAt = (text, i) =>
  (text.charCodeAt(i) + 31 * text.charCodeAt(i + 1) + 961 * text.charCodeAt(i + 2) + 29791 * text.charCodeAt(i + 3)) &
  (FILTER - 1);

// Most values come from one place, and there can be hundreds of thousands of them.
const alsoFrom = (list, name) => (list.includes(name) ? list : [...list, name]);

export class SecretValues {
  #seen = new Map(); // What was already added -> where it came from
  #runs = new Map(); // secret -> { id, least: how many characters in a row give it away, from: where it came from }
  /** The recording whose values are added now. Without one they count in every answer. */
  from;
  #blocks = new Map(); // four characters -> [secret, place] of every secret that holds them there
  #filter = new Uint8Array(FILTER);
  #browser = new Set(); // What the browser calls itself
  #inPieces = new ValuesInPieces();

  /** The user agent and the like, from the browser's own answer. Many sites store it. */
  addBrowser(text) {
    this.#browser.add(foldOf(bytesOf(text)));
  }

  /** What a cookie, a store of the page or a header holds. Parts of JSON, forms and addresses count one by one. */
  add(value) {
    if (typeof value !== 'string' || value.length < TELLING || !this.#isNew(value)) return;
    const parts = leaves(value, undefined, Infinity);
    const isForm = parts[0]?.opened && /^[^=]+=.*&/s.test(value);
    for (const { text, opened } of parts.slice(1)) if (!opened || !/^\s*[[{"]/.test(text)) this.#part(text);
    if (/^\s*[[{"]/.test(value) || isForm) this.#index(value, Infinity);
    else this.#part(value);
  }
  /** A password or the like: also a short one is hidden everywhere. */
  addNamed(value) {
    if (typeof value !== 'string' || value.length < BLOCK || TRIVIAL.test(value)) return;
    const { from } = this;
    this.from = undefined; // People use one password in many places.
    try {
      if (!this.#isNew(`named ${value}`)) return;
      this.#index(value, RUN);
      this.#index(decodeURIComponent(value.replaceAll('+', ' ')), RUN);
    } catch {
      // Not an encoded one
    } finally {
      this.from = from;
    }
  }
  #isNew(value) {
    const known = this.#seen.get(value);
    if (known?.includes(this.from)) return false;
    this.#seen.set(value, known ? alsoFrom(known, this.from) : [this.from]);
    return true;
  }

  #part(value) {
    if (/^https?:\/\//i.test(value) && URL.canParse(value)) this.#address(value);
    else if (!isOrdinary(value)) this.#index(value, /\s|:\/\/|=>|[{(;]/.test(value) ? PLAIN_RUN : RUN);
  }
  // Only what is telling in it, or nobody could see any more where something was sent.
  #address(value) {
    const { hostname, pathname, search, hash, username, password } = new URL(value);
    const parts = [...hostname.split('.'), ...`${pathname}${search}${hash}`.split(/[/?&=#]/), username, password];
    const telling = parts.filter((part) => !isOrdinary(part));
    for (const part of telling) this.#index(part, RUN);
    if (telling.length) this.#index(value, Infinity);
  }

  #index(value, run) {
    this.#spelled(foldOf(bytesOf(value)), run);
    if (!this.#isBrowser(foldOf(bytesOf(value)))) this.#inPieces.add(joined(foldOf(bytesOf(value))), run, this.from);
    // escape() and texts of Windows write such a letter as one byte.
    if (/[\x80-\xff]/.test(value) && !/[^\0-\xff]/.test(value)) this.#spelled(foldOf(value), run);
  }
  #spelled(secret, run) {
    if (secret.length < BLOCK || [...this.#browser].some((name) => name.includes(secret))) return;
    const least = Math.min(run, secret.length);
    const known = this.#runs.get(secret);
    if (known) {
      // A second time can only hide more of it.
      known.from = alsoFrom(known.from, this.from);
      const wasWhole = known.least === secret.length;
      known.least = Math.min(known.least, least);
      if (!wasWhole || least === secret.length) return;
    } else this.#runs.set(secret, { id: this.#runs.size, least, from: [this.from] });
    // Whoever looks at every place of a text needs only every fourth place of the secret.
    const last = least === secret.length ? 0 : secret.length - BLOCK;
    for (let at = known ? BLOCK : 0; at <= last; at += BLOCK) {
      const block = secret.slice(at, at + BLOCK);
      this.#filter[hashAt(block, 0)] = 1;
      const places = this.#blocks.get(block);
      if (places) places.push([secret, at]);
      else this.#blocks.set(block, [[secret, at]]);
    }
  }

  // Every piece of a secret in one reading of a text. They can overlap, and each counts: a page could store the first
  // half of a secret to have the second half left over.
  *#pieces(text, about) {
    const done = new Map(); // The same piece is met again at each of its blocks
    for (let at = 0; at + BLOCK <= text.length; at++) {
      if (!this.#filter[hashAt(text, at)]) continue;
      for (const [secret, place] of this.#blocks.get(text.slice(at, at + BLOCK)) ?? []) {
        const { id, least: usual, from } = this.#runs.get(secret);
        const isNear = !about || from.includes(undefined) || about.some((name) => from.includes(name));
        const least = isNear ? usual : Math.max(usual, CERTAIN);
        const line = id * 0x4000000 + (at - place) + 0x2000000;
        if (done.get(line) > at) continue;
        let [begin, end] = [at, at + BLOCK];
        while (begin > 0 && place - (at - begin) > 0 && text[begin - 1] === secret[place - (at - begin) - 1]) begin--;
        while (end < text.length && text[end] === secret[place + end - at]) end++;
        done.set(line, end);
        if (end - begin >= least && !this.#isBrowser(text.slice(begin, end))) yield [begin, end];
      }
    }
  }
  #isBrowser(run) {
    for (const name of this.#browser) if (name.includes(run)) return true;
    return false;
  }

  // Where the secrets stand in the original of a reading.
  *#places(view, about) {
    const text = foldOf(view.text);
    yield* this.#originals(view, this.#pieces(text, about));
    if (!view.isFirst || !this.#inPieces.mayHold(text)) return;
    const inRow = joined(text);
    if (inRow.length === text.length) return;
    const found = this.#inPieces.find(inRow, about);
    if (found.length) yield* this.#originals(joinedView(view), found);
  }
  // The same when the pieces were turned as well. Its first and last letter are not at the ends then.
  *#turned(root, about) {
    if (!this.#inPieces.mayHoldTurned(foldOf(root.text))) return;
    for (const view of turnedViews(root)) {
      const inRow = joinedView(view);
      for (const [begin, end] of this.#inPieces.find(foldOf(inRow.text), about)) {
        const places = Array.from({ length: end - begin }, (_, n) => begin + n);
        const ends = places.flatMap((i) => [inRow.begin(i), inRow.end(i)]);
        yield [Math.min(...ends), Math.max(...ends)];
      }
    }
  }
  *#originals(view, found) {
    for (const [begin, end] of found) {
      const ends = [view.begin(begin), view.end(end - 1), view.begin(end - 1), view.end(begin)];
      yield [Math.min(...ends), Math.max(...ends)];
    }
  }

  /**
   * The text with `put(length)` in place of every secret. `about` are the recordings the text is about, if that is
   * known. `isFree(text, begin, end)` tells what may stay.
   */
  hide(text, put, { about, isFree } = {}) {
    if (text.length < BLOCK || !this.#runs.size) return text;
    const found = [];
    let isRoot = true;
    for (const view of readings(text)) {
      found.push(...this.#places(view, about));
      if (isRoot) found.push(...this.#turned(view, about));
      isRoot = false;
    }
    return withPut(text, isFree ? found.filter(([begin, end]) => !isFree(text, begin, end)) : found, put);
  }
}

function withPut(text, found, put) {
  if (!found.length) return text;
  found.sort(([a], [b]) => a - b);
  let out = '';
  let done = 0;
  for (let n = 0; n < found.length; n++) {
    const [begin] = found[n];
    let [, end] = found[n];
    while (n + 1 < found.length && found[n + 1][0] <= end) end = Math.max(end, found[++n][1]);
    out += text.slice(done, begin) + put(end - begin);
    done = end;
  }
  return out + text.slice(done);
}
