// The walk of core/src/walk beside `Shadow` of src/shadow.js. Both sides make one number of every call of an eye: which
// eye, in which step, and each formula that it got as a whole, with all values in it (core/src/walk/digest.rs). Where
// the numbers part, both go there again and write down what they heard around that place.
import { execFileSync } from 'node:child_process';
import { operandOf, Writer, writeCode, writeLongTexts, writeScripts, writeSettings } from '../src/core.js';
import { decodersOf } from '../src/decoders.js';
import { codesOf, isSame, OTHER, Ref, Shadow, stepsOf } from '../src/shadow.js';
import { StepCheck } from '../src/step-check.js';
import { core } from './core.js';
import { Helped } from './helped.js';

const SPECIAL = ['<this>', '<context>', '<closure>'];
const SOME = 24; // Letters of each end of a text that are looked at
const MOST_ANSWER = 1 << 28;
export const [PROGRAM, PRECISE, MEMORY, CUT, CUT_ROUND, CUT_INSIDE, GLANCE, QUIET] = [1, 2, 4, 8, 16, 32, 64, 128];
const [SOURCES, FOR_CODE, FOR_SOME, HELPED, KEEPS, BEGINS] = [256, 512, 1024, 2048, 4096, 8192];
const BOXES = 3e9; // Numbers of the objects that only the formulas have, as in src/shadow.js
/** The ways to walk that are compared. `isSecond`: with what the search for decoders found, as those behind it do. */
export const WAYS = {
  'as for decoders': { how: CUT },
  'as for a dispatcher': { how: PROGRAM | PRECISE | MEMORY | CUT_ROUND, isSecond: true },
  'cut anywhere': { how: PRECISE | CUT_INSIDE },
  'without some functions': { how: GLANCE | CUT },
  'as one piece': { how: PRECISE },
  'as for sources': { how: SOURCES },
  'from the middle': { how: PRECISE | BEGINS },
  'with the helpers of the lift': { how: HELPED | PRECISE },
};
/** And those of whoever makes a program of the formulas */
export const FOR_PROGRAMS = {
  'as for a program': { how: FOR_CODE | PROGRAM | PRECISE | CUT_ROUND, isSecond: true },
  'as for a program, with the helpers of the lift': { how: HELPED | FOR_CODE | PROGRAM | PRECISE | CUT_ROUND },
  'as for parts of a program': { how: FOR_CODE | FOR_SOME | PROGRAM | PRECISE | CUT },
  'with some formulas kept': { how: FOR_CODE | PROGRAM | PRECISE | KEEPS, isSecond: true },
  'with some formulas of parts kept': { how: FOR_CODE | FOR_SOME | PROGRAM | PRECISE | KEEPS },
  'as for parts from the middle': { how: FOR_CODE | FOR_SOME | PROGRAM | PRECISE | CUT | BEGINS },
};

