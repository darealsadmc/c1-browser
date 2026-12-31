// The walk of core/src/walk beside `Shadow` of src/shadow.js. Both sides make one number of every call of an eye: which
// eye, in which step, and each formula that it got as a whole, with all values in it (core/src/walk/digest.rs). Where
// the numbers part, both go there again and write down what they heard around that place.
import { execFileSync } from 'node:child_process';
import { OUTPUTS, ruleOf } from '../src/bytecodes.js';
import { decodersOf } from '../src/decoders.js';
import { Inner, literalContents } from '../src/literal-contents.js';
import { bothLongTexts } from '../src/long-texts.js';
import { codesOf, OTHER, Ref, Shadow, stepsOf } from '../src/shadow.js';
import { core } from './core.js';

const MAGIC = 0x32573143;
const RULES = [undefined, 'made', 'outside', 'nothing'];
const SPECIAL = ['<this>', '<context>', '<closure>'];
const SOME = 24; // Letters of each end of a text that are looked at
const MOST_ANSWER = 1 << 28;
const LARGE = 2 ** 32;
export const [PROGRAM, PRECISE, MEMORY, CUT, CUT_ROUND, CUT_INSIDE, GLANCE, QUIET] = [1, 2, 4, 8, 16, 32, 64, 128];
/** The ways to walk that are compared. `isSecond`: with what the search for decoders found, as those behind it do. */
export const WAYS = {
  'as for decoders': { how: CUT },
  'as for a dispatcher': { how: PROGRAM | PRECISE | MEMORY | CUT_ROUND, isSecond: true },
  'cut anywhere': { how: PRECISE | CUT_INSIDE },
  'without some functions': { how: GLANCE | CUT },
  'as one piece': { how: PRECISE },
};

