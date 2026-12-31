// From a recording of V8 bytecodes to the instructions of the VM that ran on them. See docs/TRACER.md, "Level B".
//
//   findDispatch   where a number read from memory picks the code that runs next
//   lift           what every opcode does, as formulas that predict every step it ran
//
// A formula is a list: ['num', v]  ['op', n] the program at pc + n  ['pc', n] the address pc + n  ['next', n] the
// program at the next pc + n
// ['var', name] a variable of the interpreter  ['cell', object, key]  ['char', text, index]  ['object', name]
// ['opcode']  ['result', n] what the n-th call gave
// ['given', what] came from outside  ['call', name, this, ...]  ['invoke', function, this, ...]
// ['here', n], ['at', n] the same as pc and op, but counted from where a loop inside the handler is now
// ['list', ...] a new one of these  ['copy', object]  ['rest', object, ...names]  ['regexp', source, flags]
// ['iterator', object] what goes through it, such as `for (const one of object)` asks for
// ['names', object] those that `for (const name in object)` goes over, as a list
// ['spread', list] what is in one, there or as the last argument of a call
// ['threw'] whether an error was caught, or [operator, ...].
import { BeforeRun } from './before-run.js';
import { countedFrom } from './counted-from.js';
import { areSame, isOnePlace } from './always.js';
import { programsOf } from './call-trace.js';
import { dispatchFrom } from './core.js';
import { CodeLiterals } from './code-literals.js';
import { decodersOf } from './decoders.js';
import { hasOwner, isStatic, num, sum, walk } from './formula.js';
import { FromInput } from './from-input.js';
import { GivenValues, isStandardObject } from './given-values.js';
import { begins, isFuller, REST, TooMuch, untilLimit, wasStopped } from './limit.js';
import { CopiedLists } from './copied-lists.js';
import { changerOf, movedBy } from './moved-handlers.js';
import { KeptFormulas, KeptNode, stepsOfPosition } from './kept-formulas.js';
import { noteBook } from './node-notes.js';
import { callsAtOnce, functionTexts } from './named-functions.js';
import { MadeFunctions } from './made-functions.js';
import { ScopeCopies } from './scope-copies.js';
import { giveOneName, nameOutputs } from './one-name.js';
import { joinCopies, workOf } from './same-code.js';
import {
  isCode,
  isFixed,
  isLookedUp,
  isText,
  mayBeText,
  OTHER,
  Ref,
  Shadow,
  stepsOf,
  TRIED,
  unnamedPlace,
} from './shadow.js';
import { ViewsOfBytes } from './link-bytes.js';
import { ListChanges } from './list-changes.js';
import { isFromEnd, ListEnds } from './list-ends.js';
import { isStandard, LANGUAGE } from './standard.js';
import { PERHAPS } from './unroll.js';
import { LOST, States } from './vm-states.js';
import { PossibleFlows } from './possible-flows.js';
import { listsOf, Memories, Remembered } from './remembered.js';
import { UnprovenNumbers } from './unproven-numbers.js';
import { ValuesBefore } from './values-before.js';

const isNumber = (v) => typeof v === 'number';
const isIndex = (v) => Number.isInteger(v) && v >= 0;
const isSymbol = ({ v }) => typeof v === 'symbol' && v !== OTHER;
// Whether a calculated name is on the way to it, `list[n].get`.
const isLookedUpOnTheWay = ({ op, args }) => op === 'cell' && (args[1].op !== 'const' || isLookedUpOnTheWay(args[0]));
const isScope = (v) => v instanceof Ref && v.what === 'scope';
const isMemory = (object, key) =>
  isIndex(key.v) && (typeof object.v === 'string' || (object.v instanceof Ref && !isScope(object.v)));

// The same for a place that has a name, such as `machine.at`.
const isKept = (object, key) =>
  object.v instanceof Ref && !isScope(object.v) && (isIndex(key.v) || typeof key.v === 'string');

// Every read of an array or a text that a value was made of, with the way to it through the formula.
function memoryReads(whole) {
  const [out, seen] = [[], new Set()];
  const left = [[whole, '']]; // A text that a loop put together is a formula with thousands of levels
  while (left.length && out.length <= 20) {
    const [node, path] = left.pop();
    if (seen.has(node)) continue;
    seen.add(node);
    if (node.op === 'cell' && isMemory(...node.args)) out.push({ node, path });
    for (let n = node.args.length - 1; n >= 0; n--) left.push([node.args[n], `${path}.${n}`]);
  }
  return out;
}
const follow = (node, path) =>
  path
    .split('.')
    .slice(1)
    .reduce((at, n) => at?.args[n], node);
// A program can lie in pieces, such as `page(p >> 6)[p & 63]`: then the address is `p`, not the place in the piece.
// Gives { program, address }, the number of the object and the node of the address. All pieces from one place, a
// function or a list of lists, are one program.
export function unitOf({ args: [object, key] }, pieces) {
  const id = object.v instanceof Ref ? object.v.id : object.v;
  const whole = { program: id, address: key };
  const isRest = (key.op === '&' || key.op === '%') && key.args[1].op === 'const' && isNumber(key.args[0].v);
  if (!isRest) return backwards(whole, pieces);
  const [address] = key.args;
  const from = object.op === 'call' && object.pure ? object.callee : object.op === 'cell' ? object.args[0] : null;
  const picks = object.op === 'call' ? object.args : object.args.slice(1);
  if (!(from?.v instanceof Ref) || !picks.some((n) => n && isFrom(n, address))) return whole;
  if (!pieces.has(from.v.id)) pieces.set(from.v.id, new Ref(PIECES + pieces.size, 'pieces', ''));
  return { program: pieces.get(from.v.id).id, address, memory: pieces.get(from.v.id) };
}
// One that is read from its end, `C[C.length - 1 - p]`: its addresses go down, and `p` goes up. Then `p` is the
// address, and the program is another one than the same list read forwards.
function backwards(whole, pieces) {
  const { program, address } = whole;
  const { end, from } = fromEnd(address, program) ?? {};
  if (!from || from.op === 'const' || !isIndex(from.v)) return whole;
  const name = `${program}<${end}`;
  if (!pieces.has(name)) pieces.set(name, new Ref(PIECES + pieces.size, 'pieces', ''));
  return { program: pieces.get(name).id, address: from, memory: pieces.get(name) };
}
// { end, from } if a node is `end - from`, also as `length + (-1 - from)`, which is what at(-1 - from) reads.
function fromEnd({ op, args }, id) {
  if (op === '-' && isEnd(args[0], id)) return { end: args[0].v, from: args[1] };
  if (op !== '+') return null;
  const n = args.findIndex((a) => isEnd(a, id));
  const inner = n >= 0 && fromEnd(args[1 - n], id);
  return inner ? { end: inner.end + args[n].v, from: inner.from } : null;
}
const isEnd = (node, id) =>
  node.op === 'const' || isLengthOf(node, id) || (/^[+-]$/.test(node.op) && node.args.every((a) => isEnd(a, id)));
const PIECES = 1e9; // Numbers of programs in pieces, behind those of all objects
const isFrom = (node, address) => comesFrom(node, address) || comesFrom(node, base(address));
// Each part is asked once: a position can be made of several of the one before, and that of several again.
const comesFrom = (node, what, seen = new Set()) => {
  if (seen.has(node)) return false;
  seen.add(node);
  return node === what || isSamePlace(node, what) || node.args.some((a) => comesFrom(a, what, seen));
};
const isSamePlace = (a, b) => (a.op === 'cell' && a.cell !== null && a.cell === b.cell) || (a.op === 'reg' && a.code === b.code && a.name === b.name); // prettier-ignore
const isLengthOf = ({ op, args }, id) =>
  op === 'cell' && args[1].v === 'length' && (args[0].v === id || (isNumber(id) && args[0].v?.id === id));
// The name of a variable of the interpreter, or null for anything else.
export const placeName = (node, names) => {
  if (node.op === 'reg') return registerName(node.code, node.name);
  if (node.op === 'cell' && isScope(node.args[0].v)) return `${names.of(node.args[0].v)}.${node.args[1].v}`;
  // Interpreters that keep everything in one list have their program counter there too.
  if (node.op === 'cell' && isKept(...node.args)) return `${names.of(node.args[0].v)}[${node.args[1].v}]`;
  return null;
};
// What an address was counted from, also when it was written to memory and read again on the way.
// The values that a call was given. Of `f(...list)` and `[...list]` that is the list.
const givenTo = ({ args }) => args.map((a) => (a.op === 'spread' ? a.args[0].v : a.v));
// Whether a call can look into one of these objects: it was given it, or an object that it lies in.
// `inside`: number of an object -> the objects that were ever put into it.
const canSee = (node, inside, isOne) => {
  const found = new Set(givenTo(node).filter((v) => v instanceof Ref));
  for (const v of found) {
    if (isOne(v)) return true;
    for (const inner of inside.get(v.id) ?? []) found.add(inner);
  }
  return false;
};
const isMaking = ({ name }) => name === 'fresh';
const hasFailed = ({ name, args: [read] }) => name === TRIED && /^(cell|global)$/.test(read.op); // `null[x]`
const base = (node) => countedFrom(node).node;
// The place in a list that an address was read from, if where it lies there was calculated: an interpreter that has its
// calls in one list of its own keeps a position for each of them, such as `memory[frame + 4]`. Otherwise null.
// `moving` is FRESH if each call gets new memory: `memory = []; memory[4] = address`. Then the entry is always the
// same.
const FRESH = 'fresh';
const positionOf = (address, moving) => {
  const { node } = countedFrom(address, { isHere: true });
  if (node.op !== 'cell' || !isKept(...node.args)) return null;
  return moving === FRESH || (isIndex(node.args[1].v) && node.args[1].op !== 'const') ? node : null;
};
const HALF = 0.5;
/** What a memory began with: a constant of the interpreter's code, or what that calculated, such as a counter. */
export const OWN = 'own';
export const WORKED_OUT = 'worked out';
const places = noteBook(); // Of a bytecode, its place as a text
const place = (f, i) => {
  const known = places.get(i);
  if (known) return known;
  const text = `${f.code.number}:${i.offset}`;
  places.set(i, text);
  return text;
};
// The name of a register in the formulas, `f12.r3`. Each is asked for millions of times.
const registers = new Map(); // Name -> by the number of the function
const registerName = (code, name) => {
  let names = registers.get(name);
  if (!names) registers.set(name, (names = new Map()));
  let full = names.get(code);
  if (!full) names.set(code, (full = `f${code}.${name}`));
  return full;
};
// A variable of the interpreter whatever its scope is called: what the first pass finds holds for the second.
const variableOf = ({ op, code, name, args }) => {
  if (op === 'reg') return registerName(code, name);
  return op === 'cell' && isScope(args[0].v) ? `${args[0].v.id}.${args[1].v}` : null;
};
const isRegister = (place) => /^f\d+\.\w+$/.test(place);
// `Math.abs` and `stack.push` are known by their name, wherever they wait until they are called.
const isNamed = ({ op, args }) => op === 'cell' && args[1].op === 'const' && typeof args[1].v === 'string';
// A handler has a number, or a name that is no word in the code but was read or put together, such as `'m' + n`.
const isPicked = (key) => isNumber(key.v) || (typeof key.v === 'string' && key.op !== 'const');
// What picked the object that a handler was taken out of, such as `handlers[n].run`, also when the object went through
// other variables on the way. Otherwise null.
const pickerOf = (object) => {
  for (let node = object; node?.op === 'cell'; node = node.from) if (isPicked(node.args[1])) return node.args[1];
  return null;
};
// What picked a text that becomes code out of a list of texts, also when it was put together with others:
// `eval ('(' + T[C[p++]] + ')')`. Null for a text that no number out of memory picked.
const pickerOfText = (texts) => {
  const [todo, seen] = [[...texts], new Set()];
  while (todo.length && seen.size < MOST_PIECES) {
    const node = todo.pop();
    if (!node || seen.has(node)) continue;
    seen.add(node);
    if (node.op !== 'cell') {
      todo.push(...node.args);
      continue;
    }
    // A letter of a text is no handler: a program can lie in a text too.
    if (!isText(node.v) || isText(node.args[0].v)) continue;
    const picker = pickerOf(node) ?? pickerOf(node.args[0]);
    if (picker && memoryReads(picker).length) return picker;
    if (node.from) todo.push(node.from);
  }
  return null;
};
const MOST_MADE = 10_000; // Objects of which is kept who made them
const MOST_LISTS = 100; // Lists of one function that are looked at when a program begins in it
const MOST_LOOKS = 500_000; // Entries of lists that built-in functions got as a whole, in one run
const MOST_PIECES = 100; // Of a text that becomes code