// ---- Where it begins
const PARTS = [
  [0.2, 0.5],
  [0.6, 0.7],
  [0.7, 1],
]; // Of the stretches
/** What src/step-check.js says of a few places in a trace: [{ state, end }], as src/lift.js takes them. */
export function partsOf(records, steps, places = PARTS) {
  const check = new StepCheck(records, steps).run().end();
  const { position, stretches } = check;
  const parts = places.map(([from, to]) => [from, to].map((part) => Math.floor(part * stretches)));
  const read = parts.filter(([from, to]) => from < to);
  const states = [...check.statesAt(read.map(([from]) => from))];
  return states.map((state, n) => ({ state, end: read[n][1] < stretches ? position[read[n][1]] : steps.length }));
}
function writeParts(records, parts) {
  const to = new Writer();
  const constants = new Map();
  for (const { number, constants: all } of codesOf(records).values())
    all.forEach((v, n) => typeof v === 'object' && v && constants.set(v, [number, n]));
  const [{ state: { objects, texts } = {} } = {}] = parts;
  const known = (list = []) => Object.values(list).filter((v) => v !== undefined);
  const value = (v) => {
    if (constants.has(v)) to.number(3, ...constants.get(v));
    else if (v instanceof Ref) to.number(v.what === 'text' ? 2 : 1, v.id);
    else if (v === OTHER) to.number(4);
    else {
      to.number(0);
      to.constant(v);
    }
  };
  const registers = (all) => {
    to.number(all.length);
    for (const [name, v] of all) {
      to.number(...operandOf(name));
      value(v);
    }
  };
  const things = known(objects);
  to.number(things.length);
  for (const { id, what, about } of things) {
    to.number(id);
    to.text(what);
    to.text(about);
  }
  const all = Object.entries(texts ?? []).filter(([, v]) => v !== undefined);
  to.number(all.length);
  for (const [id, v] of all) {
    to.number(Number(id));
    to.long(v.length);
    to.text(v instanceof Ref ? v.about : v);
  }
  to.number(parts.length);
  for (const { state, end } of parts) {
    [state.steps, end, state.position, state.ghosts].forEach((n) => to.long(n));
    to.number(state.lengths.size);
    for (const [id, length] of state.lengths) {
      to.number(id);
      to.long(length);
    }
    to.number(state.frames.length);
    for (const { code, registers: own, acc, next, last, waits, ghosts, began } of state.frames) {
      to.number(code);
      registers(own);
      value(acc);
      [next, last + 1].forEach((n) => to.long(n));
      to.number(waits ? 1 : 0);
      [ghosts, began].forEach((n) => to.long(n));
    }
    to.number(state.suspended.length);
    for (const { code, generator, registers: own } of state.suspended) {
      const isKnown = typeof generator === 'number';
      to.number(code, isKnown ? 1 : 0);
      if (isKnown) to.long(generator);
      registers(own);
    }
  }
  return to.all();
}

