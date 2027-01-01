// What is asked of core/, the part of the analysis that is written in Rust, and what it says. src/in-core.js runs it.
// Nothing in here is analysis: records go in as numbers, and answers come out as the objects that the JavaScript beside
// it gives. Where the core gives none, that JavaScript does.
import { giveNames, namesOf } from './by-name.js';
import { OUTPUTS, ruleOf } from './bytecodes.js';
import { keyOf } from './decoders.js';
import { askCore } from './in-core.js';
import { REST, TooMuch } from './limit.js';
import { Inner, literalContents } from './literal-contents.js';
import { bothLongTexts, longTexts } from './long-texts.js';
import { MadeFunctions } from './made-functions.js';
import { neverRan } from './other-ways.js';
import { codesOf, givePage, OTHER, pageOf, Ref, stepsOf } from './shadow.js';
import { STANDARD } from './standard.js';

const MAGIC = 0x34573143;
const RULES = [undefined, 'made', 'outside', 'nothing'];
const SPECIAL = ['<this>', '<context>', '<closure>'];
const LARGE = 2 ** 32;

export class Writer {
  #bytes = new Uint8Array(1 << 16);
  #view = new DataView(this.#bytes.buffer);
  #at = 0;
  // Where the next so many bytes go. It can give this another buffer, so it is asked first.
  #next(size) {
    const at = this.#at;
    this.#at += size;
    if (this.#at > this.#bytes.length) {
      const more = new Uint8Array(Math.max(this.#bytes.length * 2, this.#at));
      more.set(this.#bytes);
      [this.#bytes, this.#view] = [more, new DataView(more.buffer)];
    }
    return at;
  }
  number(...all) {
    let at = this.#next(all.length * 4) - 4;
    for (const n of all) this.#view.setUint32((at += 4), n, true);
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
    const at = this.#next(v.length * 2);
    for (let n = 0; n < v.length; n++) this.#view.setUint16(at + n * 2, v.charCodeAt(n), true);
  }
  bytes(bytes) {
    this.number(bytes.length);
    const at = this.#next(bytes.length);
    this.#bytes.set(bytes, at);
  }
  // Whether it is below 0, and its pieces of 32 bits, the lowest first
  bigInt(v) {
    const pieces = [];
    for (let left = v < 0n ? -v : v; left; left >>= 32n) pieces.push(Number(left & 0xffffffffn));
    this.number(v < 0n ? 1 : 0, pieces.length, ...pieces);
  }
  constant(v) {
    const kinds = { number: 4, string: 5, bigint: 7 };
    const kind = kinds[typeof v] ?? [undefined, null, false, true].indexOf(v);
    const at = this.#next(kind === 4 ? 9 : 1);
    this.#view.setUint8(at, kind < 0 ? 6 : kind);
    if (kind === 5) this.text(v);
    if (kind === 7) this.bigInt(v);
    if (kind === 4) this.#view.setFloat64(at + 1, v, true);
  }
  all() {
    return this.#bytes.subarray(0, this.#at);
  }
}
export function operandOf(operand) {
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
// Which constants stand for a function, and where that begins, and which are a BigInt
function writeNoValues(to, constants) {
  const inner = constants.flatMap((v, n) => (v?.function === undefined ? [] : [[n, v.function]]));
  to.number(inner.length, ...inner.flat());
  const large = [...constants.entries()].filter(([, v]) => typeof v === 'bigint');
  to.number(large.length);
  for (const [n, v] of large) {
    to.number(n);
    to.text(String(v));
  }
}
/**
 * The bytecodes of a recording as `read` in core/src/walk/code.rs takes them. `isBare`: without what literals hold, for
 * whoever reads that in the text of the scripts.
 */
export function writeCode(to, records, codes = [...codesOf(records).values()], isBare = false) {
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
    to.number(code.number, code.script ?? 0, code.start, code.end, code.params ?? 0, all.at(-1)?.next ?? 0, all.length);
    for (const { offset, next, name, operands } of all) {
      to.number(offset, next, numberOf.get(name), code.heads.has(offset) ? 1 : 0, operands.length);
      to.number(...operands.flatMap(operandOf));
    }
    to.number(code.constants.length);
    code.constants.forEach((v) => to.constant(v));
    writeNoValues(to, code.constants);
    if (isBare) {
      to.number(0);
      continue;
    }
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
function placeOf(to, cell) {
  const at = cell.search(/[. ]/);
  to.text(cell.slice(0, at));
  to.text(cell.slice(at + 1));
}
/** What a search for decoders found, for a walk behind it. */
export function writeSettings(to, { calls = [], definitions = [], lists = [], answers = [], own } = {}) {
  const all = [...calls];
  to.number(all.length);
  for (const [from, { to: end, gone, isGhost, steps, list, text }] of all) {
    to.long(from);
    to.long(end);
    to.number(gone, isGhost ? 1 : 0, steps, list ? 1 : 0);
    if (list) to.number(list.id);
    else to.text(text);
  }
  to.number(definitions.length);
  definitions.forEach((at) => to.long(at));
  const ids = [...lists];
  to.number(ids.length, ...ids);
  const said = [...answers];
  to.number(said.length);
  for (const [place, answer] of said) {
    placeOf(to, place);
    to.number(answer ? 1 : 0);
  }
  to.number(own ? 1 : 0);
  if (!own) return;
  to.number(own.places.size);
  for (const place of own.places) placeOf(to, place);
  const objects = [...own.objects];
  to.number(objects.length);
  for (const [id, step] of objects) {
    to.number(id);
    to.long(step);
  }
}
// What each question begins with: the bytecodes, and what earlier walks through the same trace found.
function questionOf(records, codes) {
  const to = new Writer();
  to.number(VERSION);
  writeCode(to, records, codes);
  writeLongTexts(to, records);
  const { page, names } = pageOf(records);
  to.number(page ? 1 : 0);
  if (page) {
    to.number(page.id);
    to.text(page.what);
    to.text(page.about);
  }
  to.texts([...names]);
  to.texts([...longTexts(records).refuted]);
  const known = namesOf(records);
  to.number(known.places.size);
  for (const [position, { context, slot }] of known.places) {
    to.long(position);
    if (typeof context === 'number') to.number(0, context);
    else to.number(...(context === 'eval' ? [1, 0] : [2, Number(context.slice(BEFORE.length))]));
    to.text(String(slot));
  }
  to.texts([...known.names]);
  return to;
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
      return this.#bytes.subarray(this.#at - length * 2, this.#at).toString('utf16le');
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
  /** A text, or null for none */
  name() {
    const [isThere, text] = [this.number() === 1, this.text()];
    return isThere ? text : null;
  }
  real() {
    return this.#view.getFloat64((this.#at += 8) - 8, true);
  }
  // OTHER for an object, and for what the trace does not hold. A text that it cut is a Ref, as src/shadow.js has it.
  value() {
    const kind = this.number();
    if (kind === 4) return this.real();
    if (kind === 5) return this.text();
    if (kind === 6) return OTHER;
    if (kind === 7) return BigInt(this.text());
    if (kind !== 8) return [undefined, null, false, true][kind];
    const [id, length] = [this.long(), this.long()];
    return Object.assign(new Ref(id, 'text', this.text()), { length });
  }
  many(read) {
    return Array.from({ length: this.number() }, () => read());
  }
}

const BEFORE = 'before'; // As src/by-name.js calls a variable that nobody was seen writing
const VERSION = 7; // Of question and answer. core/src/walk/search.rs has the same, or it says so and gives no answer
const LOOKS = ['dispatcher, first look, in Rust', 'dispatcher, second look, in Rust'];
const WHOLE = 2 ** 53; // More steps than any trace has
const NOTHING_BEFORE = 7; // What other questions say of earlier walks: see questionOf()
const asked = new WeakMap(); // Records -> { decoders, dispatcher }: who looked for them, and why it was not the core
function ask(records, verb, to, stages, host) {
  const { answer, why, ended } = askCore(verb, to.all(), stepsOf(records), stages, host);
  if (!asked.has(records)) asked.set(records, {});
  asked.get(records)[verb] = why && !ended ? `JavaScript, because ${why}` : 'Rust';
  return { from: answer && new Reader(answer), ended };
}
/** Who looked for the functions that decode texts: `Rust`, or `JavaScript` and why the core gave no answer. */
export const searchedBy = (records) => asked.get(records)?.decoders;
/** The same for the place that picks the code of the next instruction. */
export const pickerFoundBy = (records) => asked.get(records)?.dispatcher;
/** What decodersOf() of src/decoders.js gives, or null if the core did not say it. */
export function decodersFrom(records, most = Infinity) {
  const byNumber = codesOf(records);
  const codes = [...byNumber.values()];
  const to = questionOf(records, codes);
  writeStandard(to, records, byNumber);
  to.long(stepsOf(records).length);
  to.long(Math.min(most, WHOLE));
  const { from, ended } = ask(records, 'decoders', to, ['functions that decode texts, in Rust']);
  if (ended) throw new TooMuch(ended);
  return from ? readDecoders(from, records, byNumber, most) : null;
}
// The names that every page has, and what the script holds that never ran.
function writeStandard(to, records, byNumber) {
  const codes = [...byNumber.values()];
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
/**
 * What findDispatch() of src/lift.js gives, as { dispatch, unwatched }, or null if the core did not say it. `ended`:
 * words for why it did not look through all of the trace, and `until`: the last step that it saw then. `decoders`: what
 * decodersOf() gives for the same steps.
 */
export function dispatchFrom(records, decoders, how) {
  const byNumber = codesOf(records);
  const { from, ended } = ask(records, 'dispatcher', searchOf(records, byNumber, decoders, how), LOOKS);
  return from ? { ...readDispatch(from, records, byNumber), ended } : null;
}
function searchOf(records, byNumber, decoders, { which = 1, fetch, most = Infinity }) {
  const to = questionOf(records, [...byNumber.values()]);
  writeSettings(to, decoders);
  to.long(stepsOf(records).length);
  to.number(which, decoders.numbers.size || decoders.lists.size ? 1 : 0);
  to.long(Math.min(most, decoders.isWhole ? WHOLE : decoders.left, WHOLE));
  to.long(Math.min(most, WHOLE));
  to.number(fetch ? 1 : 0);
  if (fetch) to.number(fetch.start, fetch.offset);
  return to;
}
/** What the texts of the functions say, which core/src/walk/made_functions.rs has no parser for */
export function writeMade(to, records) {
  const codes = records.length ? codesOf(records) : new Map();
  const functions = new MadeFunctions(records);
  functions.watch(codes);
  to.number(codes.size);
  for (const code of codes.values()) {
    const known = functions.read(code);
    const all = [functions.isClosed(code), known, known?.isAtOnce, known?.isWhole];
    to.number(all.reduce((sum, is, n) => sum + (is ? 2 ** n : 0), 0));
    if (!known) continue;
    to.number(known.takes.length);
    for (const { level, slot, isWritten, isFixed, name } of known.takes) {
      to.number(level, slot, (isWritten ? 1 : 0) + (isFixed ? 2 : 0));
      to.text(name);
    }
    to.text(known.text);
  }
}
/** The question for a whole lift, `lifted` in core/src/walk/search.rs. `formulas`: how many instructions get some. */
export function liftQuestion(records, decoders, { formulas = Infinity, ...how } = {}) {
  const byNumber = codesOf(records);
  const to = searchOf(records, byNumber, decoders, how);
  writeStandard(to, records, byNumber);
  to.long(Math.min(formulas, WHOLE));
  writeScopes(to, records);
  writeMade(to, records);
  return to.all();
}
// What the script calls its variables, by the number of their scope
function writeScopes(to, records) {
  const scopes = records.filter(({ kind }) => kind === 'ContextNames');
  to.number(scopes.length);
  for (const { fields } of scopes) {
    const names = JSON.parse(fields.value);
    to.number(fields.object, names.length);
    for (const one of names.flat()) to.text(`${one}`);
  }
}
/**
 * The question for everything at once, `Whole` in core/src/walk/whole.rs: the bytecodes and the texts of the scripts.
 * Nothing in it is worked out here but the functions that handlers make.
 */
export function wholeQuestion(records, { formulas = Infinity, fetch, most = Infinity } = {}) {
  const to = new Writer();
  to.number(VERSION);
  writeCode(to, records, [...codesOf(records).values()], true);
  to.number(...Array.from({ length: NOTHING_BEFORE }, () => 0));
  to.long(stepsOf(records).length);
  to.long(Math.min(most, WHOLE));
  to.number(fetch ? 1 : 0);
  if (fetch) to.number(fetch.start, fetch.offset);
  to.long(Math.min(formulas, WHOLE));
  to.texts([...STANDARD]);
  writeScopes(to, records);
  const scripts = records.filter((r) => r.kind === 'ScriptCompiled' && typeof r.fields.source === 'string');
  to.number(scripts.length);
  for (const { fields } of scripts) {
    to.number(...(fields.script === undefined ? [0] : [1, fields.script]));
    to.text(fields.source);
  }
  writeMade(to, records);
  return to.all();
}
function readDispatch(from, records, codes) {
  let dispatch = null;
  if (from.number()) {
    const [plain, isKept] = [from.number() === 1, from.number() === 1];
    const ids = () => new Set(from.many(() => from.number()));
    const more = { isKept, ...(from.number() && { memories: { lists: ids(), notes: ids() } }) };
    const chosen = readPlace(from, codes, more);
    dispatch = { ...chosen, plain, others: from.many(() => readPlace(from, codes, more)) };
  }
  const [isStopped, step] = [from.number() === 1, from.long()];
  const unwatched = new Map(from.many(() => [from.text(), from.long()]));
  readForTheNext(from, records);
  return { dispatch, unwatched, until: isStopped ? step : Infinity };
}
/**
 * What follow() of src/taint.js gives for these records of one thread, or null if the core did not say it.
 *
 * `asks({ to, text, isBytes, isConstant })` is asked about each text that is handed out, and gives its fields as
 * deepFields() of src/deep-fields.js does if somebody wants to know about it. Then its pieces get `steps`, and it is in
 * `found`, also when it is a constant, with `origins`, one for each field:
 *   { ...field, sources, put, reads }
 *   sources  reading -> how it went in, where the text around the field is known
 *   put      the function that put it there: { script, start, end, name, callers, writes }, the one that called it
 *            first. `writes`: that was a field of an object
 *   reads    the calls that gave its readings: [{ name, v, by }], or null when there are too many. `v` is OTHER of
 *            src/shadow.js for an object, and for what the trace does not hold
 *
 * `vm`: { strangers, runs } of a lift. Then what the VM made is the only source, `the VM`, and those that it handed out
 * itself are `inVm`. `refused`: searches with a pattern that nobody could read.
 */
export function followFrom(records, { most = 0, asks, vm } = {}) {
  const codes = codesOf(records);
  const to = questionOf(records, [...codes.values()]);
  to.number(most, asks ? 1 : 0, vm ? 1 : 0);
  if (vm) {
    to.number(vm.strangers.size);
    for (const position of vm.strangers) to.long(position);
    to.number(vm.runs.length);
    for (const { frame, from } of vm.runs) {
      to.long(frame);
      to.long(from);
    }
  }
  to.long(stepsOf(records).length);
  const known = new Map(); // Text -> its fields
  const fieldsOf = (handed) => {
    const fields = asks(handed);
    if (fields) known.set(handed.text, fields);
    return fields;
  };
  const { from, ended } = ask(records, 'follow', to, ['following values, in Rust'], { asks: asks && fieldsOf });
  if (!from) return null;
  return { ...readFollowed(from, records, codes, known), ...(ended && { ended: `${ended}. ${REST}` }) };
}
const BEHIND = 'the calculations behind what was sent';
// What core/src/taint/slice.rs says while it makes a list of calculations, in the order of `Say` there. `again` does
// them: `Again` of src/source-slice.js. Each gives the number that the core waits for.
const SAID = [
  (from, again) => again.begins(),
  (from, again) => again.chooses(from.many(() => ({ to: from.text() }))),
  (from, again) => again.line(readCall(from, again), from.value(), from.real(), from.real()),
  (from, again) => again.written(from.number(), new Set(from.many(() => String(from.value())))),
  (from, again) => {
    const [name, v, sources] = [from.name(), from.value(), from.many(() => from.text())];
    return again.input(name, v, { from: sources, time: from.real() }, from.number() === 1);
  },
  (from, again) => {
    if (from.number()) return again.object(readCall(from, again), from.number(), from.real());
    const first = from.many(() => [from.value(), from.value()]);
    const isList = from.number() === 1;
    const [kind, size, object] = [from.name(), from.number(), from.number()];
    return again.list({ first, isList, kind, size, object }, from.number(), from.real());
  },
  (from, again) => again.changes(readCall(from, again), from.value(), from.real()),
  (from, again) => again.stores(readArgs(from, again), from.real()),
  (from, again) => {
    const line = readCall(from, again);
    const [op, end] = [from.text(), from.real()];
    const [last, before, isLength] = [from.number() === 1, from.number() === 1, from.number() === 1];
    return again.ends(line, { op, end, last, before }, isLength, from.value());
  },
  (from, again) => again.shows(from.number()),
];
const readArgs = (from, again) =>
  from.many(() => (from.number() ? { s: again.made(from.number()) } : { c: from.value() }));
function readCall(from, again) {
  const [op, name] = [from.text(), from.name()];
  const isSpread = from.number() === 1;
  return { op, args: readArgs(from, again), ...(name && { name }), ...(isSpread && { isSpread }) };
}
/**
 * The calculations behind what the script of these records of one thread handed out, as sliceOf() gives them in
 * src/source-slice.js, or null if none of it is what `is(text)` accepts. Undefined: the core did not say it. `again`
 * does each calculation, and keeps the lists of them.
 */
export function sliceFrom(records, is, again) {
  const codes = codesOf(records);
  const to = questionOf(records, [...codes.values()]);
  to.long(stepsOf(records).length);
  const host = { asks: ({ text }) => is(text) && [], does: (bytes) => heard(new Reader(bytes), again) };
  const stages = ['following values, in Rust', { behind: BEHIND }];
  const { from, ended } = ask(records, 'slice', to, stages, host);
  if (!from) return undefined;
  const kind = from.number();
  if (kind === TOO_LONG) throw new Error('More than 200000 calculations made this');
  const slice = kind ? readSlice(from, codes, again) : null;
  readForTheNext(from, records);
  return slice && { ...slice, ended: ended && `${ended}. ${REST}` };
}
const TOO_LONG = 2;
const heard = (from, again) => SAID[from.number()](from, again);
function readSlice(from, codes, again) {
  const [odd, steps] = [from.long(), from.long()];
  const { lines, inputs, bytes } = again.goesTo(from.number());
  const [result] = readArgs(from, again);
  const isText = from.number() === 1;
  const to = from.text();
  const pieces = isText
    ? from.many(() => {
        const piece = { text: from.text(), from: from.number() };
        from.number(); // No steps were asked for
        return piece;
      })
    : undefined;
  const decisions = from.many(() => {
    const { number, script, start, name } = codes.get(from.number());
    const place = `${number}:${from.number()}`;
    return { place, script, start, name, answer: from.number() === 1, time: from.real(), made_of: from.number() };
  });
  const limits = from.many(() => {
    const [op, line] = [from.text(), again.made(from.number())];
    const all = from.many(() => {
      const ask = { time: from.real(), count: from.real(), answer: from.number() === 1 };
      return { ...ask, decision: decisions[from.number()] };
    });
    return { op, all, line };
  });
  const own = from.number();
  const sets = from.many(() => new Map(from.many(() => [from.text(), HOW[from.number()]])));
  for (const piece of pieces ?? []) piece.from = sets[piece.from];
  for (const one of decisions) one.made_of = [...sets[one.made_of].keys()];
  const text = pieces?.map((p) => p.text).join('');
  const sources = [...sets[own].keys()];
  return { lines, inputs, result, limits, decisions, to, text, pieces, bytes, odd, steps, sources };
}
const HOW = [undefined, 'choice', 'maybe', 'value'];
const NOBODY = 2 ** 32 - 1; // In the place of a value
function readFollowed(from, records, codes, known) {
  const [calls, steps, odd, refused] = [from.long(), from.long(), from.long(), from.long()];
  const stopped = from.number() === 1;
  const counts = () => from.many(() => [from.text(), from.long()]);
  const [unhandled, unwatched] = [Object.fromEntries(counts()), new Map(counts())];
  const longs = () => from.many(() => from.long());
  const readHanded = () => {
    const one = { step: from.long(), to: from.text(), argument: from.number() };
    const [isBytes, inVm] = [from.number() === 1, from.number() === 1];
    const path = from.many(() => from.text());
    const pieces = from.many(() => {
      const piece = { text: from.text(), from: from.number() };
      return from.number() ? { ...piece, steps: longs() } : piece;
    });
    return { ...one, path, pieces, ...(isBytes && { isBytes }), ...(inVm && { inVm }) };
  };
  const handed = from.many(readHanded);
  const found = from.many(() => {
    const [origins, place] = [from.number(), from.number()];
    const isConstant = place === NOBODY;
    return { origins, isConstant, one: isConstant ? readHanded() : handed[place] };
  });
  const run = () => {
    const [first, ...callers] = from.many(() => {
      const { script, start, end, name } = codes.get(from.number());
      return { script, start, end, name };
    });
    return first ? { ...first, callers } : null;
  };
  const origins = from.many(() =>
    from.many(() => {
      const [sources, put, writes, isWhole] = [from.number(), run(), from.number() === 1, from.number() === 1];
      const reads = from.many(() => ({ name: from.text(), v: from.value(), by: run() }));
      return { sources, put: put && { ...put, writes }, reads: isWhole ? reads : null };
    }),
  );
  const sets = from.many(() => new Map(from.many(() => [from.text(), HOW[from.number()]])));
  const constants = found.filter((f) => f.isConstant).map((f) => f.one);
  for (const { pieces } of [...handed, ...constants]) for (const piece of pieces) piece.from = sets[piece.from];
  for (const { origins: n, one } of found) {
    const fields = known.get(one.pieces.map((p) => p.text).join(''));
    const all = fields.map(({ layer, ...field }, k) => {
      const { sources, ...rest } = origins[n][k];
      return { ...field, ...(sources !== NOBODY && { sources: sets[sources] }), ...rest };
    });
    one.origins = Object.assign(all, { isCut: fields.isCut });
  }
  const read = new Map(from.many(() => [from.text(), new Set(longs())]));
  readForTheNext(from, records);
  const all = found.map(({ one }) => one);
  return { handed, calls, read, steps, stopped, odd, unhandled, unwatched, refused, found: all };
}
function readPlace(from, codes, more) {
  const head = () => `${from.number()}:${from.number()}`;
  const kind = from.text();
  const [code, offset] = [from.number(), from.number()];
  const places = new Set(from.many(() => `${from.text()}:${head()}`));
  const [count, size] = [from.long(), from.number()];
  const path = from.many(() => `.${from.number()}`).join('');
  const { script, start } = from.number() ? codes.get(from.number()) : {};
  const fetch = script === undefined ? undefined : { script, start, offset: from.number() };
  const heads = new Set(from.many(head));
  const passed = new Map(
    from.many(() => {
      const all = from.many(head).sort();
      return [all.join(), all];
    }),
  );
  const site = `${kind}:${code}:${offset}${places.size > 1 ? `+${places.size - 1}` : ''}`;
  return { site, places, kind, code, count, opcodes: { size }, path, fetch, heads, passed, ...more };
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
    return [n, 'eval', `${BEFORE}${n}`][kind];
  };
  const places = from.many(() => {
    const [position, where, isNumber, slot] = [from.long(), context(), from.number(), from.text()];
    return [position, { context: where, slot: isNumber ? Number(slot) : slot }];
  });
  giveNames(records, new Map(places), new Set(from.many(() => from.text())));
}