// Tells of every moment at which a number read from memory picks code. Four kinds: a function out of a table, a switch
// with a jump table, a comparison with a constant, of which only the first for each number counts, and a text out of a
// list that becomes code at once.
export class Selections {
  #claimed = new Set();
  #frame; // Which function runs, and which bytecode of it
  #instruction;
  // `isWanted`: whether a choice is asked for now. What it was made of takes long to find in a deep formula.
  constructor(tell, isWanted = () => true) {
    this.tell = tell;
    this.isWanted = isWanted;
  }
  eyes() {
    return {
      at: (_, f, i) => {
        this.#frame = f;
        this.#instruction = i;
      },
      load: (node, object, key) => {
        const { code } = this.#frame;
        node.by ??= { script: code.script, start: code.start, offset: this.#instruction.offset };
        if (!isCode(node.v) || node.v.what === 'native') return;
        const picker = isPicked(key) ? key : pickerOf(object);
        if (picker) this.#offer('table', picker, picker === key ? object.v : null);
      },
      // A Map of handlers.
      call: ({ name, v, args }) => {
        if (name === 'get' && args.length === 2 && isCode(v) && v.what !== 'native' && isPicked(args[1]))
          this.#offer('table', args[1], args[0].v);
      },
      pick: (node) => this.#offer('switch', node),
      makesCode: (texts) => {
        const picker = pickerOfText(texts);
        if (picker) this.#offer('text', picker);
      },
      branch: (node) => {
        if (!['===', '==', '<', '>', '<=', '>='].includes(node.op)) return;
        const [a, b] = node.args;
        const [value, limit] = b.op === 'const' ? [a, b] : [b, a];
        // V8 first checks whether a number fits a jump table at all.
        if (limit.op === 'const' && isNumber(limit.v) && Math.abs(limit.v) < 2 ** 30 - 1 && isNumber(value.v))
          this.#offer('compare', value);
      },
    };
  }
  // `table`: the list that the function comes from
  #offer(kind, value, table = null) {
    if (!this.isWanted()) return;
    const reads = memoryReads(value);
    if (!reads.length) return;
    // Of a chain of comparisons with one number only the first counts. It is the number itself that was compared
    // before, not something on the way to it: `while (p >= 0)` compares the address of the next one.
    const [{ node }] = reads;
    if (kind === 'compare' && this.#claimed.has(node.serial)) return;
    if (kind === 'compare') this.#claimed.add(node.serial);
    this.tell(kind, value, reads, this.#frame, this.#instruction, table);
  }
}

// What is only a disguise for constants does not show in the formulas. `plain`: functions that decode texts are kept.
// Gives how far the trace can be read with it, in steps.
function settle(shadow, records, plain, most) {
  const { calls, definitions, lists, answers, own, isWhole, left } = decodersOf(records, most);
  Object.assign(shadow, { precise: true, own });
  if (!plain) Object.assign(shadow, { calls, definitions, lists, answers });
  return plain || isWhole ? Infinity : left;
}

/**
 * Which of the functions that run is the interpreter: the outermost one that stands in one of the loops `heads`, each
 * `function:offset of its first bytecode`. Before its loop and behind it, a function can call the same interpreter once
 * more, and that one is no part of it. The first instruction can be read before any loop, then it is the innermost one
 * that has a loop. -1 if there is none.
 */
export function interpreterAmong(frames, heads, isInner = false) {
  const has = ({ code }) => [...heads].some((h) => h.startsWith(`${code.number}:`));
  const at = isInner ? frames.findLastIndex((f) => isInLoop(f, heads)) : frames.findIndex((f) => isInLoop(f, heads));
  return at >= 0 ? at : frames.findLastIndex(has);
}
function isInLoop({ code, last }, heads) {
  if (!last) return [...heads].some((h) => h.startsWith(`${code.number}:`)); // The trace begins in the middle of it
  return [...endsOf(code)].some(
    ([head, end]) => head <= last.offset && last.offset <= end && heads.has(`${code.number}:${head}`),
  );
}
const loops = new WeakMap(); // Function -> Map: first bytecode of a loop -> the last one that goes back there
function endsOf(code) {
  if (loops.has(code)) return loops.get(code);
  const ends = new Map();
  for (const { offset, name, operands } of code.at.values()) if (name === 'JumpLoop') ends.set(operands.at(-1), offset);
  loops.set(code, ends);
  return ends;
}

// Each handler can pick the next one by itself, `return H[C[p++]]`. Then no place sees more than a part of the program.
// One that picks most of the time is the dispatcher alone: the others are then something that its instructions do.
const isShared = ({ places, count }, sites) =>
  places.size > 1 && [...places].every((site) => sites.get(site).count < count * HALF);

const endings = new WeakMap(); // Records -> where the search ended early
const unseen = new WeakMap(); // Records -> functions that ran without being watched, as src/shadow.js counts them
export const unwatchedIn = (records) => unseen.get(records);
/** Words for why a part of the trace was not looked through for a dispatcher, or nothing. */
export const searchEnded = (records) => endings.get(records);
// Records -> the step at which somebody stopped it. Nothing reads on behind that: what came before is worked out.
const stops = new WeakMap();
const lastStep = (records) => stops.get(records) ?? Infinity;
// Reads a trace up to `most` or the end that src/limit.js finds, and gives words for the latter, or nothing.
function readUntil(records, shadow, read, limits) {
  const ended = untilLimit(() => shadow.where, read, limits);
  unseen.set(records, shadow.unwatched);
  if (ended && wasStopped()) stops.set(records, Math.max(0, shadow.steps - shadow.skipped - 1));
  return ended;
}

// { site, places, kind, path, heads, count, opcodes } of a dispatcher, or null. `places`: all sites that pick for it.
// `which`: 1 is the most used one. `others` are the rest, the most used first. `fetch`: { start, offset } of the
// bytecode that reads the program, if a person knows it. `limits` as in src/limit.js.
// core/src/walk/dispatch.rs does the same, and is asked first. The search in here is only the way back.
export function findDispatch(records, { limits, ...options } = {}) {
  endings.delete(records);
  const found = limits ? null : dispatchFrom(records, decodersOf(records, options.most), options);
  if (!found) return dispatchInJavaScript(records, { limits, ...options });
  const { dispatch, unwatched, ended, until } = found;
  unseen.set(records, unwatched);
  if (ended) endings.set(records, `${ended}. ${REST}`);
  if (ended && wasStopped()) stops.set(records, until);
  return dispatch;
}
/** The same search without the core. */
export function dispatchInJavaScript(records, { which = 1, limits, ...options } = {}) {
  // The last instruction can read the number of the next one before the loop begins again. Then only a second look
  // finds it, which forgets nothing between two choices.
  for (const isKept of [false, true]) {
    const look = (n) => {
      const far = { shadow: null };
      let found = null;
      const search = () => (found = dispatchIn(records, { ...options, which: n, isKept, far }));
      const ended = untilLimit(() => far.shadow?.where ?? 'its beginning', search, limits);
      if (ended) endings.set(records, ended);
      return found;
    };
    begins(`dispatcher, ${isKept ? 'second' : 'first'} look, in JavaScript`);
    const found = look(1);
    if (found) return which === 1 ? found : look(which);
    if (wasStopped()) break;
  }
  return null;
}
// `memories`: lists that remember what was decoded from the program, see the end of the first look.
function dispatchIn(records, { most = Infinity, which, plain, fetch, isKept, far, memories }) {
  if (plain === undefined) {
    // First without what decodes texts, which looks like an interpreter and runs far more often.
    const { numbers, lists } = decodersOf(records, most);
    const found =
      numbers.size || lists.size ? dispatchIn(records, { most, which, fetch, isKept, far, plain: false }) : null;
    return found ?? dispatchIn(records, { most, which, fetch, isKept, far, plain: true });
  }
  const sites = new Map();
  const hits = new Map(); // Beginning of a loop -> the last time it was passed
  const changed = new Map(); // Place in memory -> the last time something was written there
  let time = 0;
  let idle = 0; // Rounds of loops since the last choice
  const tables = new Map(); // Number of a list of functions -> all places that take one out of it, as if they were one
  const selections = new Selections((kind, value, reads, f, i, table) => {
    const site = `${kind}:${place(f, i)}`;
    ++time;
    if (!memories) for (const cell of finding.picked(reads.map(({ node }) => node.args[1]))) changed.delete(cell);
    count(sites, site, { kind, site, f }, value, reads);
    if (table instanceof Ref) count(tables, table.id, { kind, site, f }, value, reads);
    if (isKept) shadow.cut();
    idle = 0;
  });
  const finding = new Memories();
  const count = (all, key, { kind, site, f }, value, reads) => {
    let s = all.get(key);
    if (!s)
      all.set(
        key,
        (s = {
          site,
          places: new Set(),
          kind,
          code: f.code.number,
          count: 0,
          opcodes: new Set(),
          paths: new Map(),
          fetches: new Map(),
          lists: new Set(), // Those that its numbers were read from
          rewritten: new Map(), // Path -> how often what is read there had been written since the last selection
          heads: null,
          passed: new Map(), // The same as `heads`, but each set of them that was passed between two selections
          last: 0,
        }),
      );
    s.count++;
    s.places.add(site);
    s.opcodes.add(value.v);
    for (const { node, path } of reads) {
      if (!s.paths.has(path)) s.paths.set(path, new Set());
      s.paths.get(path).add(node.args[1].v);
      s.fetches.set(path, node.by);
      for (const id of listsOf(node)) s.lists.add(id);
      if (changed.get(node.cell) > s.last) s.rewritten.set(path, (s.rewritten.get(path) ?? 0) + 1);
    }
    const passed = [...hits].filter(([, at]) => at > s.last).map(([head]) => head);
    if (s.count > 1) s.heads = new Set(s.heads ? passed.filter((h) => s.heads.has(h)) : passed);
    if (s.count > 1 && s.passed.size < MOST_PASSED) s.passed.set(passed.sort().join(), passed);
    s.last = time;
  };
  const shadow = new Shadow(records, {
    ...selections.eyes(),
    isProgram: () => true, // Which one it is shows only at the end
    isMemory: ({ id }) => !memories || memories.notes.has(id),
    write: (cell, node, object, key) => {
      if (!memories && !shadow.isInLiteral) finding.write(cell, object, key, node);
      if (!memories?.lists.has(object.v?.id)) changed.set(cell, ++time);
    },
    head: (f, offset) => {
      hits.set(`${f.code.number}:${offset}`, ++time);
      if (!isKept) shadow.cutRound();
      else if (++idle % IDLE === 0) shadow.cut();
    },
  });
  const known = settle(shadow, records, plain, most);
  if (memories) shadow.remembered = new Remembered(memories.lists);
  far.shadow = shadow;
  // What was seen until then can be enough to know the place.
  const ended = readUntil(records, shadow, () => shadow.run(stepsOf(records), Math.min(most, known)));
  if (ended) endings.set(records, ended);
  // Some numbers came out of the program, and others out of a list that remembers what was decoded from it.
  if (!memories && !ended) {
    const all = [...sites.values()].map((s) => finding.among(s.lists)).filter(Boolean);
    const [lists, notes] = ['lists', 'notes'].map((name) => new Set(all.flatMap((m) => [...m[name]])));
    if (lists.size) return dispatchIn(records, { most, which, plain, fetch, isKept, far, memories: { lists, notes } });
  }
  const isTagged = (by) => fetch && by?.start === fetch.start && by.offset === fetch.offset;
  const found = [];
  for (const s of [...sites.values(), ...[...tables.values()].filter((t) => isShared(t, sites))]) {
    if (s.count < 6 || s.opcodes.size < 3) continue;
    // The program is what is read at many addresses. In TABLE[program[pc]] both are, and the inner one is meant. A
    // program is only read: what changes between two selections is a position, one for each open call.
    const isRead = ([path]) => (s.rewritten.get(path) ?? 0) < s.count / 2;
    const moving = [...s.paths].filter(([, keys]) => keys.size > 2).filter(isRead);
    if (!moving.length) continue;
    const tagged = moving.find(([path]) => isTagged(s.fetches.get(path)));
    if (fetch && !tagged) continue;
    s.path = (tagged ?? moving.sort((a, b) => b[0].length - a[0].length)[0])[0];
    s.fetch = s.fetches.get(s.path); // The bytecode that reads the program
    s.isKept = isKept;
    if (memories) s.memories = memories;
    if (s.places.size > 1) s.site += `+${s.places.size - 1}`;
    found.push(s);
  }
  // A VM can make each handler right before it takes it out of its table. The table says more: which function it is.
  const isOfText = ({ kind }) => Number(kind === 'text');
  found.sort((a, b) => b.count - a.count || isOfText(a) - isOfText(b) || b.opcodes.size - a.opcodes.size);
  const chosen = found[which - 1];
  return chosen ? { ...chosen, plain, others: found.filter((s) => s !== chosen) } : null;
}

const MOST_PASSED = 200;
const IDLE = 1000; // Rounds without a choice, after which the second look forgets as well, or it would keep all

// A loop can run a few instructions a call and go on at the next call: `while (!done) some(3)`. All calls are one run
// then, and the loop around them belongs to the interpreter. Gives the dispatcher with that loop among its heads, or
// null if nothing goes on like this. `runs` are those of the first look.
export function withLoopAround(dispatch, runs) {
  const around = new Set();
  for (const [caller, those] of Map.groupBy(runs, (run) => run.caller)) {
    if (caller === undefined || those.length < 2) continue;
    const [, ...later] = those;
    if (!later.every((run) => run.goesOn)) return null;
    const [heads, ...more] = later.map((run) => new Set(run.goesOn));
    for (const head of more.reduce((a, b) => a.intersection(b), heads)) around.add(head);
  }
  if (!around.size) return null;
  // Where the inner loop is left before it begins again, only one of the two is passed between two instructions.
  const inside = [...(dispatch.passed?.values() ?? [])].filter((heads) => !heads.some((h) => around.has(h)));
  const inner = inside.length ? inside.reduce((a, b) => a.filter((h) => b.includes(h))) : [];
  return { ...dispatch, isPausing: true, heads: new Set([...dispatch.heads, ...inner, ...around]) };
}

// Gives scopes and objects names that stay the same when an interpreter runs again with new ones: two that are first
// used at the same place
// of the code, the second after the last use of the first, share a name. Needs one pass to see the uses and gives
// names in the next.
const NO_RUNS = new Set();
export class Names {
  #uses = new Map(); // Object -> { site, first, last, runs }
  #names = new Map();
  #given; // Place of the code and a number -> name, for every name ever given. Shared by recordings of the same VM.
  #time = 0;
  constructor(given = new Map()) {
    this.#given = given;
  }
  // It is met by the bytecode `i` of `f`, by an instruction of `run` or on the way to it.
  see(v, f, i, run, isInside) {
    let use = this.#uses.get(v.id);
    this.#time++;
    if (!use) {
      const now = this.#time;
      use = { v, site: place(f, i), first: now, last: now, runs: new Set(), ahead: new Set() };
      this.#uses.set(v.id, use);
    }
    // A function that is written with the values of its variables does not need their scope any more.
    if (f.within === undefined) use.last = this.#time;
    else (use.later ??= new Map()).set(f.within, this.#time);
    (isInside ? use.runs : use.ahead).add(run);
  }
  /** The runs whose instructions use it. */
  runsOf(v) {
    return this.#uses.get(v.id)?.runs ?? NO_RUNS;
  }
  /** `isApart(n)`: whether the function with this number has the values of its variables from src/made-functions.js. */
  settle(isApart) {
    for (const use of this.#uses.values())
      for (const [n, time] of use.later ?? []) if (!isApart(n)) use.last = Math.max(use.last, time);
    // Place of the code -> the names given there, with the last use in each run. An interpreter that starts itself
    // again has two of everything at the same time; they may share a name as long as no run uses both.
    const ends = new Map();
    for (const { v, site, first, last, runs: used, ahead } of this.#uses.values()) {
      // What was made ready before another run began does not belong to that one.
      const runs = used.size ? used : ahead;
      if (!ends.has(site)) ends.set(site, []);
      const those = ends.get(site);
      let free = those.find((e) => [...runs].every((r) => !(e.last.get(r) >= first)));
      if (!free) {
        free = { name: this.#name(`${site}#${those.length}`, isScope(v) ? 's' : 'o'), last: new Map() };
        those.push(free);
      }
      for (const r of runs) free.last.set(r, last);
      this.#names.set(v.id, free.name);
    }
  }
  #name(key, letter) {
    if (!this.#given.has(key)) this.#given.set(key, `${letter}${this.#given.size}`);
    return this.#given.get(key);
  }
  get given() {
    return this.#given;
  }
  of(v) {
    return this.#names.get(v.id) ?? `${v.what}:${v.about}`;
  }
}

// Which functions carry out instructions. A list of handlers can hold the registers of the program as well, and these
// hold functions too, such as `text.charCodeAt`. A handler is one that was picked, or that was there before any
// instruction wrote to its place. In a list that gets nothing but functions, all of them are handlers.
export class Handlers {
  #all = new Set(); // Numbers of the functions
  #picked = new Set(); // Those of them that a selection took
  #written = new Set(); // Places that instructions wrote to
  #mixed = new Set(); // Numbers of the lists that got anything else
  add(v) {
    this.#all.add(v.id);
    this.#picked.add(v.id);
  }
  // An instruction can hand its work to the handler of another one, `handlers[104](memory)`.
  wasPicked(v) {
    return this.#picked.has(v?.id);
  }
  // What was written in this stretch is no read of a place, but the calculation that was written there.
  found({ op, cell, v, args: [object] }) {
    if (op !== 'cell' || !isCode(v) || v.what === 'native') return;
    if (object.v instanceof Ref && !this.#written.has(cell)) this.#all.add(v.id);
  }
  wrote(cell, v, { v: { id } }) {
    this.#written.add(cell);
    if (!isCode(v)) this.#mixed.add(Number(id));
  }
  has(table, v) {
    return isCode(v) && (this.#all.has(v.id) || !this.#mixed.has(table.id));
  }
}

// One stretch between two cuts while it runs.
class Stretch {
  path = [];
  conditions = [];
  writes = new Map(); // Place -> { to: formula parts, node }
  ends = new ListEnds(); // What it puts at the end of a list and takes away again
  meetings = []; // Reads of a list that was written before in this stretch: did they read what was written?
  calls = [];
  looks = []; // Calls without effects that were given a list or an object: { node, since }
  asSteps = new Set(); // Those that count as calls all the same, see lookedAt()
  asFirst = new Set(); // Those of them that saw everything as it was when the stretch began
  seen = []; // What such a call saw in a place that was written again behind it: [place, write]
  makes = []; // Functions that were put into the list of handlers
  aside = []; // What functions of others wrote: [place, value, whether the code says it and nothing else was asked]
  shortest = new Map(); // Number of a list -> how long it was when it was shortest, if anything took entries off
  changed = null; // Object that a built-in function changed -> all that happened to it from then on
  unnamed = new Set(); // Objects that it wrote to under a name that nobody knows, see putUnnamed()
  known = new Map(); // What functions gave whose result depends on nothing else, by their formula
  reads = new Map(); // What was in the places that were read
  asked = new Map(); // Number of a list that something was read from -> how long it was then
  shifted = new Map(); // Lists that a call wrote into -> the last such call
  // What was read behind such a call or looked at in front of one: { node, since, at, written, isAsked }.
  // `written`: the targets written until then. isAsked: it is a step also if only a question needs it.
  late = [];
  parents = []; // Runs of another program that a call in it began, see src/guests.js
  moves = new Set(); // These calls
  began = null; // The same for lists that a built-in function got, before it moved what lies in them
  moved = null; // What it put into the program counter last
  constructor(at, here, sameAs = new Map()) {
    this.at = at; // 'start', or the beginning of a loop inside the handler
    this.here = here; // The program counter when this began, for loops
    this.sameAs = sameAs; // Register -> the variable of the interpreter whose object it holds, see steadyOf()
  }
}

// Goes through the recording twice: which variable is the program counter shows only after some steps, but the first
// step needs it too.
// `like` is another recording of the same VM that is lifted already: functions and variables get the names they have
// there, so that what was explained there can be tried here.
// Steps behind the first `formulas` ones have no formulas, only what they wrote: `states` holds that for every step.
// Unless it is given, all have them for as long as there is enough memory.
// `part`: { state, steps } reads only so many steps, from what StepCheck.stateAt() gave. A long trace does not fit into
// the memory as a whole. What decodes texts is not known then.
// `parts`: the same for many, [{ state, end }] in their order, where `end` is a place in the bytes. The first of them
// is the beginning of the trace, see StepCheck.beginning. What the script gave in the end is not known then either.
// Null if the parts cannot tell what the whole trace would, see src/possible-flows.js and src/input-walk.js. With
// `evenUnsure` it is told all the same.
// `limits` as in src/limit.js. Where they end it, what ran until then is lifted, and `ended` says so. Throws TooMuch
// when that is not even one instruction.
export function lift(records, { limits, ...options } = {}) {
  let lifted;
  try {
    lifted = liftWith(records, options, limits);
  } catch (e) {
    if (!(e instanceof RangeError)) throw e;
    throw new TooMuch(`Too much to follow: ${e.message}`, { cause: e });
  }
  if (lifted?.ended && !lifted.steps.length) throw new TooMuch(lifted.ended);
  return lifted;
}
function liftWith(
  records,
  {
    like,
    dispatch = like?.dispatch ?? findDispatch(records),
    most = Infinity,
    evenUnsure,
    formulas = Infinity,
    position,
    part,
    parts,
  },
  limits,
) {
  if (!dispatch && endings.has(records)) throw new TooMuch(endings.get(records));
  if (!dispatch) return null;
  registers.clear(); // The functions of another recording have the same numbers
  const codes = like?.codes;
  const versions = new Map([...(like?.versions ?? [])].map(([opcode, list]) => [opcode, [...list]]));
  const look = () => {
    const looking = {
      names: new Names(like?.names),
      first: true,
      counters: [],
      codes,
      versions: new Map(),
      handlers: new Handlers(),
      chosen: new Set(), // Variables that an instruction put a function into, see variableOf()
      limits,
      literals: new CodeLiterals(),
      ran: new Set(), // Functions that were called, by the place of their code
      withInput: new Set(),
      accesses: new Set(),
      copies: new ScopeCopies(),
      functions: new MadeFunctions(records),
    };
    begins('lift, pass 1 of 2');
    return { looking, seen: cut(records, dispatch, { ...looking, part, parts }, most) };
  };
  let { looking, seen } = look();
  const wider = withLoopAround(dispatch, seen.runs);
  if (wider) {
    dispatch = wider;
    ({ looking, seen } = look());
  }
  const { names, handlers, chosen, literals, ran, withInput, accesses, copies, functions } = looking;
  const { runs, position: found, unproven, incoming, rewritten, eachStep, flows, before } = seen;
  copies.settle();
  functions.settle(({ script, start }) => copies.isCopied(`${script}:${start}`));
  names.settle((n) => functions.asked.has(n));
  // A dispatcher that was found by what it does has its position in a place that is known.
  if (found) position ??= placeName(found, names);
  const votes = runs.map((r) => countOf(r.counters.map(({ node }) => placeName(node, names))));
  const total = countOf([]);
  for (const [name, n] of votes.flatMap((v) => [...v])) total.set(name, (total.get(name) ?? 0) + n);
  // A short run says little, so among its own candidates the one that all runs prefer is taken.
  const counters = votes.map((v) => position ?? [...v.keys()].sort((a, b) => total.get(b) - total.get(a))[0]);
  // How many places of the program one step of the counter is: 4 for `C[p * 4]`.
  const factors = runs.map((r, n) => {
    const own = r.counters.filter(({ node }) => placeName(node, names) === counters[n]);
    const [most] = [...countOf((own.length ? own : r.counters).map(({ by }) => by))].sort(([, a], [, b]) => b - a);
    return most?.[0] ?? 1;
  });
  for (const r of runs) r.counters = []; // Each of them holds all that it was calculated from
  // After a jump the address comes out of the program or off a stack, so it counts only if it lies in the list always.
  const isMoving = ({ positions, fetches, program }) => {
    const lists = Map.groupBy(positions.keys(), (cell) => cell.split('.')[0]);
    const count = (cells) => cells.reduce((sum, cell) => sum + positions.get(cell), 0);
    return [...lists].some(
      ([id, cells]) => id !== `${program}` && cells.length > 1 && count(cells) >= fetches * ALWAYS,
    );
  };
  // The same entry of several objects, and no other place is read for it.
  const isFresh = ({ homes, fetches }) => {
    const entries = Map.groupBy(homes.keys(), (cell) => cell.slice(cell.indexOf('.')));
    const count = (cells) => cells.reduce((sum, cell) => sum + homes.get(cell), 0);
    return [...entries.values()].some((cells) => cells.length > 1 && count(cells) >= fetches * ALWAYS);
  };
  const moving = !position && (runs.some(isMoving) || (runs.some(isFresh) && FRESH));
  // The interpreter started itself again, each time with a position in memory of its own.
  const homeOf = ({ homes: [...cells], fetches }) =>
    cells.length === 1 && cells[0][1] >= fetches * ALWAYS ? cells[0][0] : null;
  const inner = runs.filter((r) => r.parent);
  const isApart = inner.length > 0 && inner.every((r) => homeOf(r) && homeOf(r) !== homeOf(runs[r.parent.run]));
  // An address is a number of the program, whatever the interpreter was called with.
  const texts = new Set(
    [...unproven.sites]
      .filter(([, nodes]) => [...nodes.values()].some((node) => !counters.includes(placeName(node, names))))
      .map(([site]) => site),
  );
  // Of an input in the program each value is a way of its own, and those between the parts nobody read.
  const isSure = () =>
    !incoming.sites.size && !flows.input.reached().length && flows.counts.reached().every((site) => texts.has(site));
  // Then every step is asked, with plain values.
  const isProven = () => {
    const { doubt, choices, counters: those } = parts.inputsOf(runs);
    return !incoming.sites.size && !doubt && !choices.size && [...those.keys()].every((site) => texts.has(site));
  };
  if (parts && !evenUnsure && !isSure() && !isProven()) return null;
  begins('lift, pass 2 of 2');
  // Not further than the first pass came, which knows nothing of what is behind it.
  most = Math.min(most, seen.ended ? seen.read : Infinity);
  const lifted = cut(
    records,
    dispatch,
    {
      names,
      texts,
      rewriting: incoming.sites,
      withInput,
      accesses,
      copies,
      functions,
      before,
      rewritten,
      eachStep,
      counters,
      factors,
      codes,
      versions,
      formulas,
      handlers,
      moving,
      isApart,
      part,
      parts,
      chosen,
      limits,
      literals,
      ran,
    },
    most,
  );
  return { ...lifted, ended: lifted.ended ?? seen.ended ?? (stops.has(records) ? endings.get(records) : undefined) };
}
const countOf = (list) => {
  const counts = new Map();
  for (const x of list) if (x) counts.set(x, (counts.get(x) ?? 0) + 1);
  return counts;
};
// Programs that write over their own instructions while they run. What was read there ahead of time is then not what
// stands there now.
export class Rewritten {
  #lists = new Map(); // Number of a list -> { from, to, puts }: where instructions began, and what was written
  #of(id) {
    if (!this.#lists.has(id)) this.#lists.set(id, { from: Infinity, to: -Infinity, puts: new Set() });
    return this.#lists.get(id);
  }
  begins(id, address) {
    const its = this.#of(id);
    [its.from, its.to] = [Math.min(its.from, address), Math.max(its.to, address)];
  }
  put(id, address) {
    this.#of(id).puts.add(address);
  }
  wasPut(id, address) {
    return this.#of(id).puts.has(address);
  }
  // The operands of the last instruction lie behind where it begins.
  has(id) {
    const { from, to, puts } = this.#of(id);
    return [...puts].some((address) => address >= from && address <= to + MOST_OPERANDS);
  }
}
const MOST_OPERANDS = 16;
// The places that get something new with every instruction: they belong to how the interpreter reads its program. A
// register, a stack or an accumulator does not.
export class EachStep {
  #counts = new Map(); // Place -> { n, last }: in how many steps it was written, and the last one
  #most = 1;
  wrote(place, step) {
    this.#most = Math.max(this.#most, step);
    const known = this.#counts.get(place) ?? { n: 0, last: -1 };
    if (known.last !== step) this.#counts.set(place, { n: known.n + 1, last: step });
  }
  // Registers that a loop inside of an instruction writes from one round to the next: `s = s.up`.
  #inLoops = new Set();
  #rounds = new Map(); // Head of a loop -> what was written since it was there last
  begins() {
    this.#rounds.clear();
  }
  // Another round of the loop at `head`, or its first one. `written`: places since the last time that a loop was cut.
  goesRound(head, written) {
    for (const since of this.#rounds.values()) for (const place of written) since.add(place);
    for (const place of this.#rounds.get(head) ?? []) this.#inLoops.add(place);
    this.#rounds.set(head, new Set());
  }
  changesInLoops(register) {
    return this.#inLoops.has(register);
  }
  wasWritten(place) {
    return this.#counts.has(place);
  }
  has(place) {
    return this.#counts.get(place)?.n >= this.#most * ALWAYS - 1; // The last one can end before it
  }
}
function cut(records, dispatch, about, most) {
  const {
    limits,
    names,
    first,
    counters,
    factors = [],
    codes: like,
    versions,
    formulas: wanted = 0,
    handlers,
    moving,
    isApart,
    part,
    parts,
    chosen,
    literals,
    ran,
    texts = new Set(),
    rewriting = new Set(),
    copies,
    functions,
    withInput = new Set(), // Places in the code where `at` got a position that an input is in
    accesses, // Those where a name of the program led to one of its getters or setters
    before: setUp, // What was set up before the first run, from the first pass
    rewritten = new Rewritten(),
    eachStep = new EachStep(),
  } = about;
  const { memories } = dispatch;
  let formulas = wanted;
  const steps = [];
  const states = first ? null : new States();
  let shared = new Map(); // Text of a formula -> the one that all steps with it use
  const intern = (f) => {
    if (!f) return f;
    const key = JSON.stringify(f);
    if (!shared.has(key)) shared.set(key, f);
    return shared.get(key);
  };
  const runs = [];
  const made = []; // Handlers that were made while the VM ran
  const evaluated = new Set(); // Texts that became code
  const [added, joined] = [new Set(), new Set()]; // Opcodes by what their sums of unproven parts gave
  let table = null; // The list that the last handler came from
  const tables = new Set(); // The numbers of all of them
  const rewrittenBy = new Set(); // Methods that wrote something into the program that came in, and nobody knows what
  const strangers = new Set(); // Calls of functions that are no part of the VM, by their place in the trace
  const unfollowed = new Set(); // Methods that changed one of them while the VM ran, and nobody knows how
  let run = null;
  let step = null;
  let stretch = null;
  let running = null; // The function that runs now
  let bytecode = null; // What it runs
  let opcodeNode = null;
  let handler = null; // The function that the last selection picked
  let ended = null; // The last run that is over
  let sinceEnd = null; // What the function that started it did since then, only in the first look
  let counter; // The address that the program counter stands for now
  let keyed = null; // What the address of this instruction was counted from
  let written = null; // What the program counter got last
  let upcoming; // The same for a run that has not begun yet
  let total = 0; // Steps so far
  let hasFormulas = true; // This one, or it is the first pass, which has to look at what formulas would hold
  let leaving = null; // The function that a call led to, out of the VM
  let through = null; // The built-in function that called it, `apply` or `call`, and which argument of that it was
  // What got a value outside of any run -> its node: variables, and cells like `12.3` with an object of the browser.
  let outside = new ValuesBefore();
  const passedOn = noteBook(); // Values that a function was called with, and what was calculated from them
  const copied = new CopiedLists();
  const began = new Map(); // Cell that got its first value beside the VM -> OWN, WORKED_OUT or null
  const workedOut = new Map(); // Variable in a scope -> whether it holds what the code calculated from no argument
  const listed = new Set(); // Objects that were put into a list, before the VM began as well
  const inside = new Map(); // Number of an object -> the objects that were ever put into it
  const putInside = ({ id }, v) => {
    if (!inside.has(id)) inside.set(id, new Set());
    inside.get(id).add(v);
  };
  let inputs = new GivenValues();
  const partOf = new Map(); // Number of a list that is a piece of a program -> the number of that
  // `node`: the read or write of the object, which tells it of a piece from which no instruction came yet.
  const isProgram = (object, node) => {
    if (!run) return false;
    if (!(object instanceof Ref)) return typeof object === 'string' && object === run.program;
    return [object.id, partOf.get(object.id)].includes(run.program) || (!!node && unitAt(node).program === run.program);
  };
  const unproven = new UnprovenNumbers(isProgram);
  const incoming = new FromInput(isProgram);
  const before = first ? new BeforeRun(incoming, () => shadow?.frames ?? open) : setUp;
  const flowsOf = (isCount) => new PossibleFlows(isProgram, { isCount, isUnwritten: parts.isUnwritten });
  const flows = first && parts && { counts: flowsOf(true), input: flowsOf(false) };
  const bothFlows = flows ? Object.values(flows) : [];
  // Those that hold what the code itself says: `var bits = 0`, and not what was given.
  const isSaid = (node) => inputs.isSaid(node);
  // Objects that something was put into which another input or visit changes, before any instruction ran
  const unsaid = new Set();
  const isUnsaid = ({ v }) => v instanceof Ref && unsaid.has(v.id);
  const placesOf = (isIt) =>
    new Set([...outside].filter(([, node]) => isIt(node) && !inputs.isOpen(node)).map(([name]) => name));
  // The position moves to another place in the list: this instruction called a function of the program, or left one.
  // A call leaves the address behind it in the place of the caller.
  const moveTo = (position) => {
    const name = position && placeName(position, names);
    if (!name || name === run.pc) return null;
    const back = run.calls.findIndex((c) => c.name === name);
    if (back >= 0) run.calls.length = back;
    else run.calls.push({ name: run.pc, ...run.position });
    return { name, left: back >= 0 ? null : run.calls.at(-1) };
  };
  const stand = (position) => {
    if (!position) return;
    isAsRead = true;
    run.position = { cell: position.cell, target: position.args.map((a) => intern(formula(a, null))) };
    isAsRead = false;
  };
  const pieces = new Map(); // Where pieces of a program come from -> the program
  // Asked for every part of every formula, and a node never changes, so each is worked out once.
  const units = noteBook();
  const nameOf = (node) => placeName(node, names);
  const unitAt = (node) => {
    const known = units.get(node);
    if (known) return known;
    const unit = unitOf(node, pieces);
    units.set(node, unit);
    return unit;
  };
  let kept = new KeptFormulas({ nameOf, unitAt, rewritten });
  const between = new WeakMap(); // Run -> the functions from where the VM was left up to the loop of this run
  let open = []; // The calls that still ran at the end
  const waiting = []; // Runs that stand still because one of their instructions started the interpreter again
  const held = new Map(); // Place in a list -> the last number in it, for runs whose position moves in a list
  const putElsewhere = (node) => {
    if (!first) kept.wasPut(node, total);
  };
  const puts = (place, node) => {
    if (first && step) eachStep.wrote(place, total);
    else if (!first && !eachStep.has(place)) putElsewhere(node);
  };
  const counted = (name, node) => {
    const { v } = node;
    if (!isNumber(v)) return;
    if (name === (run && !away() ? run.pc : counters[runs.length])) written = node;
    if (moving && name?.endsWith(']')) held.set(name, v);
    if (run && !away()) {
      if (name === run.pc) [counter, stretch.moved] = [v * run.by, node];
    } else if (name === counters[runs.length]) upcoming = v * (factors[runs.length] ?? 1);
  };
  // An address, counted from the instruction, or in a loop from where the counter was when this round began.
  const address = (v, [own, inLoop]) => (stretch.here === undefined ? [own, v - step.pc] : [inLoop, v - stretch.here]);
  // Where the counter is when a stretch ends. `ip = -1` is no way from here to there: it is -1 wherever that was.
  // One that was kept in memory, `ip = handlers.pop()`, is what lay there.
  const standsAt = () => {
    const { moved } = stretch;
    if (moved?.op === 'const') return num(counter);
    return moved?.op === 'cell' && run.by === 1 && !stepsIn(moved)
      ? intern(formula(moved, null))
      : address(counter, ['pc', 'here']);
  };
  // What the program counter holds: the address itself, or a part of it if it counts whole instructions.
  const position = (v) => {
    const f = address(v * run.by, ['pc', 'here']);
    return run.by === 1 ? f : ['/', f, num(run.by)];
  };

  const globals = new Map(); // Number of an object -> its name, if the script found it by that name
  // Number of a built-in function -> { page, name, v }: the object that it was read from, such as `Object` or `JSON`.
  const homes = new Map();
  let page; // The global object
  const shadowEyes = {};
  let shadow = new Shadow(records, shadowEyes, like);
  joinCopies(shadow.codes, dispatch.code);
  shadow.texts = texts;
  if (part) shadow.precise = true;
  else settle(shadow, records, dispatch.plain);
  if (memories) shadow.remembered = new Remembered(memories.lists);

  // ---- Formulas
  // -----------------------------------------------------------------------------------------------------------------
  // The address of the next instruction. `C[p++]` makes a number of it first, which it is anyway, unless the program
  // is a list of texts.
  const goalOf = (next) => {
    const { address } = unitAt(next);
    return address.op === 'number' && isNumber(address.args[0].v) ? address.args[0] : address;
  };
  // An address that the instruction went to, or the position that it set for that. Otherwise null.
  const goneTo = (node, goal) => {
    if (goal.op === 'const' || relative(goal)) return null;
    if (node === goal) return ['to'];
    if (run.by === undefined || run.by === 1 || !isNumber(node.v)) return null;
    const [mine, its] = [countedFrom(node), countedFrom(goal)];
    if (mine.node !== its.node || its.node.op === 'const') return null;
    const to = (v) => (v === goal.v ? ['to'] : sum(['to'], num(v - goal.v)));
    if (mine.by === its.by) return to(node.v);
    return mine.by * run.by === its.by ? ['/', to(node.v * run.by), num(run.by)] : null;
  };
  // `next`: the read that fetched the next opcode, when the stretch ends with one.
  let size = 0;
  let together = 0; // Of all formulas of this stretch before this one
  const fixedLengths = new WeakSet(); // Reads of a length that is the same for every input, see src/list-ends.js
  const unclear = new WeakSet(); // Reads of what an instruction may have written itself, under a name nobody knows
  const takenAway = new WeakSet(); // What a step read behind the end of a list that it had made shorter
  let isAsRead = false; // Name the places that a value was read from, not what was written there before
  let deepest = 0;
  let isTooLong = false;
  // Formulas of this stretch by their node, one map with a next instruction and one without. A value that is used many
  // times is worked out once, but counts for the limits each time.
  let worked = new Map();
  const formula = (node, next, depth = 0) => {
    // A value that is used twice doubles its formula, so few steps can make one that fills the memory.
    if (!depth) [together, size] = [together + size, 0];
    else size++;
    deepest = depth ? Math.max(deepest, depth) : 0;
    if (depth > DEEPEST || size > MOST_PARTS || together > MOST_TOGETHER) {
      isTooLong = true;
      return ['given', 'too long'];
    }
    if (isAsRead || !node.args.length) return formulaOf(node, next, depth);
    if (!worked.has(next)) worked.set(next, new Map());
    const mine = worked.get(next);
    const known = mine.get(node);
    if (known && size + known.parts <= MOST_PARTS && depth + known.height <= DEEPEST) {
      size += known.parts;
      deepest = Math.max(deepest, depth + known.height);
      return known.f;
    }
    const before = { size, deepest, isTooLong };
    deepest = depth;
    isTooLong = false;
    const f = formulaOf(node, next, depth);
    if (!isTooLong) mine.set(node, { f, parts: size - before.size, height: deepest - depth });
    deepest = Math.max(deepest, before.deepest);
    isTooLong ||= before.isTooLong;
    return f;
  };
  const formulaOf = (node, next, depth) => {
    if (node === opcodeNode) return ['opcode'];
    const gone = next && goneTo(node, goalOf(next));
    if (gone) return gone;
    const of = (n) => formula(n, next, depth + 1);
    const { v } = node;
    const by = stepsIn(node);
    if (by && node.op === 'cell' && isScope(node.args[0].v)) run.scopes.set(placeName(node, names), node.args[0].v.id);
    if (by === run.by) return address(v, ['pc', 'here']);
    if (by === 1) return position(v);
    switch (node.op) {
      case 'const':
        return v instanceof Ref ? thing(v) : v === OTHER ? ['given', 'other'] : num(v);
      case 'given':
        return v instanceof Ref && !node.isMade ? thing(v) : ['given', node.what];
      case 'reg': {
        const name = registerName(node.code, node.name);
        const steady = stretch?.sameAs.get(name);
        return variable(steady && steady.v === v ? placeName(steady, names) : name, v);
      }
      case 'cell': {
        const [object, key] = node.args;
        // push() and pop() count on from a copy of the length that they found.
        const turn = stretch.shifted.has(object.v?.id) ? stretch.calls.findIndex((c) => c.serial === node.serial) : -1;
        if (turn >= 0) return ['result', turn];
        if (isScope(object.v)) {
          run.scopes.set(placeName(node, names), object.v.id);
          return variable(placeName(node, names), v);
        }
        if (literals.isTable(object)) return literals.pick(object, of(key));
        const { program, address: from, memory } = unitAt(node);
        if (program === run.program && isIndex(from.v)) {
          const cell = memory ? `${program}.${from.v}` : node.cell;
          // The operand of the instruction behind this one, which this one has written right before.
          if (node.from && node !== step.read && !isAsRead && stretch.writes.has(cell)) return of(node.from);
          if (next && contains(node, next)) {
            stretch.reads.set(cell, v);
            return ['next', from.v - unitAt(next).address.v];
          }
          if (relative(from) || node === step.read) {
            stretch.reads.set(cell, v);
            return node === step.read ? ['op', 0] : address(from.v, ['op', 'at']);
          }
        }
        if (fixedLengths.has(node) && !isAsRead) return num(v);
        if (takenAway.has(node)) return num(undefined);
        if (unclear.has(node)) return ['given', 'written before'];
        if (node.from && !isAsRead) return of(node.from);
        // A value that was decoded from the program has no place of its own.
        if (node.cell && !(stretch.reads.has(node.cell) && wasTaken(object.v, key.v))) stretch.reads.set(node.cell, v);
        const f = [node.as ?? 'cell', of(object), of(key)];
        const isNamedByObject = typeof key.v === 'symbol' || key.v instanceof Ref;
        if (isNamedByObject || (typeof object.v === 'string' && typeof key.v === 'string'))
          stretch.known.set(JSON.stringify(f), v);
        return f;
      }
      case 'call':
        return node.pure && !stretch.asSteps.has(node)
          ? called(node, of, true)
          : ['result', stretch.calls.indexOf(node)];
      case '+': {
        const [a, b] = node.args;
        if (mayBeText(node)) (typeof v === 'string' ? joined : added).add(step.opcode);
        return ofObject(node, sum(of(a), of(b)));
      }
      case 'global':
        return ['global', node.name];
      case 'threw':
        return ['threw', stretch.calls.indexOf(node.by)];
      case 'in':
      case 'instanceof': {
        const f = [node.op, ...node.args.map(of)];
        stretch.known.set(JSON.stringify(f), v);
        return f;
      }
      default:
        return ofObject(node, [node.op, ...node.args.map(of)]);
    }
  };
  // `-Math`, or `list ^ 5`: which number an object gives is not in the formula, only in the recording.
  const ofObject = ({ args, v }, f) => {
    if (args.some((arg) => arg.v instanceof Ref)) stretch.known.set(JSON.stringify(f), v);
    return f;
  };
  // `const f = Object.keys; f(x)`: nothing stands before the call, and the name alone says nothing.
  const isWithoutOwner = ({ callee, args }, name) =>
    callee.v?.what === 'native' &&
    args[0]?.op === 'const' &&
    args[0].v === undefined &&
    !hasOwner(name) &&
    !isStandard(name) &&
    callee.args?.[0]?.v?.about !== 'global';
  const isBorrowed = ({ callee, args: [receiver] }) =>
    callee.v?.what === 'native' &&
    callee.op === 'cell' &&
    receiver?.v instanceof Ref &&
    callee.args[0].v instanceof Ref &&
    callee.args[0].v.id !== receiver.v.id;
  const ownerOf = ({ id }) => {
    const { page, name, v } = homes.get(id) ?? {};
    return page ? variable(`${names.of(page)}.${name}`, v) : ['given', 'where a function lives'];
  };
  // A function is called by its name, unless the VM found it through its own memory: then how it found it is what
  // matters.
  const isChosen = (callee) => !first && chosen.has(variableOf(callee));
  const called = (node, of, pure) => {
    const { callee, args, v } = node;
    if (node.name === TRIED) return of(args[0]);
    if (node.kind === 'closure') return ['closure', makerOf(args[0].v), ...args.slice(1).map(of)];
    if (node.name === 'fresh' && args.length) return [node.kind, ...args.map(of)]; // Made of what is in others
    if (node.name === 'fresh') return ['fresh', isComplete(node) ? node.kind : 'unknown'];
    if (node.name === 'new') {
      const isGlobal = callee.op === 'cell' && callee.args[0].v.about === 'global';
      return ['new', isGlobal ? ['global', callee.args[1].v] : of(callee), ...args.map(of)];
    }
    if (callee.kind === 'closure' || (callee.v !== OTHER && !isCode(callee.v)) || functions.callsStay(callee.v))
      return ['invoke', of(callee), ...args.map(of)];
    const byName = !node.isNamesake && (callee.op !== 'cell' || isNamed(callee)) && !isChosen(callee);
    const key = callee.args?.[1]?.v;
    // `parseInt = parseFloat`: the name of the place is not that of the function which ran.
    const isReplaced = typeof key === 'string' && key !== node.name && isStatic(key) && isStatic(node.name);
    const known = byName && typeof key === 'string' && !isReplaced ? key : node.name;
    const f = byName ? ['call', known, ...args.map(of)] : ['invoke', of(callee), ...args.map(of)];
    if (byName && isWithoutOwner(node, known)) f[2] = ownerOf(callee.v);
    // `const o = { k: Object.keys }; o.k(x)`: it was read from one object, and is called on another.
    else if (byName && isBorrowed(node)) f.splice(1, 1, 'call', of(callee));
    if (pure) stretch.known.set(JSON.stringify(f), v);
    return f;
  };
  // The recording does not say what a literal such as [1, 2] holds, only what was put into it afterwards.
  const isComplete = ({ kind, length, v }) => {
    if (kind === 'filled object') return false;
    const isEntry = ({ target }) => target?.[0].v === v && isIndex(target[1].v);
    return [...stretch.writes.values()].filter(isEntry).length >= length;
  };
  const thing = (v) => {
    const name = names.of(v);
    run.things.set(name, v);
    return ['object', name];
  };
  // What gives a function that uses variables of a handler, see src/made-functions.js.
  const makerOf = (v) => {
    const name = `maker:${v.about}`;
    run.things.set(name, v);
    return ['object', name];
  };
  const variable = (name, v) => {
    stretch.reads.set(name, v);
    return ['var', name];
  };
  // How many places of the program a value moves when the program counter makes one step. 0 for all that was not
  // counted from it.
  const stepsIn = (node) => stepsOfPosition(node, run ?? {}, keyed, nameOf);
  const relative = (node) => stepsIn(node) === run.by;

  // ---- Cutting ----------------------------------------------------------------------------------------------------
  // --------------
  // The number of a place for `states`: a variable that functions share is the same one in every run that uses it.
  const keyOf = (name, isCell) => {
    if (isCell) return name;
    const scope = run.scopes.get(name);
    return scope === undefined ? `${run.index}:${name}` : `${scope}${name.slice(name.lastIndexOf('.'))}`;
  };
  const isCellName = (name) => /^\d/.test(name) || name.startsWith('global.');
  const keep = (reads) => {
    for (const tell of unseen.splice(0)) tell(step.n - 1);
    // What happened to an object that a built-in function changed is told in its order.
    const isTold = (name) => stretch.changed?.has(Number.parseInt(name, 10)) && isCellName(name);
    for (const [name, v] of reads)
      if (name && !isTold(name)) states.read(keyOf(name, isCellName(name)), name, run.index, v);
    for (const [name, { v, target, isUnnamed }] of stretch.writes) {
      if (isUnnamed && !isSymbol(target[1])) states.lose(target[0].v.id, step.n, { name: 'toString' });
      else if (!isUnnamed && (!target || !isTold(name)))
        states.write(keyOf(name, !!target), name, run.index, v, step.n);
    }
    for (const [cell, v] of stretch.aside) if (!isTold(cell)) states.write(cell, cell, run.index, v, step.n);
    for (const all of stretch.changed?.values() ?? []) for (const tell of all) tell(step.n);
    for (const [id, range] of stretch.shorter ?? []) {
      const now = shadow.lengthOf({ id }) ?? range.from;
      // Below the end of now a place is only empty if the instruction did not fill it again.
      const isFilled = (key) => stretch.writes.has(key) || stretch.aside.some(([cell]) => cell === key);
      states.shorten(id, range, run.index, step.n, (key, n) => n < now && isFilled(key));
    }
  };
  let changes = states && new ListChanges(shadow);
  const unseen = []; // What built-in functions changed while no instruction ran, for the next one
  // A built-in function that gets a list as a whole reads all that lies in it, and no bytecode says so. One that is
  // handed over again and again is looked through as long as that is little work, since more can have come into it.
  // Object that was made while no instruction ran, and that only constants were put into -> the call that made it
  const madeIn = new Map();
  const readsAll = (nodes, isFlat) => {
    if (!stretch || away()) return;
    for (const { v } of nodes) {
      if (!(v instanceof Ref) || isProgram(v) || (run.looks > MOST_LOOKS && run.wholes.has(v.id))) continue;
      if (!isFlat) run.wholes.add(v.id);
      const contents = shadow.contentsOf(v, isFlat);
      run.looks += contents.length;
      for (const [cell, value] of contents)
        if (!stretch.writes.has(cell) && !wasTaken(v, Number(cell.slice(cell.indexOf('.') + 1)))) {
          if (!stretch.reads.has(cell)) stretch.reads.set(cell, value);
          // One that was read before is read again behind the move, and then holds something else.
          stretch.began ??= new Map();
          if (!stretch.began.has(cell)) stretch.began.set(cell, stretch.reads.get(cell));
        }
      const [length, place] = [shadow.lengthOf(v), `${v.id}.length`];
      // A push() or pop() in front of it made it another one, and asked for the first.
      const isLater = [place, `${v.id}.${length - 1}`].some((cell) => stretch.writes.has(cell));
      const was = isLater ? stretch.asked.get(v.id) : length;
      if (stretch.began && was !== undefined && !stretch.began.has(place)) stretch.began.set(place, was);
    }
  };
  shadowEyes.takes = (nodes) => readsAll(nodes, false);
  shadowEyes.asked = ({ args: [, object] }) => readsAll([object], true); // Which names it has
  const changedBy = (node, f) => {
    const change = changes.of(node);
    if (!change) return;
    const { id, name, before, after } = change;
    const by = { name, code: f.code };
    const cellOf = (key) => `${id}.${String(key)}`;
    const found = (key, v) => () => states.read(cellOf(key), cellOf(key), run?.index ?? 0, v);
    if (!stretch) {
      if (!runs.length) return; // What the first instruction finds was there from the beginning
      const told = (key, v) => (v === LOST ? (n) => states.change(cellOf(key), v, Math.max(n, 0), by) : found(key, v));
      if (after) unseen.push(...after.map(([key, v]) => told(key, v)));
      else unseen.push((n) => states.lose(id, n, by));
      return;
    }
    stretch.changed ??= new Map();
    if (!stretch.changed.has(id)) stretch.changed.set(id, []);
    const all = stretch.changed.get(id);
    if (!all.length) {
      const range = stretch.shorter?.get(id);
      if (range) all.push((n) => states.shorten(id, range, run.index, n));
      stretch.shorter?.delete(id);
      const put = (key) => stretch.writes.has(key) || stretch.aside.some(([cell]) => cell === key);
      for (const [key, v] of before) if (v !== LOST && !put(cellOf(key))) all.push(found(key, v));
      const mine = [...stretch.writes].flatMap(([cell, { v, target }]) => (target ? [[cell, v]] : []));
      for (const [cell, v] of [...mine, ...stretch.aside])
        if (cell.startsWith(`${id}.`)) all.push((n) => states.write(cell, cell, run.index, v, n));
    }
    if (after) for (const [key, v] of after) all.push((n) => states.change(cellOf(key), v, n, by));
    else all.push((n) => states.lose(id, n, by));
  };
  // A read or a write that the trace shows, for the objects above.
  const saw = (object, key, v, isWrite) => {
    changes.saw(object, key, v);
    const all = stretch?.changed?.get(object.v?.id);
    if (!all) return;
    const cell = `${object.v.id}.${String(key.v)}`;
    const { index } = run;
    all.push(isWrite ? (n) => states.write(cell, cell, index, v, n) : () => states.read(cell, cell, index, v));
  };
  const close = (next, ends) => {
    worked = new Map();
    size = together = 0;
    if (hasFormulas && ends?.returned) askedOfWritten(ends.returned); // What it gives is worked out first as well
    if (stretch.makes.length) withoutMaking();
    if (stretch.asFirst.size) withoutAsked([next, ends?.returned]);
    if (stretch.late.length) withLateReads([next, ends?.returned]);
    if (first) literals.look(stretch, [next && goalOf(next), ends?.returned]);
    else withoutTables();
    const moved = moving && next ? moveTo(positionOf(unitAt(next).address, moving)) : null;
    const isPosition = (name) => name === run.pc || name === moved?.name;
    if (first || step.n >= formulas) {
      if (states) keep(stretch.reads);
      return;
    }
    const taken = [];
    const dependsOnNext = (node) => next && contains(node, next);
    for (const { node, outcome, key } of stretch.conditions) {
      if (dependsOnNext(node) || (memories && asksNotes(node))) continue;
      const f = formula(node, next);
      if (!hasAtom(f)) continue;
      taken.push({ f: intern(f), outcome, key });
    }
    const effects = [];
    for (const [name, write] of [...stretch.seen, ...stretch.writes]) {
      const { node, target, v, since, isHandler, isUnnamed, isSeen } = write;
      if (target || run.scopes.get(name) === 'global') run.written.add(name);
      if (isPosition(name) && isNumber(v)) continue; // A frame that is over can be emptied
      if (target && isNote(target[0])) continue;
      if (target && isNumber(v) && (isOfFinder(target) || isPosition(placeName({ op: 'cell', args: target }, names))))
        continue;
      const f = intern(formula(node, next));
      const to = target ? [intern(formula(target[0], next)), intern(formula(target[1], next))] : null;
      // `since`: how many calls were made before
      effects.push({
        place: name,
        target: to,
        f,
        v,
        since,
        ...(isHandler && { isHandler }),
        ...(isUnnamed && { isUnnamed }),
        ...(target && { low: target[1].low || (target[1].v === 'length' && node.low) || undefined }),
        ...(isSeen && { isSeen }), // By a call, and written again behind it
      });
    }
    if (moved?.left?.target && isNumber(counter)) {
      const { cell, target } = moved.left;
      const v = counter / run.by;
      const since = stretch.calls.length;
      effects.unshift({ place: cell, target, f: intern(position(v)), v, since });
    }
    const aliases = new Map(); // Text of "is it the same place" -> [formula, answer, isOver, isRead]
    for (const { read, written, isOver, isWrite } of stretch.meetings) {
      const keys = [formula(read, next), formula(written, next)];
      if (dependsOnNext(read) || dependsOnNext(written) || areSame(...keys) !== null) continue;
      const text = JSON.stringify(keys);
      const [, , wasOver, wasRead] = aliases.get(text) ?? [];
      aliases.set(text, [
        ['===', ...keys],
        isOnePlace(read.v, written.v),
        (isOver && !isWrite) || !!wasOver,
        !isWrite || !!wasRead,
      ]);
    }
    const calls = stretch.calls.map((node) => ({
      f: intern(
        node.op === 'cell'
          ? ['cell', ...node.args.map((a) => formula(a, next))]
          : called(node, (a) => formula(a, next), false),
      ),
      ...(node.op === 'cell' && { key: node.args[1].v }),
      ...((stretch.moves.has(node) || node.op === 'cell') && { moves: true }),
      isTried: node.name === TRIED,
      v: node.v,
      callee: node.callee?.v,
      given: (node.args ?? []).flatMap((a) => (a.v instanceof Ref ? [a.v.id] : [])),
    }));
    const to = next ? intern(formula(goalOf(next), null)) : null;
    if (ends?.returned) ends = { returns: intern(formula(ends.returned, null)) };
    step.stretches.push({
      at: stretch.at,
      path: taken.map((t) => `${t.key}${t.outcome}`).join(' '),
      conditions: taken.map(({ f, outcome }) => [f, outcome]),
      effects,
      aliases: [...aliases.values()],
      calls,
      next: to,
      ends,
      here: next || typeof ends !== 'string' || counter === undefined ? null : standsAt(),
      counter: { from: stretch.here, to: counter },
      reads: stretch.reads,
      ...(stretch.began && { began: stretch.began }),
      known: stretch.known,
      aside: stretch.aside,
    });
    keep(stretch.reads);
    if (moved) [run.pc, counter] = [moved.name, held.get(moved.name) * run.by];
  };
  // The call that made a handler goes with it, unless something else uses the function too.
  const withoutMaking = () => {
    // Registers of functions that are over by now hold it as well, and nobody reads those.
    const own = `f${shadow.frames.find((f) => f.id === run.frame)?.code.number}.`;
    for (const [name, { node }] of stretch.writes)
      if (/^f\d/.test(name) && !name.startsWith(own) && stretch.makes.some((m) => contains(node, m))) stretch.writes.delete(name); // prettier-ignore
    const writes = [...stretch.writes.values()];
    const gone = new Set(stretch.makes.filter((node) => !writes.some((w) => contains(w.node, node))));
    withoutCalls((c) => gone.has(c));
  };
  // `if (Object.hasOwn(o, 'm')) o.m = x`: conditions are asked at the beginning, where such a call sees what it saw. If
  // nothing else needs what it gave, it is no step.
  const withoutAsked = (goals) => {
    const { asFirst, asSteps, calls } = stretch;
    const needed = neededBy([...writtenNodes(), ...goals, ...calls.filter((c) => !asFirst.has(c))]);
    const gone = new Set([...asFirst].filter((c) => !needed.has(c)));
    for (const node of gone) asSteps.delete(node);
    withoutCalls((c) => gone.has(c));
  };
  // What is written, but not to registers of functions that are over.
  const writtenNodes = () => {
    const own = `f${shadow.frames.find((f) => f.id === run.frame)?.code.number}.`;
    const isOver = (name) => /^f\d/.test(name) && !name.startsWith(own);
    const all = [...stretch.seen, ...stretch.writes];
    return all.flatMap(([name, w]) => (isOver(name) ? [] : [w.node, ...(w.target ?? [])]));
  };
  const neededBy = (nodes) => {
    const needed = new Set(nodes.filter(Boolean));
    // `from`: what was written to the place that a read found
    for (const node of needed) for (const a of [...(node.args ?? []), node.from]) if (a) needed.add(a);
    return needed;
  };
  // A formula speaks of what was there when the stretch began, and a question stands in front of all calls. What was
  // read behind a call that wrote into the list is a step at its place among the calls, if anything needs it.
  const withLateReads = (goals) => {
    const { asSteps, calls, conditions, late, meetings, parents, seen, writes } = stretch;
    // push() and pop() count on from a copy of the length that they read, which has its number.
    const numbersIn = (nodes) => new Set([...neededBy(nodes)].map((node) => node.serial ?? node));
    const places = meetings.flatMap(({ read, written }) => [read, written]); // Whether two are one is asked as well
    const asked = numbersIn([...conditions.map(({ node }) => node), ...places]);
    const used = numbersIn([...writtenNodes(), ...goals, ...calls]);
    const all = [...writes.values(), ...seen.map(([, w]) => w)];
    for (const { node, since, written, isAsked } of late.sort((a, b) => b.since - a.since || b.at - a.at)) {
      const isIn = (needed) => needed.has(node.serial ?? node);
      if (!((isAsked && isIn(asked)) || isIn(used)) || calls.includes(node)) continue;
      if (node.op !== 'cell') asSteps.add(node);
      for (const w of all) if (w.since > since || (w.since === since && !written.has(w.target))) w.since++;
      for (const parent of parents) if (parent.call >= since) parent.call++;
      calls.splice(since, 0, node);
    }
  };
  // What says which entries of the program were decoded already, see src/remembered.js, and is asked for nothing else.
  const isNote = (node) => !!memories?.notes.has(node?.v?.id);
  const asksNotes = (node) => {
    let isIt = false;
    const isRest = (n) => {
      const isAsked = (n.op === 'cell' && isNote(n.args[0])) || (n.op === 'in' && isNote(n.args[1]));
      isIt ||= isAsked;
      return isAsked || n.op === 'const' || (n.op !== 'cell' && n.args.length > 0 && n.args.every(isRest));
    };
    return isRest(node) && isIt;
  };
  // A list of the code that is only read has no place in the program: its entries are constants.
  const withoutTables = () => {
    const isTable = (node) => literals.isTable(node);
    if (!stretch.calls.some(isTable)) return;
    for (const [place, { node, target }] of stretch.writes)
      if (isTable(node) || isTable(target?.[0])) stretch.writes.delete(place);
    withoutCalls(isTable);
  };
  const withoutCalls = (isGone) => {
    const left = (count) => stretch.calls.slice(0, count).filter((c) => !isGone(c)).length;
    for (const w of [...stretch.writes.values(), ...stretch.seen.map(([, w]) => w), ...stretch.late])
      w.since = left(w.since);
    stretch.calls = stretch.calls.filter((c) => !isGone(c));
  };
  const contains = (node, what, seen = new Set()) => {
    if (node === what) return true;
    if (seen.has(node)) return false;
    seen.add(node);
    return node.args.some((a) => contains(a, what, seen));
  };
  const push = () => {
    const { read } = step;
    step.read = { v: read.v }; // Every address was made of the one before, so the node holds those of the whole run
    if (first || step.n >= formulas || step === unsure) return;
    addAddress(read);
    steps.push(step);
  };
  // The numbers of which the addresses of a run were made. What an earlier address was made of is there already.
  const walkedIn = noteBook(); // Node -> the run
  const addAddress = (read) => {
    const open = [read];
    while (open.length) {
      const node = open.pop();
      if (walkedIn.get(node) === run.index) continue;
      walkedIn.set(node, run.index);
      if (Number.isInteger(node.v)) run.addressed.add(node.v >>> 0);
      open.push(...node.args);
    }
  };
  const finish = (result) => {
    if (!step) return;
    close(null, result);
    push();
    ended = run;
    run.until = shadow.steps;
    if (first) sinceEnd = { run, heads: new Set(), isBusy: false };
    step = stretch = run = null;
  };
  // An instruction called a function that runs the interpreter again: a run inside a run.
  const pause = () => {
    waiting.push({ run, step, stretch, opcodeNode, handler, counter, keyed, goOn: shadow.setAside() });
    step = stretch = run = null;
  };
  const resume = () => {
    let goOn;
    ({ run, step, stretch, opcodeNode, handler, counter, keyed, goOn } = waiting.pop());
    goOn();
    hasFormulas = first || step.n < formulas;
  };

  const selections = new Selections((kind, value, reads, f, i) => {
    if (!dispatch.places.has(`${kind}:${place(f, i)}`)) return;
    const read = follow(value, dispatch.path);
    if (read?.op !== 'cell' || !isMemory(...read.args)) return;
    const { program: id, address: key, memory = read.args[0].v } = unitAt(read);
    if (memory !== read.args[0].v) partOf.set(read.args[0].v.id, id);
    select({ value, read, id, key, memory, opcode: value.v }, f);
  });
  // An instruction begins. `value` is what picked its code, `read` how that was read at the address `key` of the
  // program `id`.
  const select = ({ value, read, id, key, memory, opcode }, f) => {
    if (first) for (const { within } of shadow.frames) functions.refuse(within);
    // Behind a call that left the VM, the interpreter that runs now is another one.
    const from = step ? shadow.frames.findIndex((frame) => frame.id === run.frame) : -1;
    const entered = from < 0 ? -1 : shadow.frames.findIndex((frame, n) => n > from && frame.outside);
    // Without a loop the handlers call each other, all inside the first of them.
    const inside = shadow.frames.slice(Math.max(from, entered, 0));
    // In a later part of the trace nobody saw how the open runs began: the newest one is the one that goes on.
    const interpreter = (isInner) => inside[interpreterAmong(inside, dispatch.heads, isInner)];
    const isInner = isLater && !step && startsAgain(runs[0], interpreter()?.code);
    const outer = interpreter(isInner) ?? (dispatch.heads.size || from < 0 || entered >= 0 ? f : inside[0]);
    const frames = entered < 0 ? [] : shadow.frames.slice(entered);
    const parent = frames.length
      ? { run: run.index, step, callee: leaving, through, nth: step.stretches.length, call: stretch.calls.length }
      : null;
    if (parent) stretch.parents.push(parent);
    if (parent && first) for (const { code } of frames) copies.isGuest(code);
    const aside = parent ? stretch.aside.slice(asideBefore.get(frames[0].id)) : [];
    const setUp = parent && new Map(aside.map(([cell, v, isSaid]) => [cell, { v, isSaid }]));
    if (parent) pause();
    else if (step && (run.program !== id || run.frame !== outer.id)) finish(null);
    if (step) {
      close(read, null);
      step.next = key.v;
      push();
    }
    if (!run && known.get(outer.id)?.program === id) {
      run = known.get(outer.id);
      counter = upcoming;
    }
    if (!run) {
      for (const frame of frames) frame.outside = false;
      outside.begin(runs.length);
      counter = upcoming;
      run = {
        index: runs.length,
        parent,
        // What the call gave that started it: `this` first, and the number of the newest object at that time.
        values: frames[0]?.given ?? null,
        newest: frames[0]?.newest,
        setUp, // Place -> { v, isSaid }: what the functions between that call and the interpreter put there before
        before: shadow.newest, // Number of the newest object when it began
        from: shadow.steps,
        until: Infinity,
        gave: undefined, // What it returned, and what the call around it gave in the end
        got: undefined,
        scopes: new Map(), // Name of a variable in a scope -> number of the scope
        program: id,
        entry: key.v,
        frame: outer.id,
        memory,
        things: new Map(),
        handlers: null, // The list that functions for opcodes came from
        written: new Set(),
        outputs: new Map(),
        lengths: new Map(), // Place of a length -> how often it was read afterwards for something else than an entry
        pc:
          (moving && placeName(positionOf(key, moving) ?? key, names)) ||
          (!first && dispatch.position && placeName(key, names)) ||
          counters[runs.length],
        home: positionOf(key, FRESH)?.cell, // Where the first position lay, if that was in a list, as in the trace
        by: factors[runs.length] ?? 1,
        asWritten: placesOf(isSaid),
        // Numbers that its code sets, and the length of the program.
        unsaid: new Set([...outside].filter(([, node]) => isUnsaid(node)).map(([name]) => name)),
        constants: placesOf((node) => typeof node.v === 'number' && (isSaid(node) || isLengthOf(node, id))),
        asNamed: placesOf(isStandardObject), // Those with an object of the browser that the code names, `Math`
        calls: [], // Where the position of each caller lies, for a program that calls itself
        position: null,
        addressed: new Set(), // Numbers of which its addresses were made, as 32 bits without a sign
        homes: new Map(), // The same, also for an entry that is never another one
        wholes: new Set(), // Lists that a built-in function read as a whole
        made: new Set(
          [...madeIn] // Lists of constants, by the function of the VM itself
            .filter(([, frame]) => frame === outer.id)
            .map(([id]) => id),
        ),
        // What lay in the lists of the functions around it, also where nobody read it: number -> { entries, isPassed },
        // with { v, isSaid } for each entry
        lists: new Map(
          shadow.frames
            .slice(shadow.frames.indexOf(outer))
            .flatMap((frame) => frame.lists ?? [])
            .map(({ v, isPassed }) => [
              v.id,
              { entries: shadow.contentOf(v)?.map((held) => entryOf(held, isPassed)), isPassed },
            ])
            .filter(([, { entries }]) => entries),
        ),
        // The same for the variables: name -> { v, isSaid }
        variables: new Map(
          [...outside].flatMap(([name, node]) => (name.startsWith('f') ? [[name, entryOf({ v: node.v, node })]] : [])),
        ),
        looks: 0, // Entries of them that were looked at
        positions: new Map(), // Place in a list -> how often the position was read there, from the first pass
        fetches: 0,
        counters: [],
      };
      const isThere = kept.ofProgram(run, keyed);
      // What a function of the program was called with can be something else in the next call.
      const ahead = parent || isLater || rewritten.has(run.program) ? [] : [...outside];
      run.asRead = new Set(ahead.filter(([, node]) => isThere(node)).map(([name]) => name));
      if (first && !parent) run.goesOn = goesOn(run, outer, key);
      if (isSetUp()) before.end();
      runs.push(run);
      if (parts) known.set(outer.id, run);
      if (frames.length) frames[0].started = run;
      between.set(run, frames);
    }
    if (first && run.counters.length < 1000) run.counters.push(countedFrom(key));
    if (first) {
      run.fetches++;
      const at = positionOf(key)?.cell;
      if (at) run.positions.set(at, (run.positions.get(at) ?? 0) + 1);
      const home = positionOf(key, FRESH)?.cell;
      if (home) run.homes.set(home, (run.homes.get(home) ?? 0) + 1);
    }
    step = { run: run.index, read, pc: key.v, opcode, kind: opcode, stretches: [], at: shadow.steps };
    if (unsure === undefined) unsure = step;
    if (parts) step.place = shadow.position; // In the bytes of the trace
    step.n = states ? states.begin(step) : total;
    if (states && step.n < formulas && step.n % BETWEEN === 0 && isFuller(FULL)) formulas = step.n;
    hasFormulas = first || step.n < formulas;
    total++;
    stretch = new Stretch('start');
    sameAs.clear();
    if (first) eachStep.begins();
    if (moving) stand(positionOf(key, moving));
    opcodeNode = value;
    if (first) rewritten.begins(run.program, key.v);
    const isKnown = !first && !dispatch.position && !moving && !rewritten.has(run.program);
    keyed = isKnown ? countedFrom(key) : null;
    // The numbers of this instruction stay known as what they are; everything else is now what was there before.
    shadow.cut(kept.ofInstruction({ value, read, key, run, origin: keyed, position: written, now: total }));
  };
  // Something was done while no instruction ran. What the loop does before its first one is a part of it.
  const wasBusy = () => {
    if (!shadow.frames.some((frame) => frame.code.number === sinceEnd.run.code)) sinceEnd.isBusy = true;
  };
  // Whether a run goes on where the last one stopped, and nothing was done in between but to call the interpreter
  // again: the beginnings of the loops around it that were passed on the way. Null if it is a run of its own.
  const goesOn = (run, frame, key) => {
    const { frames } = shadow;
    const caller = frames[frames.indexOf(frame) - 1];
    Object.assign(run, { caller: caller?.id, code: frame.code.number });
    const last = sinceEnd?.run;
    const isSame = last && last.caller === run.caller && last.code === run.code && last.program === run.program;
    const { node } = countedFrom(key);
    if (!caller || !isSame || sinceEnd.isBusy || node.op !== 'cell' || !node.cell) return null;
    const own = [...sinceEnd.heads].filter((head) => head.startsWith(`${caller.code.number}:`));
    return own.length ? own : null;
  };
  // The place that calls the handlers is known, see src/call-sites.js: the function it calls is the opcode, and the
  // address is what lies in the place that was found to tell it.
  const opcodeOf = new Map(); // Number or name of a function -> the number that stands for it
  let positionNode = null;
  let hasMoved = true;
  let joinedOn = 0; // Handlers that ran as a part of the instruction before them
  const { key: slot, register, what: kind } = dispatch.position ?? {};
  let holder = dispatch.position?.object; // The object that holds the position now
  const movedIn = ({ v: object }, { v: key }) => {
    if (slot === undefined || key !== slot || !(object instanceof Ref)) return;
    if (kind ? object.what !== kind : object.id !== holder) return;
    holder = object.id;
    hasMoved = true;
  };
  const selectByCall = (f, i) => {
    const value = f.regs.get(i.operands[0])?.node;
    const key = register ? f.regs.get(register)?.node : shadow.peek(holder, slot);
    if (!isCode(value?.v) || !isNumber(key?.v)) return;
    // Nothing moved the position: the instruction before put this handler in place, so it belongs to that one.
    if (!hasMoved && (step || isLater)) {
      if (step) joinedOn++;
      return;
    }
    hasMoved = false;
    positionNode = key;
    const name = dispatch.handlers?.get(value.v.id) ?? value.v.id;
    if (!opcodeOf.has(name)) opcodeOf.set(name, opcodeOf.size);
    const list = { op: 'const', args: [], v: shadow.object(dispatch.program) };
    const read = { op: 'cell', args: [list, key], v: opcodeOf.get(name), cell: null, serial: -1 };
    select({ value, read, id: dispatch.program, key, memory: list.v, opcode: read.v }, f);
    picked(value, { v: null });
  };
  Object.assign(shadowEyes, selections.eyes());
  const { at, branch, call, load, makesCode, pick } = shadowEyes;
  inputs.watch(shadow);
  const known = new Map(); // Number of the function with the loop -> its run, which goes on in later parts
  let unsure = null; // The first instruction of such a part: where the position was before is not known
  let isLater = false; // Another part of the trace, not its beginning: what came before the VM is known already
  const isBefore = () => !run && !first && !isLater;
  const isSetUp = () => first && !runs.length && !isLater;
  // Inside a function that the VM calls but that is no part of it, nothing belongs to the VM's instruction.
  const asideBefore = new Map(); // Call that left the VM -> how much of the stretch others had written by then
  let asksAside = false; // Whether such a call has asked something that its code does not say
  const away = () => running?.outside || shadow.isAside;
  if (first) {
    shadowEyes.usesScope = (f, level, scope) => {
      if (step && f.from.v !== handler && !isAccessor(f.from)) copies.found(run.index, f.code, f.from, level, scope);
    };
    shadowEyes.usesOwnScope = (f, level, scope) => {
      if (step && f.id === run.frame) copies.isOfLoop(run.index, level, scope);
    };
  } else {
    shadowEyes.isCopy = (id) => copies.has(id);
    if (copies.isAny)
      shadowEyes.usesScope = ({ code, from }, level, { what }) => {
        if (what !== 'scope' || !step || from.v === handler || !copies.isSeveral(code, level)) return;
        copies.isOwnPicked ||= isLookedUpOnTheWay(from);
      };
  }
  functions.watch(shadow.codes);
  if (first) {
    shadowEyes.findsScope = (f, level, scope) => step && functions.found(f, level, scope);
    shadowEyes.makes = (v, f) => {
      if (!step || away()) return;
      ofHandlers.add(v.id);
      functions.makes(v, f);
      copies.makes(run.index, v);
    };
  } else {
    shadowEyes.takesOf = (v) => (step && !away() ? functions.takesOf(v) : null);
    shadowEyes.isWritten = (v) => functions.isWritten(v);
    shadowEyes.isOneOfMany = (v) => !!step && !away() && copies.isOneOfMany(v);
  }
  const goesOut = (callee, by = null) => {
    [leaving, through] = [callee, by];
    return true;
  };
  shadowEyes.outside = ({ callee, receiver, args, name }, code, site) => {
    if (!step) return false;
    const isGiven = callee?.v?.what === 'native' && callsAtOnce(name) && functions.asked.has(code.number);
    if ((!first && (isGiven || functions.staysWhole(code))) || isInterpreter(code)) return goesOut(null);
    const passes = name === 'apply' || name === 'call';
    const target = passes ? (isCode(receiver?.v) ? receiver : args[0]) : callee;
    if (!target || !isLookedUp(target) || target.v === handler || handlers.wasPicked(target.v)) return false;
    if (isAccessor(target)) {
      if (first && ofHandlers.has(target.v.id)) accesses.add(place(running, bytecode));
      if (!accesses.has(place(running, bytecode))) return false; // One of the interpreter
      return goesOut(target.v);
    }
    if (first) copies.calledFrom(site, code);
    else if (copies.accessors.has(code.number)) return false;
    return goesOut(target.v, passes ? { name, at: target === receiver ? 0 : 1 } : null);
  };
  // A getter or a setter under a name of the program. What else is read or written there is a step as well then: the
  // code of the handler says no more than `object[key]`.
  const ofHandlers = new Set(); // Numbers of the functions that they made, in the first pass
  const isAccessor = ({ op, args: [, key] }) => op === 'cell' && !!key.accessor && key.op !== 'const';
  shadowEyes.isAccess = ({ v: object }) =>
    !!step && !away() && !isProgram(object) && accesses.has(place(running, bytecode));
  // A handler may call the interpreter itself. One whose address is no variable of its own just goes on that way. But
  // behind its loop the interpreter has nothing to go on with, and then it is always a run of its own.
  const isInterpreter = (code) => {
    const own = shadow.frames.find((frame) => frame.id === run.frame);
    return own?.code === code && (startsAgain(run, code) || isBehindLoop(own));
  };
  const isBehindLoop = (frame) =>
    [...dispatch.heads].some((head) => head.startsWith(`${frame.code.number}:`)) && !isInLoop(frame, dispatch.heads);
  const startsAgain = (run, code) =>
    !!code && (isApart || run.pc === undefined || run.pc.startsWith(`f${code.number}.`));
  shadowEyes.caught = (f, isSure, by) => {
    if (stretch && !f.outside && !isSure)
      stretch.conditions.push({ node: { op: 'threw', args: [], v: true, by }, outcome: true, key: `${place(f, f.last)}!` }); // prettier-ignore
  };
  shadowEyes.pick = (node, f, i) => {
    if (isBefore()) inputs.pick(node, f, i);
    const was = step;
    pick(node, f, i);
    if (!stretch || step !== was || away()) return;
    const is = { op: '===', args: [node, { op: 'const', args: [], v: node.v }], v: true };
    stretch.conditions.push({ node: is, outcome: true, key: `${place(f, i)}=${node.v} ` });
  };
  shadowEyes.folded = (node, a, b) => {
    if (isBefore()) inputs.folded(node, a, b);
    if (first) incoming.folded(node, a, b);
    if (passedOn.get(a) || passedOn.get(b)) passedOn.set(node, true);
  };
  // Which object it is, and not what lies in it
  const isPicked = (node) => inputs.isPicked(node) || inputs.chosen.has(node.v.id);
  shadowEyes.isGiven = (node) => (node.v instanceof Ref ? isPicked(node) : inputs.has(node));
  shadowEyes.at = (n, f, i) => {
    if (isBefore()) inputs.at(n, f, i);
    running = f;
    bytecode = i;
    at(n, f, i);
    if (dispatch.kind === 'calls' && f.code.number === dispatch.code && i.offset === dispatch.offset)
      selectByCall(f, i);
  };
  shadowEyes.touch = (object) => {
    const isInside = !!run && !away();
    if (first && object.v instanceof Ref)
      names.see(object.v, running, bytecode, isInside ? run.index : runs.length, isInside);
  };
  const leaves = (node, object, key) => {
    // One that the program names itself is one of its variables, and it gives what is in it at the end. Of a list or an
    // object the script reads what it wants behind that.
    if (object.v.about === 'global') {
      if (node.v instanceof Ref) return;
      const name = `${names.of(object.v)}.${key.v}`;
      ended.outputs.set(name, ['var', name]);
      return;
    }
    // The length that somebody finds the last entry with, as `s[s.length - 1]` and pop() do, is nothing that was left
    // for them. One that was asked for something else as well stays.
    const list = `${object.v.id}.length`;
    const asked = ended.lengths.get(list) ?? 0;
    if (key.v === 'length') ended.lengths.set(list, asked + 1);
    if (asked && isFromEnd(object.v.id, key)) {
      ended.lengths.set(list, asked - 1);
      if (asked === 1) ended.outputs.delete(list);
    }
    if (ended.outputs.has(node.cell)) return;
    const holder = names.of(object.v);
    ended.things.set(holder, object.v);
    ended.outputs.set(node.cell, ['cell', ['object', holder], num(key.v)]);
  };
  shadowEyes.load = (node, object, key) => {
    if (first) unproven.read(node);
    if (key.v === 'length' && stretch?.ends.isFixed(object.v, node.v, stretch.calls)) fixedLengths.add(node);
    if (stretch?.unnamed.has(object.v?.id)) unclear.add(node);
    if (stretch?.shorter && node.v === undefined && hasGone(object.v, key.v)) takenAway.add(node);
    if (changes) saw(object, key, node.v, false);
    if (isBefore()) inputs.load(node, object, key);
    const isPage = object.v?.about === 'global';
    if (first && step && !isPage && isScope(object.v)) functions.reads(running, node);
    // `globalThis.Math` is the same as `Math`, unless the page put something else there.
    const isNamed = !isPage && LANGUAGE.has(key.v) && globals.get(object.v?.id) === 'globalThis' && !node.from;
    if ((isPage || isNamed) && node.v instanceof Ref && !globals.has(node.v.id)) globals.set(node.v.id, key.v);
    if (isPage) page ??= object.v;
    const holder = globals.get(object.v?.id);
    if (LANGUAGE.has(holder) && node.v?.what === 'native' && node.v.about === key.v && !homes.has(node.v.id))
      homes.set(node.v.id, { page, name: holder, v: object.v });
    // What the VM leaves in its memory for whoever started it.
    // A variable of the page comes back as what was calculated for it, so its place is asked for by its name.
    const cell = () => (isPage ? `${names.of(object.v)}.${key.v}` : node.cell);
    if (!step && ended?.written.has(cell())) leaves(node, object, key);
    if (away()) {
      if (!first && stretch && functions.asked.has(running.within)) sees(node, object, key);
      const was = step;
      load(node, object, key);
      if (step !== was) picked(node, object);
      return;
    }
    const isInTurn = !!stretch?.shifted.has(object.v?.id);
    if (stretch && hasFormulas && (isMemory(object, key) || isKept(object, key))) meet(object, key);
    if (stretch && hasFormulas && isIndex(key.v)) isStillThere(object, key);
    // Also what no formula names in the end: another step may need it to try its formula here.
    const isEntry = isMemory(object, key) || (isKept(object, key) && !isCode(node.v));
    if (stretch && isEntry && node.op === 'cell' && !node.from) {
      const { asked, calls, late, writes } = stretch;
      if (isInTurn) {
        const written = new Set([...writes.values()].flatMap((w) => (w.target ? [w.target] : [])));
        late.push({ node, since: calls.length, at: node.serial, written, isAsked: true });
      } else if (!asked.has(object.v.id)) {
        const isWritten = [...writes.values()].some(({ target }) => target?.[0].v === object.v);
        asked.set(object.v.id, isWritten ? undefined : shadow.lengthOf(object.v));
      }
    }
    if (
      stretch &&
      node.op === 'cell' &&
      node.cell &&
      !node.from &&
      !(isInTurn && isEntry) &&
      isMemory(object, key) &&
      !stretch.writes.has(node.cell) &&
      !takenAway.has(node) &&
      !wasTaken(object.v, key.v)
    )
      stretch.reads.set(node.cell, node.v);
    if (first && run) handlers.found(node);
    const was = step;
    load(node, object, key);
    if (step !== was) picked(node, object);
  };
  // The function that runs next. An opcode whose handler was replaced is an opcode of its own from then on.
  const picked = (node, object) => {
    handler = node.v;
    if (first) functions.refuse(functions.codeOf(node.v)?.number);
    table = object.v;
    if (table instanceof Ref) tables.add(table.id);
    handlers.add(node.v);
    run.handlers = table;
    if (!versions.has(step.opcode)) versions.set(step.opcode, []);
    const list = versions.get(step.opcode);
    const content = contentOf(node.v);
    if (!list.includes(content)) list.push(content);
    if (node.cell && isCode(node.v)) step.from = [slotOf(node.args[0], node.args[1]), numberOf(content)];
    const n = list.indexOf(content);
    if (n) step.kind = `${step.opcode}'${n}`;
  };
  // For src/handler-state.js: where a handler lies, and which one it is.
  const slotOf = (object, key) => `${names.of(object.v)}.${key.v}`;
  const numbers = new Map(); // What a handler does -> its number
  const numberOf = (content) => {
    if (!numbers.has(content)) numbers.set(content, numbers.size);
    return numbers.get(content);
  };
  const placed = new Map(); // Place -> the function that was written there last
  const putsHandler = (cell, object, key, { v }) => {
    const was = placed.get(cell);
    placed.set(cell, v);
    if (!step || away() || !(object.v === table || handlers.wasPicked(v) || handlers.wasPicked(was))) return;
    const put = [slotOf(object, key), numberOf(contentOf(v)), was ? numberOf(contentOf(was)) : null];
    (step.puts ??= []).push(put);
  };
  const movesHandlers = (node) => {
    const name = changerOf(node, tables);
    if (!name) return;
    const [list, ...args] = node.args;
    asksIfGiven(args.map((arg) => (isCode(arg.v) ? placeIn(arg) : arg)));
    if (first) return;
    const cellOf = (n) => `${list.v.id}.${n}`;
    const moved = movedBy(node, tables, (n) => placed.get(cellOf(n)), shadow.lengthOf(list?.v));
    if (!moved) return void unfollowed.add(name);
    const [before, after] = moved;
    for (const n of Array(Math.max(before.length, after.length)).keys()) {
      if (before[n] === after[n]) continue;
      if (!after[n]) placed.delete(cellOf(n));
      else putsHandler(cellOf(n), list, { v: n }, { v: after[n] });
    }
  };
  const contents = new Map(); // Which function -> its bytecode
  const contentOf = (v) => {
    if (!contents.has(v.about)) {
      const find = (script, start) => [...shadow.codes.values()].find((c) => c.script === script && c.start === start);
      const code = find(...v.about.split(':').map(Number));
      contents.set(v.about, code ? workOf(code, find) : `${v.what} ${v.about}`);
    }
    return contents.get(v.about);
  };
  // A function that is put into the list of handlers belongs to the interpreter, not to what the instruction does.
  const make = (key, node, isMoved) => {
    const [f, i] = [running, bytecode];
    if (!isMoved) stretch.makes.push(node);
    const texts = (node.args ?? []).map((a) => a.v).filter((v) => typeof v === 'string');
    made.push({
      opcode: key.v,
      code: node.v.about,
      text: texts.at(-1), // What was given to new Function() or to a direct eval
      at: shadow.steps,
      by: { code: f.code.number, name: f.code.name, script: f.code.script, offset: i.offset },
      during: { step: steps.length, opcode: step.kind, pc: step.pc },
    });
  };
  // Before a run begins nobody knows what its program is, so everything can be.
  shadowEyes.isProgram = (object) => !run || isProgram(object);
  shadowEyes.isInStep = () => !!step;
  shadowEyes.isMemory = ({ id }) => !!memories?.notes.has(id);
  const views = new ViewsOfBytes();
  shadowEyes.view = (v, buffer, start, about) => views.made(v, buffer, start, about);
  shadowEyes.bufferOf = (view, buffer) => views.behind(view, buffer);
  shadowEyes.part = (from, first, v) => views.part(from, first, v);
  // Where a regular expression that reads the program goes on is a position in it, and nothing that the program made.
  const finders = new Set();
  shadowEyes.finds = (expression, text) => {
    if (run && isProgram(text)) finders.add(expression);
  };
  const isOfFinder = ([object, key]) => key.v === 'lastIndex' && finders.has(object.v?.id);
  // Whether an input was in this position in a list, here or at another time. Only the first look follows inputs. The
  // program is read at the position of the VM, whatever that was made of, and so is it before the first instruction.
  shadowEyes.isInput = (node, { v: list }) => {
    if (!step || isProgram(list)) return false;
    const site = place(running, bytecode);
    if (first && incoming.has(node)) withInput.add(site);
    return withInput.has(site);
  };
  // Code that was made out of an input is known for the recorded one only.
  shadowEyes.makesCode = (texts) => {
    const was = step;
    const { v: text } = texts.at(-1) ?? {};
    if (typeof text === 'string') evaluated.add(text);
    makesCode(texts);
    if (step === was && step && !away()) asksIfGiven(texts); // Otherwise the text is the handler that begins
  };
  // With the same arguments a method leaves the same program. Of an object among them nobody knows that.
  const rewritesByCall = (node) => {
    const name = changerOf(node, { has: (id) => [id, partOf.get(id)].includes(run.program) });
    if (!name) return;
    const args = node.args.filter((a) => a && !isProgram(a.v));
    if (!asksIfGiven(args)) return;
    if (!first && args.some(({ v }) => v instanceof Ref && !isCode(v))) rewrittenBy.add(name);
  };
  // What the instructions behind this place mean depends on these values: which handler goes where, or what the program
  // is from now on. If something that came in is in them, that is known for the recorded ones only. A place in the code
  // that never got such a value works with numbers of the program, also where a rolling key hides them.
  const asksIfGiven = (nodes) => {
    const site = place(running, bytecode);
    if (first && nodes.some((node) => incoming.has(node))) incoming.sites.add(site);
    if (flows) flows.input.asks(site, nodes);
    if (!rewriting.has(site)) return false;
    nodes.forEach(asksFor);
    return true;
  };
  const placeIn = (node) => (node.op === 'cell' ? node.args[1] : undefined);
  const asksFor = (node) => {
    if (!node) return;
    if (isOfProgram(node) || node.v instanceof Ref || Number.isNaN(node.v)) return;
    stretch.conditions.push(isThat(node));
  };
  // That a value is the one of the recording.
  const isThat = (node) => {
    const is = { op: '===', args: [node, { op: 'const', args: [], v: node.v }], v: true };
    return { node: is, outcome: true, key: `${place(running, bytecode)}#${node.v} ` };
  };
  const isOfProgram = (node) => {
    if (node.op === 'const') return true;
    if (node.op === 'cell') return isProgram(node.args[0].v, node) || node.as === 'char';
    return node.op !== 'reg' && node.args.length > 0 && node.args.every(isOfProgram);
  };
  // Where the code of the interpreter has a value from, if that is no argument of a function.
  const originOf = (node) => {
    if (passedOn.get(node)) return null;
    if (isFixed(node)) return OWN;
    if (node.op === 'cell') {
      // An entry that a counter names is another one the next time, whatever it holds.
      const [object, key] = node.args;
      return workedOut.get(node.cell) || (!isScope(object.v) && isWorkedOut(key)) ? WORKED_OUT : null;
    }
    return node.args.length > 0 && node.op !== 'call' && !isOfArgument(node) ? WORKED_OUT : null;
  };
  const isWorkedOut = (node) => originOf(node) === WORKED_OUT;
  const isOfArgument = (node, seen = new Set()) => {
    if (passedOn.get(node)) return true;
    if (seen.has(node) || node.op === 'cell') return false;
    seen.add(node);
    return node.args.some((a) => isOfArgument(a, seen));
  };
  // Whether a read finds what this stretch wrote depends on operands that can differ in another step.
  // `isOver`: the read found what a write put there, and this is a later write, which would have replaced it.
  // `isWrite`: `key` is written to as well, and of two writes to one place only the later one is an effect.
  const meet = (object, key, isWrite = false) => {
    // What was written before a call that moved it lies elsewhere by now.
    const turn = stretch.calls.indexOf(stretch.shifted.get(object.v?.id));
    const inIt = [...stretch.writes.values()].flatMap(({ target, since }) =>
      target?.[0].v === object.v && since > turn ? [target] : [],
    );
    const found = inIt.findLastIndex((target) => isOnePlace(target[1].v, key.v));
    const read = key.accessor ?? key; // A getter and a setter are one property with what else has its name
    inIt.forEach(([, to], n) => {
      const written = to.accessor ?? to;
      const { v } = written;
      if (!(isIndex(v) || typeof v === 'string')) return;
      if (typeof v !== typeof read.v && !isOnePlace(v, read.v)) return; // A number is no name otherwise, `length`
      // Two names that stand in the code are known.
      if (written === read || (read.op === 'const' && written.op === 'const')) return;
      if (stretch.meetings.length >= 100) return;
      stretch.meetings.push({ read, written, isOver: found >= 0 && n > found, isWrite });
    });
  };
  // The same for `s.pop(); x = s[0]`: if the list had only one entry, there is none now.
  const isStillThere = (object, key) => {
    const length = stretch.ends.cutTo(object.v, key);
    if (!length || stretch.conditions.length >= 100) return;
    const node = { op: '<', args: [key, length], v: key.v < length.v };
    stretch.conditions.push({ node, outcome: node.v, key: `${place(running, bytecode)}<length ` });
  };
  shadowEyes.branch = (node, outcome, f, i) => {
    if (isBefore()) inputs.branch(node, outcome, f, i);
    if (first && !isLater) before.branch(node, f, i, runs.length > 0);
    const was = step;
    branch(node, outcome, f, i);
    if (stretch && away() && !isFixed(node)) asksAside = true;
    if (!stretch || !hasFormulas || step !== was || away()) return;
    askedOfWritten(node);
    stretch.conditions.push({ node, outcome, key: place(f, i) });
  };
  // An object of constants in a literal has no number until it is read.
  shadowEyes.numbered = (was, v) => {
    if (!stretch) return;
    stretch.ends.numbered(was, v);
    const placeOf = (place) => (place.startsWith(`${was.id}.`) ? `${v.id}${place.slice(place.indexOf('.'))}` : place);
    const writes = [...stretch.writes].map(([place, w]) => [placeOf(place), w.v === was ? { ...w, v } : w]);
    stretch.writes = new Map(writes);
  };
  // Taking from an empty list leaves its length as it is. That is another way than taking what is there.
  shadowEyes.empty = (length) => {
    if (stretch && !away()) stretch.conditions.push({ node: length, outcome: false, key: 'empty' });
  };
  // How long a list is afterwards hangs on how many entries are taken: another number is another way.
  shadowEyes.takesAsMany = (count) => {
    if (stretch && !away()) stretch.conditions.push(isThat(count));
  };
  shadowEyes.isOwnList = (list) =>
    !!stretch && !away() && stretch.ends.isFixed(list, shadow.lengthOf(list), stretch.calls);
  shadowEyes.write = (cell, node, object, key, was) => {
    if (sinceEnd && !step) wasBusy();
    if (!step && (node.op !== 'const' || inputs.has(node))) madeIn.delete(object.v?.id);
    if (!step && !isScope(object.v) && (isUnsaid(node) || inputs.isOpen(node) || !isSaid(node)))
      unsaid.add(object.v?.id);
    if (changes && cell) saw(object, key, node.v, true);
    copied.write(object, key, node, bytecode?.name);
    if (first && cell) unproven.write(cell, node, object, key, !run && !isLater);
    if (first && cell) incoming.write(cell, node, object, !run && !isLater);
    if (first && cell && step && !away() && isScope(object.v)) functions.wrote(cell, node);
    if (cell && isSetUp()) before.write(cell, node, object.v, key.v);
    if (cell) for (const flow of bothFlows) flow.write(node, object, key);
    // A program that writes something of its input into itself is another one for another input.
    const isOwn = step && !isNote(object) && isProgram(object.v, { args: [object, key] });
    if (isOwn && !away()) asksIfGiven([key, node]);
    // The bytes of a program can be written through another view of them. Which of them that are is not worked out.
    const isBeside = step && !isOwn && object.v instanceof Ref && views.others(object.v).some((v) => isProgram(v));
    if (isBeside && !away() && asksIfGiven([key, node]) && !first) rewrittenBy.add(`a write to its ${object.v.about}`);
    if (first && isOwn) rewritten.put(object.v.id, key.v);
    if (cell && isScope(object.v)) workedOut.set(cell, isWorkedOut(node));
    if (cell && node.v instanceof Ref && !isCode(node.v) && !isScope(object.v)) putInside(object.v, node.v);
    if (literals.isTable(object)) return; // What it holds stands in the formula that reads it
    movedIn(object, key);
    if (node.v instanceof Ref && node.v.id && !isScope(object.v) && isIndex(key.v)) listed.add(node.v.id);
    if (!first && cell && isCode(node.v)) putsHandler(cell, object, key, node);
    if (cell && !isScope(object.v) && isIndex(key.v)) putElsewhere(node);
    else if (cell) puts(cell, node);
    if (counters.length) counted(placeName({ op: 'cell', args: [object, key] }, names), node);
    if (isBefore()) {
      inputs.write(cell, node, object);
      if (isScope(object.v))
        outside.write(cell, `${names.of(object.v)}.${key.v}`, node, names.runsOf(object.v), runs.length);
      else if (isStandardObject(node)) outside.set(cell, node);
      else outside.delete(cell);
    }
    if (was) {
      changes?.shortened(object.v, node.v, was);
      if (stretch) shortens(object.v, node.v, was);
    }
    if (run && object.v?.about === 'global') shadow.results.add(cell);
    if (stretch && !cell && !away() && object.v instanceof Ref) return void putUnnamed(object, key, node);
    if (!stretch || !cell) return;
    if (away()) {
      stretch.ends.lose(object.v);
      stretch.aside.push([cell, node.v, originOf(node) === OWN && !asksAside]);
      if (!began.has(cell)) began.set(cell, originOf(node));
      return;
    }
    if (first && run) handlers.wrote(cell, node.v, object);
    if (table && object.v === table && isCode(node.v)) asksIfGiven([key, placeIn(node)]);
    if (table && object.v === table && handlers.has(table, node.v)) {
      // One that was in the list before only gets another place there. The listing tells that, as any other effect.
      const isMoved = node.op === 'cell' && node.args[0].v === table;
      make(key, node, isMoved);
      stretch.writes.delete(cell);
      if (isMoved) {
        const since = stretch.calls.length;
        stretch.writes.set(cell, { node, target: [object, key], v: node.v, since, isHandler: true });
      }
      return;
    }
    if (isScope(object.v)) {
      const name = `${names.of(object.v)}.${key.v}`;
      run.scopes.set(name, object.v.id);
      chooses({ op: 'cell', args: [object, key] }, node);
      stretch.writes.delete(name); // The order says what came before a call that looks into a list
      stretch.writes.set(name, { node, v: node.v, since: stretch.calls.length });
      return;
    }
    // Two writes can meet in one place in another step, and then the later one has to win.
    if (hasFormulas) meet(object, key, true);
    if (object.v.what === 'Array') {
      if (typeof key.v === 'number') stretch.ends.put(object.v, cell, key, shadow.lengthOf(object.v));
      if (key.v === 'length')
        for (const gone of stretch.ends.cut(object.v, node, stretch.calls)) stretch.writes.delete(gone);
    }
    lookedAt(cell, object.v);
    stretch.writes.delete(cell);
    const { calls, looks } = stretch;
    stretch.writes.set(cell, { node, target: [object, key], v: node.v, since: calls.length, looks: looks.length });
  };
  // `a[1] = x; t = a.join(); a[1] = 9; a.push(x)`: the call is written where its result is used, and there the list
  // holds what came later already. So it becomes a step in front of the next write into what it was given. If another
  // call came since, its place is not known.
  const lookedAt = (cell, object) => {
    const earlier = stretch.writes.get(cell);
    const { calls, looks, seen } = stretch;
    const gets = (node) => canSee(node, inside, (v) => v === object);
    const those = looks.filter(({ node }) => gets(node));
    if (!those.length || those.some(({ since }) => since !== calls.length)) {
      // A call that is a step anyway saw what was there before. One that was not given the object can have it from
      // elsewhere, unless only the interpreter has it: src/instructions.js knows that.
      const between = earlier ? calls.slice(earlier.since) : [];
      if (between.some(gets)) seen.push([cell, { ...earlier, isSeen: true }]);
      else if (!between.every((c) => isMaking(c) || hasFailed(c))) seen.push([cell, { ...earlier, isSeen: PERHAPS }]);
      return;
    }
    if (earlier && looks.indexOf(those.at(-1)) >= earlier.looks) seen.push([cell, { ...earlier, isSeen: true }]);
    makeSteps(those);
  };
  const makeSteps = (those) => {
    const { calls, looks, asSteps } = stretch;
    const written = new Set([...stretch.writes.values()].flatMap(({ target }) => (target ? [target[0].v] : [])));
    const isFirst = calls.every((c) => stretch.asFirst.has(c));
    for (const { node } of those) {
      asSteps.add(node);
      if (isFirst && !canSee(node, inside, (v) => written.has(v))) stretch.asFirst.add(node);
    }
    calls.push(...those.map(({ node }) => node));
    // How many calls were there before each write, now that these are gone from the list.
    const left = (count) => looks.slice(0, count).filter(({ node }) => !asSteps.has(node)).length;
    for (const w of stretch.writes.values()) w.looks = left(w.looks);
    stretch.looks = looks.filter(({ node }) => !asSteps.has(node));
  };
  // A call writes into a list. What looked at it before gave what the list held then.
  shadowEyes.rewrote = (node, ids) => {
    if (stretch?.calls.includes(node)) for (const id of ids) rewrites(node, id);
  };
  const rewrites = (node, id) => {
    const { asked, late, looks, moves, shifted, writes } = stretch;
    for (const [n, look] of looks.entries()) {
      if (!canSee(look.node, inside, (v) => v?.id === id)) continue;
      const written = new Set([...writes.values()].flatMap((w) => (w.target && !(w.looks > n) ? [w.target] : [])));
      late.push({ ...look, at: look.node.serial, written, isAsked: shifted.has(id) });
    }
    shifted.set(id, node);
    const isWritten = [...writes.values()].some(({ target }) => target?.[0].v?.id === id);
    if (asked.has(id) || isWritten) moves.add(node);
  };
  // `o.m = x; if (o.hasOwnProperty('m')) …`: conditions are asked at the beginning of an instruction, so a call that
  // looks at what was written before it has to be a step for that.
  const askedOfWritten = (asked) => {
    const { calls, looks, writes } = stretch;
    if (!looks.length) return;
    const written = new Set([...writes.values()].flatMap(({ target }) => (target ? [target[0].v] : [])));
    const those = looks.filter(({ node }) => canSee(node, inside, (v) => written.has(v)) && contains(asked, node));
    if (those.every(({ since }) => since === calls.length)) makeSteps(those);
  };
  // Whether the instruction itself took away what was there. What it finds behind that says nothing of the time before.
  const hasGone = ({ id }, key) => typeof key === 'number' && key >= stretch.shorter?.get(id)?.from;
  // Whether an entry lies where the instruction took another one off, with a built-in function as well: what is there
  // now was moved or put there since.
  const wasTaken = ({ id }, key) => typeof key === 'number' && key >= stretch.shortest.get(id);
  // How short a list was in an instruction, and how long before that.
  const shortens = ({ id }, now, was) => {
    stretch.shortest.set(id, Math.min(now, stretch.shortest.get(id) ?? now));
    const told = stretch.changed?.get(id);
    if (told) return void told.push((n) => states.shorten(id, { from: now, to: was }, run.index, n));
    stretch.shorter ??= new Map();
    const { from, to } = stretch.shorter.get(id) ?? { from: now, to: was };
    stretch.shorter.set(id, { from: Math.min(from, now), to: Math.max(to, was) });
  };
  // `object[[]] = 0`: the name is what the key gives as a text, and only the browser knows it. A symbol is a name of
  // its own, so everything else in the object stays as it was.
  const putUnnamed = (object, key, node) => {
    if (!isSymbol(key)) stretch.unnamed.add(object.v.id);
    const name = unnamedPlace(object.v, key.v);
    stretch.writes.delete(name);
    stretch.writes.set(name, { node, target: [object, key], v: node.v, since: stretch.calls.length, isUnnamed: true });
  };
  shadowEyes.isChosen = isChosen;
  const chooses = (place, node) => {
    if (!first || !isCode(node.v) || isFixed(node)) return;
    const from = variableOf(node);
    if (from ? chosen.has(from) : !isNamed(node)) chosen.add(variableOf(place));
  };
  // Where no loop is around the place that picks a handler, the function that it stands in calls itself. It begins then
  // like a round of a loop: `p = 0` in front of it is what was there, and no number of the first instruction.
  const again = new Set(dispatch.heads.size ? [] : [...dispatch.places].map((at) => Number(at.split(':')[1])));
  shadowEyes.enter = (f, caller, passed) => {
    if (!step && again.has(f.code.number)) shadow.cut();
    for (const node of passed) if (node) passedOn.set(node, true);
    if (first) unproven.enter(f, passed, !run && !isLater);
    if (first) incoming.enter(f, caller, passed, !run && !isLater);
    if (isSetUp()) before.enter(f, caller, passed);
    for (const flow of bothFlows) flow.enter(f, passed, !run && !isLater);
    if (first) ran.add(`${f.code.script}:${f.code.start}`);
    if (f.outside && !caller.outside) strangers.add(f.id);
    if (stretch && f.outside && !caller.outside) {
      asideBefore.set(f.id, stretch.aside.length);
      asksAside = false;
    }
    if (step) first ? functions.enter(f, caller) : functions.marks(f, caller);
    if (stretch && caller?.call && !caller.outside) seesEntry(caller.call, f.given);
    if (first && caller?.outside) copies.isBusy(caller.code);
    if (!isBefore()) return;
    inputs.enter(f, caller, passed);
    outside.enter(f);
    passed.forEach((node, n) => n && node && outside.put(f, `f${f.code.number}.a${n - 1}`, node));
  };
  // What the classes of the interpreter were seen not to have: Map class -> names. The code cannot know it otherwise.
  const lacks = new Map();
  const classOf = new Map(); // Number of an object that an instruction made -> its class
  shadowEyes.surprise = (object, key, v, isNew) => {
    if (first && !isNew) unproven.spoil(object.v, key.v);
    if (isNew && v === undefined && typeof key.v === 'string') lacks.get(classOf.get(object.v?.id))?.add(key.v);
  };
  shadowEyes.lost = (name, node) => {
    if (first) unproven.forget();
    if (!node || !stretch || away()) return;
    const f = { op: 'given', args: [], v: OTHER, what: `where ${name} is written to` };
    stretch.writes.set(`with ${name}`, { node: f, v: OTHER, since: stretch.calls.length });
  };
  shadowEyes.aged = (node, was) => isBefore() && inputs.aged(node, was);
  shadowEyes.counts = (node, f, i) => {
    if (first) unproven.counts(node, place(f, i), variableOf(node));
    if (flows) flows.counts.asks(place(f, i), [node]);
  };
  // `s.push(add(...s.pop(), 1))`: V8 keeps `s` in a register of its own while the loop over the list runs. As long as
  // no instruction writes the variable, that is one more name for the same object.
  const sameAs = new Map();
  const steadyOf = (node) => {
    if (first || !(node.v instanceof Ref) || isCode(node.v)) return null;
    const place = variableOf(node);
    return place && !eachStep.wasWritten(place) ? node : null;
  };
  shadowEyes.put = (f, name, node) => {
    if (first) unproven.put(f, name, node);
    if (first) incoming.put(f, name, node);
    if (isSetUp()) before.put(f, name, node);
    for (const flow of bothFlows) flow.put(f, name, node);
    if (name === register && f.code.number === dispatch.code) hasMoved = true;
    if (isBefore()) {
      inputs.put(f, name);
      outside.put(f, registerName(f.code.number, name), node);
    }
    puts(registerName(f.code.number, name), node);
    if (counters.length) counted(registerName(f.code.number, name), node);
    if (!stretch || node.v === OTHER || f.outside) return;
    if (first && isCode(node.v)) chooses({ op: 'reg', code: f.code.number, name }, node);
    const steady = steadyOf(node);
    if (steady) sameAs.set(registerName(f.code.number, name), steady);
    else sameAs.delete(registerName(f.code.number, name));
    const holder = registerName(f.code.number, name);
    stretch.writes.delete(holder);
    stretch.writes.set(holder, { node, v: node.v, since: stretch.calls.length });
  };
  // What a function of a handler reads by itself was there before the instruction, unless that wrote it.
  const sees = ({ op, cell, from, v }, object, key) => {
    if (op !== 'cell' || !cell || from || v === OTHER || !isKept(object, key) || isWritten(cell)) return;
    if (wasTaken(object.v, key.v)) return;
    if (!stretch.reads.has(cell)) stretch.reads.set(cell, v);
  };
  const isWritten = (cell) => stretch.writes.has(cell) || stretch.aside.some(([place]) => place === cell);
  // `list.some(f)` reads the list without a word in the trace, but f gets what it read.
  const seesEntry = (call, [, ...given]) => {
    const { callee, args, name } = call;
    const receiver = name === 'from' ? args[0] : call.receiver;
    if (callee?.v?.what !== 'native' || !/^(Array|typed)$/.test(receiver?.v?.what)) return;
    if (!/^(forEach|from|map|flatMap|filter|find(Last)?(Index)?|some|every|reduce(Right)?)$/.test(name)) return;
    const isReduce = name.startsWith('reduce');
    const isBackward = /Last|Right/.test(name);
    const length = shadow.lengthOf(receiver.v);
    if (isBackward && length === undefined) return;
    const see = (n, at) => {
      const key = isBackward ? length - 1 - n : n;
      const cell = `${receiver.v.id}.${key}`;
      if (wasTaken(receiver.v, key)) return;
      if (at < given.length && given[at] !== OTHER && !isWritten(cell) && !stretch.reads.has(cell))
        stretch.reads.set(cell, given[at]);
    };
    const rounds = (call.rounds = (call.rounds ?? -1) + 1);
    const isLate = isReduce && args.length < 2; // The first entry is what it begins with
    if (isLate && !rounds) see(0, 0);
    const at = Number(isReduce); // Of the entry, behind what was gathered so far
    const place = given[at + 1];
    const told = isBackward ? length - 1 - place : place;
    see(Number.isInteger(place) ? told : rounds + Number(isLate), at);
  };
  // The lists that a function made, for the program that begins in it. Its loop makes others, which are none of these.
  // What the interpreter was called with is another thing the next time, also where the script says it: `vm(6)`.
  const entryOf = (held, isPassed) =>
    held && { v: held.v, isSaid: !isPassed && !!held.node && isSaid(held.node) && !inputs.isOpen(held.node) };
  const listMade = ({ name, kind, v, isPassed }, f) => {
    if (name !== 'fresh' || (kind !== 'array' && kind !== 'list') || !(v instanceof Ref)) return;
    f.lists ??= [];
    if (f.lists.length < MOST_LISTS) f.lists.push({ v, isPassed });
  };
  // What an instruction makes with a constructor is a new object each time, and so is a function that nobody called. If
  // it ran it is known by its code: a handler, a function of the program, or one that the interpreter has for itself.
  shadowEyes.isNew = ({ what, about }) =>
    !!stretch && !away() && !(what === 'function' && (first || (ran.has(about) && !copies.isCopied(about))));
  shadowEyes.call = (node, f) => {
    listMade(node, f);
    if (first && f.outside && node.name !== 'fresh') copies.isBusy(f.code);
    if (sinceEnd && !step) wasBusy();
    if (changes) changedBy(node, f);
    copied.call(node, f);
    if (stretch && !f.outside) literals.made(node, f);
    if (!step && node.name === 'fresh' && node.v instanceof Ref && madeIn.size < MOST_MADE) madeIn.set(node.v.id, f.id);
    if (step && node.name === 'fresh' && /^(instance|function)$/.test(node.kind)) {
      const by = node.by ?? node.kind;
      classOf.set(node.v?.id, by);
      if (!lacks.has(by)) lacks.set(by, new Set());
    }
    const isNewList = node.name === 'fresh' && node.kind === 'array' && !node.args.length;
    if (isNewList && stretch && !away() && node.v instanceof Ref) stretch.ends.made(node.v, node.length);
    if (step && !away()) movesHandlers(node);
    if (step && !away()) rewritesByCall(node);
    if (first) unproven.call(node, (list) => shadow.entriesOf(list));
    if (isSetUp()) before.call(node);
    const was = step;
    call(node);
    if (step !== was) return picked(node, node.args[0]);
    if (!stretch || f.outside) return;
    if (!node.pure) stretch.calls.push(node);
    else if (givenTo(node).some((v) => v instanceof Ref)) stretch.looks.push({ node, since: stretch.calls.length });
  };
  // A function with a loop, such as one that reads a number bit by bit, can be called more than once by one handler.
  // What comes behind the loop depends on the call, so the calls that lead to it belong to its name.
  const calledFrom = (f) => {
    const { frames } = shadow;
    const calls = [];
    for (let n = frames.lastIndexOf(f) - 1; n >= 0 && f.id !== run.frame; n--) {
      const { id, code, last } = frames[n];
      const call = `<${code.number}:${last.offset}`;
      if (calls.includes(call)) break; // One that calls itself
      calls.push(call);
      if (id === run.frame) break;
    }
    return calls.join('');
  };
  shadowEyes.head = (f, offset) => {
    if (f.outside && step) return;
    const head = `${f.code.number}:${offset}`;
    if (!step) sinceEnd?.heads.add(head);
    // The number of the first instruction can have been read before the loop.
    if (dispatch.heads.has(head) && (step || dispatch.isKept)) return;
    if (step) {
      const at = head + calledFrom(f);
      if (first) eachStep.goesRound(at, [...stretch.writes.keys()].filter(isRegister));
      close(null, at);
      stretch = new Stretch(at, counter, new Map([...sameAs].filter(([name]) => !eachStep.changesInLoops(name))));
    }
    shadow.cut(new KeptNode(opcodeNode)); // Which instruction this is does not change while it runs.
  };
  // The outermost function is over: this is what the script gave, or a function that the browser called.
  const endWith = ({ last, acc }) => {
    if (parts || last?.name !== 'Return') return; // Of parts nobody knows which run it was
    for (let n = runs.length - 1; n >= 0 && !('end' in runs[n]); n--) runs[n].end = acc.v;
  };
  shadowEyes.leave = (frame, caller) => {
    if (isBefore()) inputs.leave(frame, caller);
    outside.leave(frame);
    if (frame.started) frame.started.got = frame.acc.v;
    if (!caller) endWith(frame);
    if (!step || frame.id !== run.frame) {
      // What a function such as sort() gives belongs to who called it, and not to the last function that it called.
      if (caller) [running, bytecode] = [caller, caller.last];
      return;
    }
    run.gave = frame.acc.v;
    const left = between.get(run);
    finish({ returned: frame.acc });
    if (!waiting.length) return;
    resume();
    // The handler that started it goes on with what it got.
    for (const f of [...left, frame]) f.outside = true;
  };
  const readParts = () => {
    for (const { state, end } of parts) {
      shadow.steps = state.steps; // What a constant is can hang on when it was written for the last time
      shadow.begin(state).run(stepsOf(records).subarray(0, end), Infinity, state.position);
      if (end === Infinity) break;
      // Its last instruction goes on behind the end, so nothing is said about it.
      if (run) run.until = shadow.steps;
      step = stretch = run = ended = keyed = written = null;
      waiting.length = 0;
      isLater = true;
      unsure = undefined;
      hasMoved = false;
      counter = upcoming = undefined;
      held.clear();
    }
  };
  const until = Math.min(most, lastStep(records));
  const read = () => {
    if (part) shadow.begin(part.state).run(stepsOf(records), part.steps, part.state.position);
    else if (parts) readParts();
    else shadow.run(stepsOf(records), until);
  };
  const stopped = readUntil(records, shadow, read, limits);
  if (shadow.frames.length && !stopped) endWith(shadow.frames[0]); // The last one has nothing behind it to end it
  if (stopped || until < Infinity) unsure = step; // The rest of it was not read
  finish(null);
  giveOneName(steps);
  nameOutputs(steps, runs);
  const variables = namesOfVariables(records, runs);
  const programs = programsOf(records); // Copies of what the interpreter read, the newest last
  states?.done();
  const result = {
    dispatch,
    position: positionNode,
    unproven,
    incoming,
    before,
    flows,
    rewritten,
    eachStep,
    states,
    variables,
    programs,
    steps,
    cut: total + joinedOn, // How many there are. Of a very long program not all get formulas
    runs,
    total: shadow.steps, // Bytecodes of the whole script
    ended: stopped, // Words for why the rest of the trace is missing, see src/limit.js
    read: Math.max(0, shadow.steps - shadow.skipped - 1), // Steps that were read whole
    unseen: shadow.unseen,
    onlyAdded: [...added.difference(joined)], // Opcodes with a sum that was seen with numbers only, and never proven so
    globals,
    // Whether a function is one of those that carry out the instructions.
    isHandler: (v) => handlers.wasPicked(v),
    strangers,
    isOwnPicked: copies.isOwnPicked,
    unfollowed: [...unfollowed],
    rewrittenBy: [...rewrittenBy],
    views,
    listed,
    picked: inputs.chosen,
    began,
    literalOf: (id) => copied.siteOf(id),
    nameOf: (v) => names.of(v), // In the formulas
    made,
    evaluated,
    versions,
    codes: shadow.codes,
    textOf: functionTexts(records, shadow.codes),
    makers: functions.texts(),
    // What none of them has
    lacks: [...lacks.values()].reduce((all, names) => all?.intersection(names) ?? names, null),
    names: names.given,
  };
  // What is given back has functions of this pass in it, and each of them holds all that is named here: every value of
  // the trace, which the next pass and the explanation would have beside their own.
  open = shadow.frames.map(({ id }) => ({ id }));
  shadow = outside = inputs = kept = shared = changes = running = bytecode = null;
  run = step = stretch = ended = sinceEnd = opcodeNode = keyed = written = null;
  return result;
}
// What the script calls the variables that closures share: Map name in the formulas -> name in the script.
function namesOfVariables(records, runs) {
  const scopes = new Map(); // Number of the scope -> its names by slot
  for (const { kind, fields: f } of records) if (kind === 'ContextNames') scopes.set(`c${f.object}`, new Map(JSON.parse(f.value))); // prettier-ignore
  const variables = new Map();
  for (const { scopes: own } of runs) {
    for (const [name, scope] of own) {
      const called = scopes.get(scope)?.get(Number(name.slice(name.lastIndexOf('.') + 1)));
      if (called) variables.set(name, called);
    }
  }
  return variables;
}
const MOST_PARTS = 12_000; // Of a formula: eight reads with a key that moves on at each need about 8,000
const MOST_TOGETHER = 100_000; // Of all formulas of one step. A loop of a page that is no VM can make millions
const DEEPEST = 200;
const ALWAYS = 0.95; // Of all fetches
const FULL = 0.6; // Of the memory. Then later steps get no formulas, and what they wrote is still known
const BETWEEN = 256; // Steps between two times that this is asked
const ATOMS = new Set(['threw', 'to', 'var', 'cell', 'char', 'call', 'result', 'given', 'object', 'op', 'at']);
const hasAtom = (f) => [...walk(f)].some(([op]) => ATOMS.has(op));
