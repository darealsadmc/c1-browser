// The gate every answer passes on its way to an agent, see harness() in verbs.js. It keeps cookies, stored values,
// headers that open an account, passwords and card numbers of the person from whoever asks. docs/AGENTS.md says what
// it cannot find.
//
// Two rules work together: what stands under a telling name is hidden there, and a value known from any recording is
// hidden wherever it turns up, however it is written.
import { unpack } from './platform.js';
import { isOwnAt } from './own-words.js';
import { SECRET_HEADER } from './secret-headers.js';
import { isStore, SecretSources, tagsOf } from './secret-sources.js';
import { SecretValues } from './secret-values.js';
import { FIELD_NAMES } from './field-names.js';
import { isOrigin } from './untrusted.js';
import { leavesNow } from './unwrap.js';

const NAME = String.raw`[\w.$\-\[\]%]*(?:passw(?:or)?d|passphrase|passcode|pwd|cvv|cvc|card[_-]?num(?:ber)?)[\w\-\[\]%]*`;
const KEYED = new RegExp(`^(?:.*[ .])?${NAME}$`, 'i'); // "body user.password"
const PLACES = [
  // "password":"..." also inside a text that is JSON itself, and up to its end when it was cut
  new RegExp(String.raw`((?<deep>\\*)"${NAME}\k<deep>"\s*:\s*\k<deep>")(?<value>[^]*?)(?=(?<!\\)\k<deep>"|$)`, 'gi'),
  // password=... in an address or a form
  new RegExp(String.raw`((?:^|[?&;\s"])${NAME}=)(?<value>[^&\s"]+)`, 'gi'),
  // A part of a multipart form
  new RegExp(String.raw`(name=\\*"${NAME}\\*"(?:\\r\\n|\r?\n){2})(?<value>[^\r\n\\]+)`, 'gi'),
];
const BESIDE = ['text', 'value', 'values', 'data']; // Where the value stands when another field holds its name
const STORED = [...BESIDE, 'answer', 'answers', 'gave', 'given', 'got', 'was', 'now', 'before', 'after', 'near'];
const CODED = 8; // A shorter list of numbers is no text.
const PIECE = 12; // Characters. Longer ones of a secret are found one by one.
export const markOf = (length) => `<hidden: ${length} characters>`;
const MARK = /<hidden: \d+ characters>/g;
// A page can write a mark as well. Only a text that is nothing else counts as one.
const isMark = (text) => text.replace(MARK, '') === '';

const marksIn = (x) =>
  typeof x === 'string'
    ? (x.match(MARK)?.length ?? 0)
    : x && typeof x === 'object'
      ? Object.values(x).reduce((n, v) => n + marksIn(v), 0)
      : 0;
const isMap = (x) => x && typeof x === 'object' && !Array.isArray(x);
const mapped = (x, change) => Object.fromEntries(Object.entries(x).map(([key, v]) => [key, change(key, v)]));
// Text of a page stands in an object that says so.
const wordsOf = (x) =>
  [x.field, x.at, x.name, x.api, x.what, x.header]
    .map((n) => n?.text ?? n?.api ?? n)
    .filter((n) => typeof n === 'string');

/** Adds what stands under the name of a password or a card in a form, an address or JSON. */
export function learnNamed(values, text) {
  for (const place of PLACES) for (const { groups } of text.matchAll(place)) values.addNamed(groups.value);
  for (const { at, text: value } of leavesNow(text, unpack, Infinity)) if (KEYED.test(at)) values.addNamed(value);
}

const OWN = new Set(FIELD_NAMES);

export class Secrets {
  #values = new SecretValues();
  #sources = new SecretSources(this.#values, (text) => learnNamed(this.#values, text));

  #options = { isFree: isOwnAt };

