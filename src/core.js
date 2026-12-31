// What is asked of core/, the part of the analysis that is written in Rust, and what it says. It runs as a program of
// its own, `c1-core`, and nothing in here is analysis: records go in as numbers, and answers come out as the objects
// that the JavaScript beside it gives. Where no such program can run, as on the C1 page, that JavaScript is the answer.
import { giveNames } from './by-name.js';
import { OUTPUTS, ruleOf } from './bytecodes.js';
import { keyOf } from './decoders.js';
import { roomFor } from './limit.js';
import { Inner, literalContents } from './literal-contents.js';
import { bothLongTexts, longTexts } from './long-texts.js';
import { neverRan } from './other-ways.js';
import { Buffer, native } from './platform.js';
import { codesOf, givePage, Ref, stepsOf } from './shadow.js';
import { STANDARD } from './standard.js';

const MAGIC = 0x32573143;
const RULES = [undefined, 'made', 'outside', 'nothing'];
const SPECIAL = ['<this>', '<context>', '<closure>'];
const LARGE = 2 ** 32;

export class Writer {
  #parts = [];
  number(...all) {
    const bytes = Buffer.alloc(all.length * 4);
    all.forEach((n, at) => bytes.writeUInt32LE(n >>> 0, at * 4));
    this.#parts.push(bytes);
  }
  long(n) {
    this.number(n % LARGE, Math.floor(n / LARGE));
  }
  texts(all) {
    this.number(all.length);
    for (const v of all) this.text(v);
  }
  text(v) {
    this.number(v.length);
    this.#parts.push(Buffer.from(v, 'utf16le'));
  }
  bytes(bytes) {
    this.number(bytes.length);
    this.#parts.push(bytes);
  }
  constant(v) {
    const kind = typeof v === 'number' ? 4 : typeof v === 'string' ? 5 : [undefined, null, false, true].indexOf(v);
    this.#parts.push(Buffer.of(kind < 0 ? 6 : kind));
    if (kind === 5) this.text(v);
    if (kind !== 4) return;
    const bytes = Buffer.alloc(8);
    bytes.writeDoubleLE(v);
    this.#parts.push(bytes);
  }
  all() {
    return Buffer.concat(this.#parts);
  }
}
function operandOf(operand) {
  if (typeof operand === 'number') return [operand > 0x7fffffff ? 1 : 0, operand];
  if (SPECIAL.includes(operand)) return [2, SPECIAL.indexOf(operand)];
  const [, kind, n] = /^([ra])(\d+)$/.exec(operand);
  return [kind === 'r' ? 3 : 4, Number(n)];
}
function writeInner(to, entries, isList) {
  to.number(isList ? 1 : 0, entries.length);
  for (const [key, v, after] of entries) {
    to.constant(key);
    to.number(v instanceof Inner ? 1 : 0);
    if (v instanceof Inner) writeInner(to, v.entries, v.isList);
    else to.constant(v);
    to.number(after === undefined ? 0 : 1);
    if (after !== undefined) to.constant(after);
  }
}
/** The bytecodes of a recording as `read` in core/src/walk/code.rs takes them. */
export function writeCode(to, records, codes = [...codesOf(records).values()]) {
  const names = [...new Set(codes.flatMap(({ at }) => [...at.values()].map((i) => i.name)))];
  const numberOf = new Map(names.map((name, n) => [name, n]));
  to.number(MAGIC, names.length);
  for (const name of names) {
    const { at = 0, count = 0, countAt = 0 } = OUTPUTS[name] ?? {};
    to.text(name);
    to.number(RULES.indexOf(ruleOf(name)), OUTPUTS[name] ? 1 : 0, at, count, countAt);
  }
  const scripts = records.filter((r) => r.kind === 'ScriptCompiled' && typeof r.fields.source === 'string');
  to.number(codes.length);
  for (const code of codes) {
    const all = [...code.at.values()];
    to.number(code.number, code.script ?? 0, code.start, code.end, all.at(-1)?.next ?? 0, all.length);
    for (const { offset, next, name, operands } of all) {
      to.number(offset, next, numberOf.get(name), code.heads.has(offset) ? 1 : 0, operands.length);
      to.number(...operands.flatMap(operandOf));
    }
    to.number(code.constants.length);
    code.constants.forEach((v) => to.constant(v));
    const source = scripts.find(({ fields: f }) => f.script === undefined || f.script === code.script)?.fields.source;
    const literals = source ? literalContents(code, source.slice(code.start, code.end)) : new Map();
    to.number(literals.size);
    for (const [offset, sizes] of literals) {
      to.number(offset, sizes.size);
      for (const [size, { text, own }] of sizes) {
        to.number(size, text === null ? 0 : 1);
        if (text !== null) writeInner(to, own, true);
      }
    }
  }
}
/** Texts that a trace may hold only the beginning of. */
export function writeLongTexts(to, records) {
  const { constants, inSource } = bothLongTexts(records);
  to.texts(constants);
  to.texts(inSource);
}

// ---- What it says
class Reader {
  #bytes;
  #view;
  #at = 0;
  #texts;
  constructor(bytes) {
    this.#bytes = bytes;
    this.#view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
    this.#texts = this.many(() => {
      const length = this.number();
      this.#at += length * 2;
      return this.#bytes.toString('utf16le', this.#at - length * 2, this.#at);
    });
  }
  number() {
    return this.#view.getUint32((this.#at += 4) - 4, true);
  }
  long() {
    return this.number() + this.number() * LARGE;
  }
  text() {
    return this.#texts[this.number()];
  }
  value() {
    const kind = this.number();
    if (kind === 4) return this.#view.getFloat64((this.#at += 8) - 8, true);
    return kind === 5 ? this.text() : [undefined, null, false, true][kind];
  }
  many(read) {
    return Array.from({ length: this.number() }, () => read());
  }
}