// ---- What the core is asked
/** The question that `answer` in core/src/walk/digest.rs reads, with its size in front. */
export function questionOf(records, steps, how, { every, log = [0, 0], settings, walks = 1, parts }) {
  const to = new Writer();
  writeCode(to, records);
  writeLongTexts(to, records);
  to.number(how);
  [every, ...log].forEach((n) => to.long(n));
  writeSettings(to, settings);
  to.number(walks);
  to.bytes(steps);
  to.bytes(parts ? writeParts(records, parts, steps.length) : Buffer.alloc(0));
  writeScripts(to, how & HELPED ? records : []);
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
const boxes = new Map(); // Which of them came first: their numbers say how many nodes there were
function ofId(id) {
  if (!/^\d+$/.test(id)) return ofText(String(id));
  if (Number(id) < BOXES) return mix(11, Number(id));
  if (!boxes.has(Number(id))) boxes.set(Number(id), 2 ** 30 + boxes.size);
  return mix(11, boxes.get(Number(id)));
}
function ofPlace(cell) {
  if (!cell) return 0;
  const at = cell.indexOf('.');
  return mix(ofId(cell.slice(0, at)), ofText(cell.slice(at + 1)));
}
function ofValue(v) {
  if (typeof v === 'number') return ofNumber(v);
  if (typeof v === 'string') return ofText(v);
  if (v instanceof Ref) return mix(mix(ofId(v.id), ofText(v.what)), ofText(v.about));
  if (typeof v === 'bigint') return mix(0x106, ofText(String(v)));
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
  if (node.op === 'global') h = mix(h, ofText(node.name));
  if (node.op === 'given') h = mix(h, node.what === undefined ? 0 : ofText(node.what));
  if (node.op === 'call') {
    const about = [node.pure, node.isNamesake, node.isLiteral, node.isPassed];
    const flags = about.reduce((all, is, n) => all + (is ? 1 << n : 0), 0);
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
  heard = {}; // Eye -> its calls that told something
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
    if (nodes.length || more[0]) this.heard[eye] = (this.heard[eye] ?? 0) + 1;
    if (this.events % this.every === 0) this.chunks.push([this.a, steps]);
    if (this.events <= this.from || this.events > this.to) return;
    const parts = nodes.map((node) => ` | ${told(node)}`).join('');
    const rest = more.map((n) => (n >>> 0).toString(16)).join(', ');
    this.lines.push(`${this.events} ${eye} step ${steps} ${h.toString(16).padStart(8, '0')}${parts} | [${rest}]`);
  }
  // What the helpers of the lift say to what was heard just now
  help(ask) {
    if (!(this.how & HELPED)) return;
    const {
      nodes = [],
      values = [],
      numbers = [],
      places = [],
    } = ask((this.helped ??= new Helped(this.shadow, this.records)));
    this.hear('helped', nodes, [...values.map(ofValue), ...numbers.map(ofNumber), ...places.map(ofPlace)]);
  }
  helpQuietly(tell) {
    if (this.how & HELPED) tell((this.helped ??= new Helped(this.shadow, this.records)));
  }
  // What only src/taint.js asks for. Which objects are shared, or are the browser's, their numbers say here.
  eyesForSources() {
    const isChosen = (v, part) => Number.isInteger(v?.id) && v.id % part === Math.floor(part / 2);
    return {
      everyRead: true,
      caught: (f, isKnown, by) => this.hear('caught', [f.acc, by], [isKnown ? 1 : 0]),
      runsWith: (runs, v) => {
        this.hear('runsWith', [], [ofValue(v), ...runs]);
        return runs;
      },
      oneOf: (nodes) => {
        this.hear('oneOf', nodes);
        const [first] = nodes;
        if (new Set(nodes).size === 1) return first;
        const isOne = nodes.every(({ v }) => v !== OTHER && isSame(v, first.v));
        return { op: 'given', what: 'one', args: nodes, ...(isOne ? { v: first.v } : { v: OTHER, isOpen: true }) };
      },
      leave: (f) => {
        this.hear('leave', [f.acc], [f.id, f.isGhost ? 1 : 0, f.last ? f.last.offset + 1 : 0, f.newest]);
        if (f.id % 3 === 1 && f.acc) f.acc = { op: 'given', what: 'picked', args: [f.acc], v: f.acc.v };
      },
      isShared: (v) => isChosen(v, 7),
      isAsked: (v) => isChosen(v, 5),
    };
  }
  // By a rule some nodes stay known, some functions are cut on their own, and lists are told whole.
  rules = 0;
  asides = []; // { id, goOn }
  cutKeeping() {
    const rule = ++this.rules;
    const isKept = (node) => ((ofNode(node) >>> 4) + rule) % 3 === 0;
    this.shadow.cut({ keeps: (node, cell) => isKept(node) && !(cell && node.cell === cell) });
  }
  tellsContents({ args }) {
    if (!(this.how & KEEPS)) return;
    // The object it was called on, and what it was given first
    for (const { v: whole } of args.slice(0, 2)) {
      const contents = this.shadow.contentsOf(whole, this.shadow.steps % 2 === 0);
      const told = contents.flatMap(([cell, v]) => [ofPlace(cell), ofValue(v)]);
      this.hear('contents', [], told);
    }
  }
  setsAside({ id }) {
    if (!(this.how & KEEPS) || id % 4 !== 1) return;
    this.asides.push({ id, goOn: this.shadow.setAside() });
    this.cutKeeping();
  }
  goesOn({ id }) {
    if (!(this.how & KEEPS)) return;
    const { unseen } = this.shadow;
    this.hear('unseen', [], [unseen.size, ofValue([...unseen].at(-1))]);
    if (this.asides.at(-1)?.id === id) this.asides.pop().goOn();
  }
  // What only src/lift.js asks for. The numbers say again which objects are new, and which functions are outside.
  eyesForCode() {
    const isOfSome = (n, part) => this.how & FOR_SOME && n % part === Math.floor(part / 2);
    const numberOf = (id) => (Number.isInteger(id) ? id : 0);
    const isOfSomeObject = (v, part) => v instanceof Ref && v.id < BOXES && !!isOfSome(v.id, part);
    const levelOf = (level) => (Number.isNaN(level) ? 0 : level + 1000);
    const found = []; // The scopes that were found last
    return {
      isNew: ({ id, what }) => id >= BOXES || !(isOfSome(id, 5) || (what === 'function' && id % 3 === 1)),
      isInStep: () => !isOfSome(Math.floor(this.shadow.steps / 64), 4),
      outside: (_, code, site) => {
        this.helpQuietly((helped) => helped.callsFrom(site, code));
        return !!isOfSome(code.number, 7);
      },
      isAccess: ({ v }) => isOfSomeObject(v, 9),
      isChosen: ({ v }) => isOfSomeObject(v, 11),
      isOwnList: (list) => isOfSomeObject(list, 4),
      isInput: ({ v }) => !!(this.how & FOR_SOME) && v % 5 === 2,
      // Of the scopes that were found last, whatever the function really uses
      takesOf: ({ id }) =>
        id % 4 === 3
          ? null
          : found.slice(0, 1 + (id % 3)).map((scope, n) => ({
              scope,
              level: n,
              slot: 2 + ((id + n) % 2),
              isFixed: (id + n) % 3 !== 0,
              isWritten: (id + n) % 5 === 4,
              name: `v${n}`,
            })),
      isWritten: ({ id }) => numberOf(id) % 2 === 0,
      isOneOfMany: ({ id }) => id % 4 === 3,
      isCopy: (id) => !!(this.how & FOR_SOME) && Number(id.slice(1)) % 6 === 3,
      usesScope: (f, level, scope) => {
        this.hear('usesScope', [], [levelOf(level), ofValue(scope)]);
        this.helpQuietly((helped) => helped.usesScope(f, level, scope));
      },
      usesOwnScope: (f, level, scope) => {
        this.hear('usesOwnScope', [], [levelOf(level), ofValue(scope)]);
        this.helpQuietly((helped) => helped.usesOwnScope(f, level, scope));
      },
      findsScope: (f, level, scope) => {
        this.hear('findsScope', [], [levelOf(level), scope]);
        this.helpQuietly((helped) => helped.findsScope(f, level, scope));
        found.splice(0, 3, ...[scope, ...found.filter((one) => one !== scope)].slice(0, 3));
      },
      caught: (f, isKnown, by) => this.hear('caught', [f.acc, by], [isKnown ? 1 : 0]),
      rewrote: (node, ids) => this.hear('rewrote', [node], ids.map(ofId)),
      view: (v, buffer, start, about) => {
        this.hear('view', [], [ofValue(v), ofValue(buffer), ofValue(start), ofText(about)]);
        this.help((helped) => helped.view(v, buffer, start, about));
      },
      bufferOf: (view, buffer) => {
        this.hear('bufferOf', [], [ofValue(view), ofValue(buffer)]);
        this.help((helped) => helped.bufferOf(view, buffer));
      },
      part: (from, start, v) => {
        this.hear('part', [], [ofValue(from), ofValue(start), ofValue(v)]);
        this.help((helped) => helped.part(from, start, v));
      },
      counts: (node) => this.hear('counts', [node]),
      takesAsMany: (count) => this.hear('takesAsMany', [count]),
      takes: (nodes) => this.hear('takes', nodes),
      makes: (v, f) => {
        this.hear('makes', [], [ofValue(v)]);
        this.helpQuietly((helped) => helped.makes(v, f));
      },
      numbered: (was, v) => {
        this.hear('numbered', [], [ofValue(was), ofValue(v)]);
        this.helpQuietly((helped) => helped.numbered(was, v));
      },
    };
  }
  eyes() {
    const aside = () => (this.how & FOR_CODE ? [this.shadow.isAside ? 1 : 0] : []);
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
        this.helpQuietly((helped) => helped.head());
        if (this.how & KEEPS) this.cutKeeping();
        else if (this.how & CUT) this.shadow.cut();
        if (this.how & CUT_ROUND) this.shadow.cutRound();
      },
      put: (f, name, node) => {
        hear('put', [node], ofRegister(name));
        this.help((helped) => helped.put(f, name, node));
      },
      aged: (node, was) => hear('aged', [node, was]),
      folded: (node, a, b) => {
        hear('folded', [node, a, b]);
        this.help((helped) => helped.folded(node, a, b));
      },
      branch: (node, answer, _, { offset }) => {
        hear('branch', [node], [yes(answer), offset]);
        const f = this.shadow.frames.at(-1);
        this.helpQuietly((helped) => helped.branch(node, f, { offset }));
        this.helpQuietly((helped) => helped.asks([f.code.number, lastOf(f)], node));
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
        this.help((helped) => helped.load(node, object, key));
        const f = this.shadow.frames.at(-1);
        this.helpQuietly((helped) => helped.asks([f.code.number, lastOf(f)], key));
        cutInside();
      },
      write: (cell, node, object, key, was) => {
        const more = [ofPlace(cell), was === undefined ? 0 : ofNumber(was), yes(this.shadow.isInLiteral), ...aside()];
        hear('write', [node, object, key], more);
        if (this.how & KEEPS && this.shadow.steps % 3 === 0) this.shadow.results.add(cell);
        this.help((helped) => helped.write(cell, node, object, key));
      },
      surprise: (object, key, v, isNew) => {
        hear('surprise', [object, key], [ofValue(v), yes(isNew)]);
        if (!isNew) this.helpQuietly((helped) => helped.surprise(object, key));
      },
      lost: (_, node) => {
        hear('lost', [], [yes(node)]);
        this.helpQuietly((helped) => helped.lost());
      },
      call: (node) => {
        hear('call', [node], aside());
        this.help((helped) => helped.call(node, this.shadow.frames.at(-1)));
        this.tellsContents(node);
      },
      makesCode: (nodes) => hear('makesCode', nodes),
      enter: (f, caller, passed) => {
        const more = [f.code.number, f.id, f.newest, ofValue(f.itself), ...f.given.map(ofValue)];
        if (this.how & SOURCES) more.push((passed.at ?? -1) + 1);
        hear('enter', Array.from(passed), more);
        this.helpQuietly((helped) => helped.enter(f, caller, passed));
        this.setsAside(f);
        if (this.how & GLANCE && this.shadow.frames.length > 1 && f.id % 5 === 2) f.text = 'glance';
      },
      leave: (f) => {
        hear('leave', [f.acc], [f.id, yes(f.isGhost), lastOf(f), f.newest]);
        this.goesOn(f);
      },
      glanced: (f, { from, to, gone, isGhost, steps }) =>
        hear('glanced', [], [f.id, from, to, gone, yes(isGhost), steps]),
      empty: (length) => hear('empty', [length]),
      finds: (id, text) => hear('finds', [], [ofId(id), ofText(text)]),
      ...(this.how & PROGRAM && { isProgram: () => true }),
      ...(this.how & SOURCES && this.eyesForSources()),
      ...(this.how & FOR_CODE && this.eyesForCode()),
      isMemory: () => (this.how & MEMORY) !== 0,
    };
  }
}
/** The same as answerOf() from src/shadow.js. `walks`: how often it goes through, as others did before it. */
export function fromJavaScript(records, steps, how, { every, log = [0, 0], settings, walks = 1, parts }) {
  const own = [...records]; // What one walk leaves for the next belongs to this list
  let listener;
  let fault = null;
  let milliseconds = 0;
  const read = (shadow) => {
    if (!parts) return shadow.run(steps);
    for (const { state, end } of parts) {
      shadow.steps = state.steps;
      shadow.begin(state).run(steps.subarray(0, end), Infinity, state.position);
    }
  };
  for (let n = 0; n < walks; n++) {
    listener = new Listener(how, every, log);
    listener.records = own;
    boxes.clear();
    listener.shadow = new Shadow(own, how & QUIET ? cutsOf(listener) : listener.eyes());
    if (how & PRECISE) listener.shadow.precise = true;
    Object.assign(listener.shadow, settings);
    const begun = performance.now();
    try {
      fault = null;
      read(listener.shadow);
    } catch (error) {
      fault = error;
    }
    milliseconds = performance.now() - begun;
    listener.help((helped) => helped.ends());
  }
  const { shadow, events, heard, a, b, chunks, lines } = listener;
  const unhandled = [...shadow.unhandled.values()].reduce((sum, n) => sum + n, 0);
  const unwatched = [...shadow.unwatched].reduce((h, [about, n]) => h ^ mix(ofText(about), n), 0) >>> 0;
  const { skipped, compared, odd, newest, defined } = shadow;
  const counts = { steps: shadow.steps, skipped, compared, odd, unhandled, unwatched, defined: defined.length, newest };
  return { ...counts, events, heard, a, b, milliseconds, fault, chunks, lines };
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
 * the trace in it. `others`: the records that the core gets instead. `places`: where a walk from the middle begins and
 * ends, as PARTS.
 */
export function compared(
  records,
  { how, isSecond = false },
  { steps = stepsOf(records), others = records, places } = {},
) {
  const options = { every: EVERY, walks: isSecond ? 2 : 1 };
  if (how & BEGINS) options.parts = partsOf(records, steps, places);
  if (isSecond) {
    const { calls, definitions, lists, answers, own } = decodersOf([...records]);
    options.settings = { calls, definitions, lists, answers, own };
    fromJavaScript(records, steps, QUIET, { every: EVERY }); // What it finds out is known in the next one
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