  /**
   * Before an answer is hidden: collects what the recordings behind it hold. `names` are the recordings and files the
   * answer is about, if that is known.
   */
  learn(store, input, live, names) {
    this.#sources.read(store, input, live);
    this.#options = { isFree: isOwnAt, about: names && tagsOf(store, names, live) };
  }
  #hidden(text) {
    return this.#values.hide(text, markOf, this.#options);
  }

  /**
   * The answer without secrets, and how many places were hidden. `isCode`: it is full of words like "password".
   * `isStored`: its values were just taken from what a page keeps.
   */
  hide(answer, { isCode = false, isStored = false } = {}) {
    // What is known goes first: then no rule about names can cut a value in two.
    const known = this.#known(isStored ? this.#stored(answer) : answer);
    // Names in the answer can teach new values, and those may stand elsewhere in it.
    const result = isCode ? known : this.#known(this.#named(known));
    return { result, count: marksIn(result) };
  }

  #text(text) {
    let out = text;
    for (const place of PLACES) {
      out = out.replace(place, (all, before, ...rest) => {
        const { value } = rest.at(-1);
        if (!value || isMark(value)) return all;
        this.#values.addNamed(value);
        return before + markOf(value.length);
      });
    }
    return out;
  }
  #named(x) {
    if (typeof x === 'string') return this.#text(x);
    if (Array.isArray(x)) return x.map((v) => this.#named(v));
    if (!isMap(x)) return x;
    const words = wordsOf(x);
    const isNamed = words.some((n) => KEYED.test(n));
    const isKept = words.some((n) => isStore(n) || SECRET_HEADER.test(n.replace(/^.*header[. ]/, '')));
    return mapped(x, (key, v) => {
      if (KEYED.test(key) || (isNamed && BESIDE.includes(key))) return this.#whole(v, this.#asNamed);
      if (!isKept || !STORED.includes(key)) return this.#named(v);
      // What a page only writes stands in no tape of a capture. Here it is seen, and it may stand elsewhere as well.
      return this.#whole(v, BESIDE.includes(key) ? this.#asStored : undefined);
    });
  }
  #asNamed = (value) => this.#values.addNamed(value);
  #asStored = (value) => this.#values.add(value);
  #whole(x, learn) {
    if (typeof x === 'string') {
      if (!x || isMark(x)) return x;
      learn?.(x);
      return markOf(x.length);
    }
    if (Array.isArray(x)) return x.map((v) => this.#whole(v, learn));
    if (isMap(x)) return mapped(x, (key, v) => (key === 'source' ? v : this.#whole(v, learn)));
    return typeof x === 'number' && learn === this.#asNamed ? markOf(String(x).length) : x;
  }

  #stored(x) {
    if (Array.isArray(x)) return x.map((v) => this.#stored(v));
    return isMap(x) ? mapped(x, (key, v) => (key === 'value' ? this.#whole(v) : this.#stored(v))) : x;
  }

  #known(x) {
    if (typeof x === 'string') return this.#hidden(x);
    if (typeof x === 'number') return this.#hidden(String(x)) === String(x) ? x : markOf(String(x).length);
    if (Array.isArray(x)) return this.#spelledOut(x) ? [markOf(x.length)] : x.map((v) => this.#known(v));
    if (!isMap(x)) return x;
    // The mark that says who wrote a text stays, whatever a page stored: without it a model takes the text for ours.
    const said = (key, v) => (key === 'source' && isOrigin(v) ? v : this.#known(v));
    return Object.fromEntries(
      Object.entries(x).map(([key, v]) => [OWN.has(key) ? key : this.#hidden(key), said(key, v)]),
    );
  }
  // A text given as a list of its characters, of their codes or of short pieces.
  #spelledOut(list) {
    if (list.length < 2) return false;
    const isCodes = list.length >= CODED && list.every((v) => Number.isInteger(v) && v >= 0 && v < 0x10000);
    if (!isCodes && !list.every((v) => typeof v === 'string' && v.length < PIECE)) return false;
    const text = isCodes ? list.map((v) => String.fromCharCode(v)).join('') : list.join('');
    return this.#hidden(text) !== text;
  }
}
