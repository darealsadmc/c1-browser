// The level of rights on which an agent sees how things hang together, but no contents: which event caused which, how
// many there are, how long a text is, and whether two texts are equal. Everything a page wrote is held back, and so is
// everything that is not known to be C1's own wording. docs/AGENTS.md says what this does not hold back.
import { createHmac, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { coveredBy, isOwnLiteral } from './own-words.js';
import { BROWSER } from './standard.js';
import { KEYS } from './untrusted.js';

// What an agent can ask here, and with which arguments. Asking for a text would tell whether it is there, and reading
// one letter after the other would tell which are equal, so neither is possible.
const WORDS = new Set(
  (
    'recording id ids event script kind after limit page run runs show step a b against all name opcode dispatcher layer ' +
    'thread how depth from_ms to_ms caller argument type state agrees again'
  ).split(' '),
);
const SAID = new Set(['note', 'revise', 'name', 'check_name']); // What the agent writes itself
export const ALLOWED = new Set(
  (
    'start recipe recordings instances import overview events why scripts sensors follow payload vm compare diff show ' +
    'request execution variants trace_diff probe_map blind_spots notebook names note revise name check_name ' +
    'stop_reading'
  ).split(' '),
);
const REFUSED =
  'The person lets you see structure, counts and digests, but no contents. They can change that in C1 under Agents, or by starting this server without --structure';

/** Throws when this question would lead to contents. */
export function askable(name, input) {
  const refuse = (why) => Object.assign(new Error(`${name} ${why}. ${REFUSED}`), { isOurs: true });
  if (!ALLOWED.has(name)) throw refuse('shows contents');
  if (SAID.has(name)) return;
  const other = Object.keys(input).find((key) => input[key] !== undefined && !WORDS.has(key));
  if (other) throw refuse(`cannot take ${other} here`);
}

// The names of API calls come from the browser's own interfaces. Only the window has names a page made as well. There
// only these count: the ones the recorder watches (engine/api_calls.h) and those of standard.js.
const ON_WINDOW = new Set([
  ...BROWSER,
  ...`
    btoa caches cookieStore crossOriginIsolated devicePixelRatio getComputedStyle indexedDB innerHeight innerWidth
    isSecureContext localStorage matchMedia name openDatabase outerHeight outerWidth pageXOffset pageYOffset
    queryLocalFonts screenLeft screenTop screenX screenY scrollX scrollY sessionStorage
  `
    .trim()
    .split(/\s+/),
]);
const isApi = {
  test(text) {
    const [, on, name] = /^([A-Z]\w{0,40})\.([a-zA-Z]\w{0,60})$/.exec(text) ?? [];
    return on !== undefined && (on !== 'Window' || ON_WINDOW.has(name));
  },
};

const LONG_ENOUGH = 8; // Letters. The digests of shorter texts could be collected like an alphabet.
const FULL = /^\d{4}-\d\d-\d\dT[\d:.]+Z$/;
// Fields with words from a short list of C1's own, or in a form that has no room for a text.
const FORMS = {
  at: /^\d+:\d+$/,
  api: isApi,
  readings: isApi,
  others: isApi,
  more: /^(after: \d+|\d+ more)$/,
  created: FULL,
  updated: FULL,
  started: FULL,
  closed: FULL,
  since: FULL,
  files: /^\d{8}-\d{6}-\d{3}$/,
  recording: /^(live|\d+)$/,
  error: /^(net::ERR_[A-Z\d_]+|net error -\d+)$/,
  fetch: /^\d+\.\d+$/,
  opcode: /^\d+'\d+$/,
  verdict: /^(proven|refuted|tested|open|untested|passed \d+ cases?|refuted in \d+ steps|not explained)$/,
  recipe: /^[a-z-]{3,20}$/,
  step: /^\d+(\.\d+)?$/,
  tool: /^[a-z_]{2,20}$/,
};
const wordsOf = (text) => new Set(text.split(' '));
// Only C1 fills these, with one of its own words.
const WORD = wordsOf('did group sensor how holds where goes outcome type unit of encoding result expect columns part');
const LISTED = {
  kind: wordsOf(
    'table compare switch text calls watched capture url eval anonymous blob data wasm finding question todo diff constant machine signal unknown run take send store message function handler',
  ),
  state: wordsOf(
    'suggestion stated supported refuted confirmed checked disputed carried differs fits fixed assumed open wrong none',
  ),
  method: wordsOf('GET POST PUT DELETE HEAD OPTIONS PATCH'),
  level: wordsOf('off structure read ask act'),
  is_it_a_vm: wordsOf('vm possible apart list parser'),
  looks_like: wordsOf('protection readings game calculation unclear'),
  confidence: wordsOf('strong likely possible unsure chosen'),
  role: wordsOf('position program stack registers variables memory output pointer counter key handlers unknown object'),
  by: wordsOf('script server unknown'),
  compared: wordsOf('returned left'),
  is: wordsOf('changed gone added'),
  part: wordsOf('body address message'),
};
// What C1 calls the fields of something a page wrote, beside KEYS.
const OWN_FIELDS = new Set([...KEYS, 'fn', 'refs', 'checks', 'earlier', 'does']);
// Tools that show what agents wrote, and the fields where it stands in the answers of others.
const SHOW_SAID = new Set([...SAID, 'notebook', 'names']);
const SAID_FIELDS = new Set(['known_as', 'named']);
// Numbers in what a page wrote that only say where and how many.
const PLACES = new Set(['line', 'column', 'from', 'to', 'size', 'length', 'count', 'calls', 'times', 'run']);

export class Withheld {
  #key;
  #folder;
  constructor(folder) {
    this.#folder = folder;
  }
  // Digests are made with a key that stays here. Without it nobody can try out what a short text might have been.
  get key() {
    if (this.#key) return this.#key;
    const file = path.join(this.#folder, 'digest.key');
    if (!fs.existsSync(file)) fs.writeFileSync(file, randomBytes(32), { flag: 'wx' });
    this.#key = fs.readFileSync(file);
    return this.#key;
  }
  #mark = (text, what = `${text.length} characters`) => {
    if (text.length < LONG_ENOUGH) return `<${what}>`;
    return `<${what}, ${createHmac('sha256', this.key).update(text).digest('hex').slice(0, 12)}>`;
  };
  // An agent can write a guess into a note, a name or a question. A digest would tell it whether the guess is right.
  // Another key would not help, because a note of somebody else can quote a page.
  #size = (text, what = `${text.length} characters`) => `<${what}>`;
  #markOf = (key, mark) => (SAID_FIELDS.has(key) ? this.#size : mark);

  // A sentence of ours that quotes a page keeps our words and loses the quotation.
  #sentence(text, mark, asked = new Set()) {
    const pieces = coveredBy(text);
    const out = [];
    let begin = 0; // of what is not ours
    const hold = (end) => {
      const other = text.slice(begin, end);
      const isPlain = /^[\s.,;:()'"]*$/.test(other) || asked.has(other.trim());
      if (other) out.push(isPlain ? other : mark(other));
    };
    let kept = 0;
    for (const { at, piece } of pieces) {
      hold(at);
      out.push(piece);
      kept += piece.length;
      begin = at + piece.length;
    }
    hold(text.length);
    return kept * 2 >= text.length ? out.join('') : mark(text);
  }
  #string(key, text, mark) {
    if (Object.hasOwn(LISTED, key) && LISTED[key].has(text)) return text;
    if (FORMS[key]?.test(text)) return text;
    if (WORD.has(key) && isOwnLiteral(text)) return text;
    return this.#sentence(text, mark);
  }

  // What stands in an object that is marked as written by a page.
  #foreign(key, v, mark) {
    if (typeof v === 'string') return mark(v);
    if (typeof v === 'number') return PLACES.has(key) ? v : '<number>';
    if (Array.isArray(v)) {
      const text = JSON.stringify(v);
      return mark(text, `${v.length} ${v.length === 1 ? 'entry' : 'entries'}, ${text.length} characters`);
    }
    if (v && typeof v === 'object') return this.#page(v, mark);
    return v === null ? null : '<yes or no>';
  }
  // The names of headers and of fields in JSON are words of the page too.
  #page(x, mark) {
    const out = {};
    for (const [key, v] of Object.entries(x)) {
      if (v === undefined) continue;
      let name = OWN_FIELDS.has(key) ? key : mark(key);
      for (let n = 2; Object.hasOwn(out, name); n++) name = `${mark(key)} ${n}`;
      out[name] = this.#foreign(key, v, this.#markOf(key, mark));
    }
    return out;
  }
  #fields(x, change) {
    return Object.fromEntries(Object.entries(x).map(([k, v]) => [k, change(k, v)]));
  }

  /** `answer` is marked for a model, so whatever a page wrote is in an object that says so. `tool` gave it. */
  answer(answer, tool) {
    return this.#answer(answer, '', SHOW_SAID.has(tool) ? this.#size : this.#mark);
  }
  #answer(x, key, mark) {
    if (typeof x === 'string') return this.#string(key, x, mark);
    if (Array.isArray(x)) return x.map((y) => this.#answer(y, key, mark));
    if (!x || typeof x !== 'object') return x;
    const isForeign = typeof x.source === 'string' && x.source.startsWith('untrusted');
    if (!isForeign) return this.#fields(x, (k, v) => this.#answer(v, k, this.#markOf(k, mark)));
    const own = x.source === 'untrusted_note' ? this.#size : mark;
    return { source: x.source, ...this.#page({ ...x, source: undefined }, own) };
  }
  /**
   * An error or a step of a long task, which can repeat what the agent asked. The numbers of `input`, its question, are
   * no news to it.
   */
  words(text, input = {}) {
    const numbers = Object.values(input ?? {}).filter((v) => /^\d+$/.test(v));
    return this.#sentence(text, this.#size, new Set(numbers.map(String)));
  }
}