// ---- What the core is asked
class Writer {
  #parts = [];
  number(...all) {
    const bytes = Buffer.alloc(all.length * 4);
    all.forEach((n, at) => bytes.writeUInt32LE(n >>> 0, at * 4));
    this.#parts.push(bytes);
  }
  long(n) {
    this.number(n % LARGE, Math.floor(n / LARGE));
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
    const kinds = { number: 4, string: 5, bigint: 7 };
    const kind = kinds[typeof v] ?? [undefined, null, false, true].indexOf(v);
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
function writeCode(to, records) {
  const codes = [...codesOf(records).values()];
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
function placeOf(to, cell) {
  const at = cell.search(/[. ]/);
  to.text(cell.slice(0, at));
  to.text(cell.slice(at + 1));
}
function writeSettings(to, settings, newest) {
  const { calls = new Map(), definitions = [], lists = new Set(), answers = new Map(), own } = settings ?? {};
  to.number(calls.size);
  for (const [from, { to: end, gone, isGhost, steps, list, text }] of calls) {
    to.long(from);
    to.long(end);
    to.number(gone, isGhost ? 1 : 0, steps, list ? 1 : 0);
    if (list) to.number(list.id);
    else to.text(text);
  }
  to.number(definitions.length);
  definitions.forEach((at) => to.long(at));
  to.number(lists.size, ...lists);
  to.number(answers.size);
  for (const [place, answer] of answers) {
    placeOf(to, place);
    to.number(answer ? 1 : 0);
  }
  to.number(own ? 1 : 0);
  if (!own) return;
  to.number(own.places.size);
  for (const place of own.places) placeOf(to, place);
  const objects = Array.from({ length: newest + 1 }, (_, id) => [id, own.objects.get(id)]);
  const known = objects.filter(([, step]) => step !== undefined);
  to.number(known.length);
  for (const [id, step] of known) {
    to.number(id);
    to.long(step);
  }
}
/** The question that `answer` in core/src/walk/digest.rs reads, with its size in front. */
export function questionOf(records, steps, how, { every, log = [0, 0], settings, newest = 0, walks = 1 }) {
  const to = new Writer();
  writeCode(to, records);
  const { constants, inSource } = bothLongTexts(records);
  for (const texts of [constants, inSource]) {
    to.number(texts.length);
    texts.forEach((text) => to.text(text));
  }
  to.number(how);
  [every, ...log].forEach((n) => to.long(n));
  writeSettings(to, settings, newest);
  to.number(walks);
  to.bytes(steps);
  const question = to.all();
  const size = Buffer.alloc(8);
  size.writeBigUInt64LE(BigInt(question.length));
  return Buffer.concat([size, question]);
}

// ---- What it says
const COUNTS = [
  'steps',
  'skipped',
  'compared',
  'odd',
  'unhandled',
  'unwatched',
  'defined',
  'newest',
  'events',
  'a',
  'b',
];
export function answerOf(bytes) {
  let at = 0;
  const next = () => Number(bytes.readBigInt64LE((at += 8) - 8));
  const answer = Object.fromEntries(COUNTS.map((name) => [name, next()]));
  answer.milliseconds = next() / 1000;
  answer.nodes = next();
  const [kind, first, second] = [next(), next(), next()];
  answer.fault = kind < 0 ? null : { kind, first, second };
  answer.chunks = Array.from({ length: next() }, () => [next(), next()]);
  answer.lines = bytes.toString('utf8', at).split('\n').filter(Boolean);
  return answer;
}
export const fromCore = (question) =>
  answerOf(execFileSync(core, ['walk'], { input: question, maxBuffer: MOST_ANSWER, stdio: 'pipe' }).subarray(8));

// ---- The same in JavaScript
const mix = (h, x) => {
  const mixed = Math.imul(h ^ x, 0x9e3779b1);
  return (mixed ^ (mixed >>> 15)) >>> 0;
};
const FLOAT = new DataView(new ArrayBuffer(8));
function ofNumber(x) {
  FLOAT.setFloat64(0, Number.isNaN(x) ? 0 : x);
  return Number.isNaN(x) ? mix(mix(4, 0), 0x7ff80000) : mix(mix(4, FLOAT.getUint32(4)), FLOAT.getUint32(0));
}
const texts = new Map();
function ofText(text) {
  if (text.length <= SOME && texts.has(text)) return texts.get(text);
  let h = mix(7, text.length);
  const [end, begin] = text.length <= 2 * SOME ? [text.length, text.length] : [SOME, text.length - SOME];
  for (let n = 0; n < end; n++) h = mix(h, text.charCodeAt(n));
  for (let n = begin; n < text.length; n++) h = mix(h, text.charCodeAt(n));
  if (text.length <= SOME && texts.size < 1e5) texts.set(text, h);
  return h;
}
const ofId = (id) => (/^\d+$/.test(id) ? mix(11, Number(id)) : ofText(String(id)));
function ofPlace(cell) {
  if (!cell) return 0;
  const at = cell.indexOf('.');
  return mix(ofId(cell.slice(0, at)), ofText(cell.slice(at + 1)));
}
function ofValue(v) {
  if (typeof v === 'number') return ofNumber(v);
  if (typeof v === 'string') return ofText(v);
  if (v instanceof Ref) return mix(mix(ofId(v.id), ofText(v.what)), ofText(v.about));
  const simple = [undefined, null, false, true].indexOf(v);
  return 0x100 + (simple >= 0 ? simple : v === OTHER ? 4 : 5);
}
function ofRegister(name) {
  const special = SPECIAL.indexOf(name);
  return special >= 0 ? [2, special] : [name[0] === 'a' ? 1 : 0, Number(name.slice(1))];
}
// What was written there just before, or the object of a `with`
const fromOf = (node) => node.from ?? node.within;
const known = new WeakMap();
function ofNode(node) {
  if (!node) return 1;
  const left = known.has(node) ? [] : [node];
  while (left.length) {
    const top = left.at(-1);
    const before = left.length;
    if (!known.has(top)) {
      for (const part of [...top.args, fromOf(top), top.callee]) if (part && !known.has(part)) left.push(part);
      if (left.length > before) continue;
      known.set(top, Math.max(2, madeOf(top)));
    }
    left.pop();
  }
  return known.get(node);
}
function madeOf(node) {
  const of = (part) => (part ? known.get(part) : 1);
  let h = mix(ofText(node.op), ofValue(node.v));
  for (const arg of node.args) h = mix(h, of(arg));
  h = mix(h, of(fromOf(node)));
  h = mix(h, (node.as === 'char' ? 1 : 0) + (node.isMade ? 2 : 0));
  if (node.op === 'cell') h = mix(h, ofPlace(node.cell));
  if (node.op === 'reg') h = [node.code, ...ofRegister(node.name)].reduce(mix, h);
  if (node.op === 'given') h = mix(h, node.what === undefined ? 0 : ofText(node.what));
  if (node.op === 'call') {
    const flags = (node.pure ? 1 : 0) + (node.isNamesake ? 2 : 0) + (node.isLiteral ? 4 : 0);
    const parts = [
      of(node.callee),
      ofText(node.name ?? ''),
      flags,
      ofText(node.kind ?? ''),
      ofNumber(node.length ?? 0),
    ];
    h = parts.reduce(mix, h);
  }
  return node.itself === undefined ? h : mix(h, ofValue(node.itself));
}
const short = (v) => {
  if (v instanceof Ref) return `#${v.id} ${v.what} ${v.about.slice(0, 30)}`;
  return typeof v === 'string' ? JSON.stringify(v.slice(0, 30)) : String(v);
};
function told(node, depth = 0) {
  if (!node) return '-';
  const own = `${node.op}${node.name ?? ''}${node.what ?? ''}=${short(node.v)}`;
  if (depth === 3) return own;
  const parts = node.args.map((arg) => ` (${told(arg, depth + 1)})`).join('');
  return `${own}${parts}${fromOf(node) ? ` from (${told(fromOf(node), depth + 1)})` : ''}`;
}

// `steps`, `every`, `log` and `how` as the core gets them.
class Listener {
  events = 0;
  chunks = [];
  lines = [];
  a = 1;
  b = 2;
  constructor(how, every, [from, to]) {
    Object.assign(this, { how, every, from, to });
  }
  hear(eye, nodes, more = []) {
    if (this.how & QUIET) return;
    const { steps } = this.shadow;
    let h = mix(ofText(eye), steps);
    for (const node of nodes) h = mix(h, ofNode(node));
    for (const n of more) h = mix(h, n >>> 0);
    this.a = mix(this.a, h);
    this.b = mix((this.b ^ 0x5bd1e995) >>> 0, ((h << 9) | (h >>> 23)) >>> 0);
    this.events++;
    if (this.events % this.every === 0) this.chunks.push([this.a, steps]);
    if (this.events <= this.from || this.events > this.to) return;
    const parts = nodes.map((node) => ` | ${told(node)}`).join('');
    const rest = more.map((n) => (n >>> 0).toString(16)).join(', ');
    this.lines.push(`${this.events} ${eye} step ${steps} ${h.toString(16).padStart(8, '0')}${parts} | [${rest}]`);
  }
  eyes() {
    const hear = (...all) => this.hear(...all);
    const yes = (is) => (is ? 1 : 0);
    const cutInside = () => {
      if (this.how & CUT_INSIDE && this.shadow.steps % 7 === 3) this.shadow.cutRound();
    };
    const lastOf = ({ last }) => (last ? last.offset + 1 : 0);
    return {
      at: (_, f) => hear('at', [], [f.code.number, lastOf(f)]),
      head: (_, offset) => {
        hear('head', [], [offset]);
        if (this.how & CUT) this.shadow.cut();
        if (this.how & CUT_ROUND) this.shadow.cutRound();
      },
      put: (_, name, node) => hear('put', [node], ofRegister(name)),
      aged: (node, was) => hear('aged', [node, was]),
      folded: (node, a, b) => hear('folded', [node, a, b]),
      branch: (node, answer) => {
        hear('branch', [node], [yes(answer)]);
        cutInside();
      },
      pick: (node) => {
        hear('pick', [node]);
        cutInside();
      },
      asked: (node) => hear('asked', [node]),
      touch: (object, key) => hear('touch', [object, key]),
      load: (node, object, key) => {
        hear('load', [node, object, key]);
        cutInside();
      },
      write: (cell, node, object, key, was) => {
        const more = [ofPlace(cell), was === undefined ? 0 : ofNumber(was), yes(this.shadow.isInLiteral)];
        hear('write', [node, object, key], more);
      },
      surprise: (object, key, v, isNew) => hear('surprise', [object, key], [ofValue(v), yes(isNew)]),
      lost: () => hear('lost', []),
      call: (node) => hear('call', [node]),
      makesCode: (nodes) => hear('makesCode', nodes),
      enter: (f, caller, passed) => {
        const more = [f.code.number, f.id, f.newest, ofValue(f.itself), ...f.given.map(ofValue)];
        hear('enter', Array.from(passed), more);
        if (this.how & GLANCE && this.shadow.frames.length > 1 && f.id % 5 === 2) f.text = 'glance';
      },
      leave: (f) => hear('leave', [f.acc], [f.id, yes(f.isGhost), lastOf(f)]),
      glanced: (f, { from, to, gone, isGhost, steps }) =>
        hear('glanced', [], [f.id, from, to, gone, yes(isGhost), steps]),
      empty: (length) => hear('empty', [length]),
      ...(this.how & PROGRAM && { isProgram: () => true }),
      isMemory: () => (this.how & MEMORY) !== 0,
    };
  }
}
/** The same as answerOf() from src/shadow.js. `walks`: how often it goes through, as others did before it. */
export function fromJavaScript(records, steps, how, { every, log = [0, 0], settings, walks = 1 }) {
  const own = [...records]; // What one walk leaves for the next belongs to this list
  let listener;
  let fault = null;
  let milliseconds = 0;
  for (let n = 0; n < walks; n++) {
    listener = new Listener(how, every, log);
    listener.shadow = new Shadow(own, how & QUIET ? cutsOf(listener) : listener.eyes());
    if (how & PRECISE) listener.shadow.precise = true;
    Object.assign(listener.shadow, settings);
    const begun = performance.now();
    try {
      fault = null;
      listener.shadow.run(steps);
    } catch (error) {
      fault = error;
    }
    milliseconds = performance.now() - begun;
  }
  const { shadow, events, a, b, chunks, lines } = listener;
  const unhandled = [...shadow.unhandled.values()].reduce((sum, n) => sum + n, 0);
  const unwatched = [...shadow.unwatched].reduce((h, [about, n]) => h ^ mix(ofText(about), n), 0) >>> 0;
  const { skipped, compared, odd, newest, defined } = shadow;
  const counts = { steps: shadow.steps, skipped, compared, odd, unhandled, unwatched, defined: defined.length, newest };
  return { ...counts, events, a, b, milliseconds, fault, chunks, lines };
}
// Only what changes the walk, to measure the time
const cutsOf = (listener) => {
  const { head } = listener.eyes();
  const { isProgram, isMemory } = listener.eyes();
  return { head, isMemory, ...(isProgram && { isProgram }) };
};

// ---- Both
const EVERY = 256;
const AROUND = 3; // Calls that are written down before the first difference
/**
 * Walks through a trace on both sides. { isEqual, isRefused, isBroken, core, script, eye, step, lines }: the first call
 * of an eye that differs, and what each side heard there. `isRefused`: there is none, but the core ended with a fault
 * before the end, and `isBroken`: src/shadow.js broke there, as it does on some damaged traces. `lines` has values of
 * the trace in it. `others`: the records that the core gets instead.
 */
export function compared(records, { how, isSecond = false }, { steps = stepsOf(records), others = records } = {}) {
  const options = { every: EVERY, walks: isSecond ? 2 : 1 };
  if (isSecond) {
    const { calls, definitions, lists, answers, own } = decodersOf([...records]);
    options.settings = { calls, definitions, lists, answers, own };
    options.newest = fromJavaScript(records, steps, QUIET, { every: EVERY }).newest;
  }
  const ask = (more) => [
    fromCore(questionOf(others, steps, how, { ...options, ...more })),
    fromJavaScript(records, steps, how, { ...options, ...more }),
  ];
  const [mine, script] = ask({});
  const isEqual = COUNTS.every((name) => mine[name] === script[name]) && !mine.fault === !script.fault;
  const result = { core: mine, script, isEqual, isRefused: false, isBroken: false };
  if (isEqual) return result;
  const last = Math.floor(Math.min(mine.events, script.events) / EVERY);
  const parts = Array.from({ length: last }, (_, n) => n).find((n) => mine.chunks[n][0] !== script.chunks[n][0]);
  const from = Math.max(0, (parts ?? last) * EVERY - AROUND);
  const [a, b] = ask({ log: [from, from + EVERY + 2 * AROUND] }).map(({ lines }) => lines);
  // Each side tells a formula in its own words, so only the number of the call has to be the same.
  const at = a.findIndex((line, n) => line.slice(0, headOf(line)) !== b[n]?.slice(0, headOf(line)));
  // To end with a fault is no difference as long as all calls before it were the same.
  if (mine.fault && at < 0) return { ...result, isRefused: true };
  if (script.fault instanceof TypeError && at === b.length) return { ...result, isBroken: true };
  const n = at < 0 ? Math.min(a.length, b.length) : at;
  const [, eye, , step] = (a[n] ?? b[n] ?? '').split(' ');
  const [mineTold, itsTold] = [a, b].map((lines) => lines.slice(Math.max(0, n - AROUND), n + 2));
  return { ...result, eye, step: Number(step), lines: { core: mineTold, script: itsTold } };
}
const headOf = (line) => line.split(' ', 5).join(' ').length;