const VERSION = 1; // Of question and answer. core/src/walk/search.rs has the same, or it says so and gives no answer
const WHOLE = 2 ** 53; // More steps than any trace has
const MEGABYTE = 1 << 20;
const asked = new WeakMap(); // Records -> who searched them, and why it was not the core
/** Who looked for the functions that decode texts: `Rust`, or `JavaScript` and why the core gave no answer. */
export const searchedBy = (records) => asked.get(records);
/** What decodersOf() of src/decoders.js gives, or null if the core did not say it. */
export function decodersFrom(records, most = Infinity) {
  const byNumber = codesOf(records);
  const codes = [...byNumber.values()];
  const to = new Writer();
  to.number(VERSION);
  writeCode(to, records, codes);
  writeLongTexts(to, records);
  to.texts([...STANDARD]);
  const { fields, globals, within } = neverRan(records, byNumber);
  to.texts([...fields]);
  to.texts([...globals]);
  to.number(within.size, ...within);
  const places = new Map(codes.map((code, n) => [`${code.script}:${code.start}`, n]));
  const inner = codes.flatMap(({ script, constants }, n) =>
    constants.flatMap((c, k) => {
      const made = places.get(`${script}:${c?.function}`);
      return made === undefined ? [] : [[n, k, made]];
    }),
  );
  to.number(inner.length);
  for (const one of inner) to.number(...one);
  to.bytes(stepsOf(records));
  to.long(Math.min(most, WHOLE));
  to.long(roomFor() * MEGABYTE);
  const { answer, why } = native('decoders', to.all());
  asked.set(records, why ? `JavaScript, because ${why}` : 'Rust');
  return answer ? readDecoders(new Reader(answer), records, byNumber, most) : null;
}
function readDecoders(from, records, codes, most) {
  const code = () => codes.get(from.number());
  const [isWhole, rest, steps] = [from.number() === 1, from.long(), from.long()];
  const left = most === Infinity ? Infinity : rest;
  const numbers = new Set(from.many(() => from.number()));
  const tables = from.many(() => {
    const { name, script, start, end } = code();
    const isBusy = from.number() === 1;
    const texts = from.many(() => ({ given: from.many(() => from.value()), text: from.text() }));
    return { name, script, start, end, texts, earlier: from.many(() => from.many(code)), isBusy };
  });
  const calls = from.many(() => {
    const [at, to, count] = [from.long(), from.long(), from.long()];
    const [gone, isGhost] = [from.number(), from.number() === 1];
    const gives = from.number() ? { list: new Ref(from.number(), 'Array', '') } : { text: from.text() };
    return [at, { from: at, to, gone, isGhost, steps: count, ...gives }];
  });
  const definitions = from.many(() => from.long());
  const lists = new Set(from.many(() => from.number()));
  const answers = new Map(from.many(() => [`${from.number()} ${from.text()}`, from.number() === 1]));
  const own = {
    places: new Set(from.many(() => from.text())),
    objects: new Map(from.many(() => [from.number(), from.long()])),
  };
  readForTheNext(from, records);
  return {
    steps,
    numbers,
    tables: tablesIn(tables),
    calls: new Map(calls),
    definitions,
    lists,
    answers,
    own,
    isWhole,
    left,
  };
}
const tablesIn = (all) =>
  new Map(
    all.map((t) => [
      `${t.script}:${t.start}`,
      { ...t, texts: new Map(t.texts.map(({ given, text }) => [keyOf(given), text])) },
    ]),
  );
// What one walk finds out for the next one through the same trace.
function readForTheNext(from, records) {
  const page = from.number() ? new Ref(from.number(), from.text(), from.text()) : null;
  givePage(records, page, new Set(from.many(() => from.text())));
  for (const text of from.many(() => from.text())) longTexts(records).refute(text);
  const context = () => {
    const [kind, n] = [from.number(), from.number()];
    return [n, 'eval', `before${n}`][kind];
  };
  const places = from.many(() => {
    const [position, where, isNumber, slot] = [from.long(), context(), from.number(), from.text()];
    return [position, { context: where, slot: isNumber ? Number(slot) : slot }];
  });
  giveNames(records, new Map(places), new Set(from.many(() => from.text())));
}
