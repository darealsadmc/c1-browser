// The level of rights on which an agent sees how things hang together, but no contents: which event caused which, how
// many there are, how long a text is, and whether two texts are equal. Everything a page wrote is held back, and so is
// everything that is not known to be C1's own wording. docs/AGENTS.md says what this does not hold back.
import { createHmac, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { BROWSER } from './standard.js';
import { KIND, tokenize } from './tokens.js';
import { KEYS } from './untrusted.js';

// What an agent can ask here, and with which arguments. Asking for a text would tell whether it is there, and reading
// one letter after the other would tell which are equal, so neither is possible.
const WORDS = new Set(
  (
    'recording id ids event script kind after limit page run runs show step a b against all name opcode dispatcher layer ' +
    'thread how depth from_ms to_ms caller argument type state agrees'
  ).split(' '),
);
const SAID = new Set(['note', 'revise', 'name', 'check_name']); // What the agent writes itself
export const ALLOWED = new Set(
  (
    'start recipe recordings instances import overview events why scripts sensors follow payload vm compare diff show ' +
    'request execution variants trace_diff probe_map notebook names note revise name check_name'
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

// Pieces of C1's own sentences, from its source: the only free text that is passed on.
const PIECE = 5; // Letters. "Event " is one.
let phrases;
const literals = new Set(); // whole ones, also single words
function ownPhrases() {
  if (phrases) return phrases;
  phrases = new Map(); // The first letters -> pieces
  const add = (text) => {
    if (text.length < PIECE || !text.includes(' ')) return;
    const key = text.slice(0, PIECE);
    if (!phrases.has(key)) phrases.set(key, new Set());
    phrases.get(key).add(text);
  };
  const folder = import.meta.dirname;
  for (const file of fs.readdirSync(folder).filter((f) => f.endsWith('.js'))) {
    const text = fs.readFileSync(path.join(folder, file), 'utf8');
    const { size, starts, ends, kinds } = tokenize(text);
    for (let n = 0; n < size; n++) {
      if (kinds[n] !== KIND.string && kinds[n] !== KIND.template) continue;
      const quotes = kinds[n] === KIND.string ? /^['"]|['"]$/g : /^`|`$/g;
      const piece = text
        .slice(starts[n], ends[n])
        .replace(quotes, '')
        .replace(/\\(['"`\\])/g, '$1');
      if (kinds[n] === KIND.string) literals.add(piece);
      add(piece);
    }
  }
  return phrases;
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
// The pieces of `own` that cover most of a text: [{ at, piece }]. A long one at the front could tear the next apart.
function coveredBy(own, text) {
  const best = new Uint32Array(text.length + 1);
  const chosen = new Array(text.length);
  for (let at = text.length - 1; at >= 0; at--) {
    best[at] = best[at + 1];
    for (const piece of own.get(text.slice(at, at + PIECE)) ?? []) {
      if (!text.startsWith(piece, at) || piece.length + best[at + piece.length] <= best[at]) continue;
      best[at] = piece.length + best[at + piece.length];
      chosen[at] = piece;
    }
  }
  const out = [];
  for (let at = 0; at < text.length; at += chosen[at]?.length ?? 1) if (chosen[at]) out.push({ at, piece: chosen[at] });
  return out;
}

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
  error: /^net::ERR_[A-Z_]+$/,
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
    'table compare switch watched capture url eval anonymous blob data wasm finding question todo diff constant machine signal unknown run take send store message function handler',
  ),
  state: wordsOf('suggestion stated supported refuted confirmed checked disputed'),
  method: wordsOf('GET POST PUT DELETE HEAD OPTIONS PATCH'),
  level: wordsOf('off structure read ask act'),
  is_it_a_vm: wordsOf('vm possible list parser'),
  looks_like: wordsOf('protection readings game calculation unclear'),
  confidence: wordsOf('strong likely possible unsure chosen'),
  role: wordsOf('position program stack registers variables memory output pointer counter key handlers unknown object'),
  by: wordsOf('script server unknown'),
  is: wordsOf('changed gone added'),
  part: wordsOf('body address message'),
};
// What C1 calls the fields of something a page wrote, beside KEYS.
const OWN_FIELDS = new Set([...KEYS, 'fn', 'refs', 'checks', 'earlier', 'does']);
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
  #mark(text, what = `${text.length} characters`) {
    if (text.length < LONG_ENOUGH) return `<${what}>`;
    return `<${what}, ${createHmac('sha256', this.key).update(text).digest('hex').slice(0, 12)}>`;
  }

  // A sentence of ours that quotes a page keeps our words and loses the quotation.
  #sentence(text, asked = new Set()) {
    const pieces = coveredBy(ownPhrases(), text);
    const out = [];
    let begin = 0; // of what is not ours
    const hold = (end) => {
      const other = text.slice(begin, end);
      const isPlain = /^[\s.,;:()'"]*$/.test(other) || asked.has(other.trim());
      if (other) out.push(isPlain ? other : this.#mark(other));
    };
    let kept = 0;
    for (const { at, piece } of pieces) {
      hold(at);
      out.push(piece);
      kept += piece.length;
      begin = at + piece.length;
    }
    hold(text.length);
    return kept * 2 >= text.length ? out.join('') : this.#mark(text);
  }
  #string(key, text) {
    if (Object.hasOwn(LISTED, key) && LISTED[key].has(text)) return text;
    if (FORMS[key]?.test(text)) return text;
    if (WORD.has(key) && ownPhrases() && literals.has(text)) return text;
    return this.#sentence(text);
  }

  // What stands in an object that is marked as written by a page.
  #foreign(key, v) {
    if (typeof v === 'string') return this.#mark(v);
    if (typeof v === 'number') return PLACES.has(key) ? v : '<number>';
    if (Array.isArray(v)) {
      const text = JSON.stringify(v);
      return this.#mark(text, `${v.length} ${v.length === 1 ? 'entry' : 'entries'}, ${text.length} characters`);
    }
    if (v && typeof v === 'object') return this.#page(v);
    return v === null ? null : '<yes or no>';
  }
  // The names of headers and of fields in JSON are words of the page too.
  #page(x) {
    const out = {};
    for (const [key, v] of Object.entries(x)) {
      if (v === undefined) continue;
      let name = OWN_FIELDS.has(key) ? key : this.#mark(key);
      for (let n = 2; Object.hasOwn(out, name); n++) name = `${this.#mark(key)} ${n}`;
      out[name] = this.#foreign(key, v);
    }
    return out;
  }
  #fields(x, change) {
    return Object.fromEntries(Object.entries(x).map(([k, v]) => [k, change(k, v)]));
  }

  /** `answer` is marked for a model, so whatever a page wrote is in an object that says so. */
  answer(x, key = '') {
    if (typeof x === 'string') return this.#string(key, x);
    if (Array.isArray(x)) return x.map((y) => this.answer(y, key));
    if (!x || typeof x !== 'object') return x;
    const isForeign = typeof x.source === 'string' && x.source.startsWith('untrusted');
    if (!isForeign) return this.#fields(x, (k, v) => this.answer(v, k));
    return { source: x.source, ...this.#page({ ...x, source: undefined }) };
  }
  /** An error or a step of a long task. The numbers of `input`, what the agent asked, are no news to it. */
  words(text, input = {}) {
    const numbers = Object.values(input ?? {}).filter((v) => /^\d+$/.test(v));
    return this.#sentence(text, new Set(numbers.map(String)));
  }
}
