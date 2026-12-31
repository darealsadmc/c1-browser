// Whole texts for those that a trace holds only the beginning of. V8's steps have the first 1,024 characters of a text
// and its real length (engine/v8/steps.cc), but a text that is written in the script is in the constants of its
// function or in the source. One is only taken if no other has the same beginning and length.

const LONG = 1024;
const SHORT = { n: '\n', r: '\r', t: '\t', b: '\b', v: '\v', f: '\f' };
const ESCAPE = /\\(?:x([\da-f]{2})|u([\da-f]{4})|u\{([\da-f]+)\}|([0-3]?[0-7]{1,2})|\r\n|([^]))/gi;
// The text that a literal stands for.
const cooked = (raw) =>
  raw.replace(ESCAPE, (_, x, u, point, octal, c) => {
    if (x || u || point) return String.fromCodePoint(parseInt(x ?? u ?? point, 16));
    if (octal) return String.fromCharCode(parseInt(octal, 8));
    return SHORT[c] ?? (c === undefined || /[\n\r\u2028\u2029]/.test(c) ? '' : c);
  });

// Whatever is long and stands between two quotes. It can be code between two texts as well, which does no harm: only
// what begins as the trace says and is as long is taken. Parsing all scripts of a large page would take many seconds.
function* longLiterals(source) {
  for (const quote of ['"', "'", '`']) {
    const isTemplate = quote === '`';
    const ends = isTemplate ? /\\[^]|`|\$\{/g : new RegExp(`\\\\[^]|${quote}`, 'g');
    let from = 0;
    for (const { 0: end, index } of source.matchAll(ends)) {
      if (end[0] === '\\') continue;
      if (index - from > LONG) {
        const raw = source.slice(from, index);
        if (isTemplate) yield cooked(raw.replace(/\r\n?/g, '\n'));
        else if (!/(?<!\\\r?)[\n\r]/.test(raw)) yield cooked(raw);
      }
      from = end === '${' ? source.indexOf('}', index) + 1 || source.length : index + 1;
    }
  }
}

const known = new WeakMap(); // Records -> their texts, since each recording is read several times
export const bothLongTexts = (records) => LongTexts.both(records);
export function longTexts(records) {
  if (!known.has(records)) known.set(records, new LongTexts(records));
  return known.get(records);
}

class LongTexts {
  /** The long constants of a recording, and what else its source may have: for a reader that is no JavaScript. */
  static both(records) {
    const all = new LongTexts(records);
    const constants = [...all.#constants().values()].flatMap((same) => [...same]);
    all.#addSource();
    const known = new Set(constants);
    const inSource = [...all.#byLength.values()].flatMap((same) => [...same]).filter((text) => !known.has(text));
    return { constants, inSource };
  }
  #records;
  #byLength = null;
  #fromSource = false;
  #refuted = new Set();
  constructor(records) {
    this.#records = records;
  }
  get refuted() {
    return this.#refuted;
  }
  // A text of the script that was not the one that the program read after all.
  refute(text) {
    this.#byLength?.get(text.length)?.delete(text);
    this.#refuted.add(text);
  }
  // The text that begins like this and is this long, or null.
  whole(beginning, length) {
    this.#byLength ??= this.#constants();
    const found = this.#find(beginning, length);
    if (found !== undefined || this.#fromSource) return found ?? null;
    // Texts inside of literals such as { code: "..." } are in the source only.
    this.#addSource();
    return this.#find(beginning, length) ?? null;
  }
  #addSource() {
    this.#fromSource = true;
    for (const { kind, fields } of this.#records) {
      if (kind !== 'ScriptCompiled' || !(fields.source?.length > LONG) || typeof fields.source !== 'string') continue;
      for (const text of longLiterals(fields.source)) this.#add(text);
    }
  }
  // undefined if there is none, null if there are several.
  #find(beginning, length) {
    const all = [...(this.#byLength.get(length) ?? [])].filter((text) => text.startsWith(beginning));
    return all.length > 1 ? null : all[0];
  }
  #add(text) {
    if (typeof text !== 'string' || text.length <= LONG || this.#refuted.has(text)) return;
    if (!this.#byLength.has(text.length)) this.#byLength.set(text.length, new Set());
    this.#byLength.get(text.length).add(text);
  }
  #constants() {
    this.#byLength = new Map();
    for (const { kind, fields } of this.#records) {
      if (kind !== 'FunctionCode' || fields.value.length <= LONG) continue;
      JSON.parse(fields.value).constants.forEach((c) => this.#add(c));
    }
    return this.#byLength;
  }
}
