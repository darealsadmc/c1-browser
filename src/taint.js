// Follows values from what the browser told a script to what the script handed out, over a recording of every
// bytecode (engine/v8/steps.h). docs/TAINT.md says what is followed and what is not.
//
// Nothing is guessed: a text is only split into pieces when the pieces put together give exactly the text V8 had.
// Otherwise the whole text counts as made of everything that went into it.
import { Buffer } from './platform.js';
import { patternOf } from './patterns.js';
import { outputsOf, row, ruleOf } from './bytecodes.js';
import { followFrom } from './core.js';
import { parsedJson } from './exact-json.js';
import { OTHER, Ref, Shadow, isCode, isSame, stepsOf } from './shadow.js';
import { Bytes, kindOfClass, kindOfMethod, widthOf } from './taint-bytes.js';
import { Lists, cutPlace, picked, placeIn, placeOf } from './taint-lists.js';
import { TooMuch, begins, filled, spend, untilLimit, withLimit } from './limit.js';
import { unwatchedNote } from './step-threads.js';
import * as known from './taint-names.js';
import { INTRINSIC, Promises } from './taint-promises.js';
import { NOTHING_FROM as NONE, addKid, fromBase64, join, kidsIn, letterwise, placesOf, plain, replaced, toBase64, unescaped, written } from './text-parts.js'; // prettier-ignore

const NOTHING = new Set();
const STRENGTH = { value: 3, maybe: 2, choice: 1 };
const BLOCK = 100; // Texts in a row between two that keep a list of their letters
const DEEPEST = 400; // Texts made of texts, apart from those in a row
const NESTED = 300; // Texts made of characters of texts made of characters...
const MOST_PARTS = 2000; // Entries of a list that was made of a text
const MOST_FILLED = 1 << 16; // Elements that one call writes, one after the other
const MOST_OPEN = 1_000_000; // Values that wait for their sources at the same time, about 300 MB
const STOPPED = 'unknown: stopped, more sources may exist';
// The interface of an object of the browser, such as Navigator.
const interfaceOf = (v) => (v instanceof Ref && v.what === 'object' ? v.about : '');
const VARIABLES = 'global'; // What src/shadow.js calls the object of the variables of the page
// Whether a variable of this name holds the object whose properties the variables are. No page can put something else
// into window. The hook does not always know the interface of that object, so none is asked for. The name self is free.
const isPage = (name, v) =>
  v instanceof Ref &&
  v.what === 'object' &&
  (/^(globalThis|this|window)$/.test(name) || (name === 'self' && /^(Window|\w*GlobalScope|)$/.test(v.about)));
const canIterate = (v) => typeof v === 'string' || isList(v);
const isNative = (v) => v instanceof Ref && v.what === 'native';
const isList = (v) => v instanceof Ref && /^(Array|typed)$/.test(v.what);
// An object that belongs to the script or the language, and not to the browser.
const isPlain = (v) =>
  v instanceof Ref &&
  (/^(Array|typed)$/.test(v.what) || (v.what === 'object' && (!v.about || known.HOLDS.test(v.about))));

// Records of one thread: numbers of functions and objects are only valid inside it.
export const threadsOf = (records) => [
  ...new Set(records.filter((r) => r.kind === 'Steps').map((r) => `${r.process}:${r.stream}`)),
];

// What reached the outside. Each: { step, to, argument, path, pieces }, `pieces`: [{ text, from }] in order. `from`
// maps the name of each source to 'value' (it went into the calculation), 'choice' (it only picked what was read) or
// 'maybe' (something in the same object is made of it, and the trace does not tell whether this is).
// `calls`: how often something was handed to the outside at all, also constants. `odd` and `unhandled`: results that
// came out differently on paper, and bytecodes nobody knows. `stopped`: a value had more sources than were looked
// for.
// With any of these, the answer can lack something.
// `read`: source -> the steps at which it was read.
//
// `wanted(handed)` picks those whose pieces also get `steps`: the steps of V8, in order, that made this piece or
// something else of nothing but its sources. That costs memory, so it is only noted when it is asked for. `most`: how
// many values may wait for their sources at the same time. `watch` is told what happens, as Taint says, and before
// that begin(taint). `ended`, in words, says where it stopped when a trace needs more memory or time than `limits` of
// src/limit.js allow. What was handed out before that is all there.
//
// The core answers when it is there, for all who neither watch, choose nor set an end of their own.
export function follow(records, thread = threadsOf(records)[0], options = {}) {
  const mine = records.filter((r) => `${r.process}:${r.stream}` === thread);
  const { wanted, watch, limits, most } = options;
  const isAlone = !wanted && !watch && !limits;
  return (isAlone && followFrom(mine, { most })) || followInJavaScript(mine, options);
}
/**
 * What the core says to whoever wants more than the values: `asks` and `vm` as followFrom() of src/core.js takes them,
 * `limits` as follow(). Null without a core: then followInJavaScript() is watched for the same.
 */
export function followInCore(records, thread, { limits, ...asked }) {
  const mine = records.filter((r) => `${r.process}:${r.stream}` === thread);
  try {
    return withLimit(
      () => 'a text that was handed out',
      () => followFrom(mine, asked),
      limits,
    );
  } catch (e) {
    if (!(e instanceof TooMuch)) throw e;
    return { handed: [], found: [], odd: 0, ended: e.message };
  }
}
/** The same for the records of one thread, and never from the core. */
export function followInJavaScript(mine, { wanted, most = MOST_OPEN, watch, limits } = {}) {
  const taint = new Taint(mine, wanted, most, watch);
  watch?.begin(taint);
  const { shadow } = taint;
  begins('following values');
  const ended = untilLimit(
    () => shadow.where,
    () => shadow.run(stepsOf(mine)),
    limits,
  );
  const { handed, calls, read, stopped } = taint;
  const { steps, odd, unhandled, unwatched } = shadow;
  return {
    handed,
    calls,
    read,
    steps,
    stopped,
    odd,
    unhandled: Object.fromEntries(unhandled),
    unwatched,
    ...(ended && { ended }),
  };
}

// Why an answer can lack something, one sentence each. "Nothing left" is only true when this is empty.
export function doubts(records, runs) {
  const out = [];
  for (const { thread, odd, unhandled, unwatched, stopped, handed, ended } of runs) {
    const names = Object.keys(unhandled);

    if (ended) out.push(ended);
    if (names.length) out.push(`bytecodes that C1 does not know ran: ${names.join(', ')}`);
    if (stopped) out.push('the search for sources was stopped, more sources may exist');
    if (odd) out.push(`${odd} results came out differently than in V8, so their sources can be wrong`);
    const mine = records.filter((r) => `${r.process}:${r.stream}` === thread);
    const note = unwatchedNote(mine, unwatched);
    if (note) out.unshift(note);
    const scripts = new Set(mine.filter((r) => r.kind === 'FunctionCode').map((r) => r.fields.script));
    const byIt = ({ fields: f }) => f.stack?.some(({ script }) => scripts.has(script));
    const requests = mine.filter((r) => r.kind === 'RequestStart' && byIt(r)).length;
    if (requests && !handed.length)
      out.push(`the script made ${requests} requests, and no reading was found in anything it handed out`);
  }
  return out;
}

// A literal, or `new` of a class of the browser: src/shadow.js shows them as calls.
const isNew = ({ op, name }) => op === 'call' && (name === 'fresh' || name === 'new');
// Nodes of this file. A source is a place the browser told something, an unknown is one that nobody saw being
// written.
const made = (args, name = '') => ({ op: 'made', name, args: args.filter(Boolean), v: OTHER });
// Several reasons for one object: what they were made of counts, and not once more what the object itself holds.
const together = (args) => ({ op: 'together', args, v: OTHER });
// One entry of something that is made of `node`. `sure`: the sources that every entry has.
const maybe = (node, sure = NOTHING) => ({ op: 'maybe', args: [node], v: OTHER, sure });
// A piece of a text that the script took apart.
const partOf = (text, start, v) => ({ op: 'part', args: [text], start, v });
const source = (name) => ({ op: 'source', args: [], v: OTHER, name });
const unknown = (what) => source(`unknown: ${what}`);
const SOME_OBJECT = unknown('a field of an object');
const SOME_FUNCTION = unknown('a function');
const CONSTANT = { op: 'fixed', args: [], v: OTHER, from: NONE };
const JOINED = Symbol('joined');

// `watch` may have load, write, put, call, at, branch, enter and leave, as src/shadow.js calls them, and
// hand(handed, node) for what goes to the outside, or constant(handed, node) when no reading is in it.
// src/source-slice.js uses it to keep the order of what happened.
// nameOf(node) may give a value a name of its own: then it is a source, and what it was made of is not asked for.
export class Taint {
  handed = [];
  calls = 0;
  stopped = false; // Whether something had too many sources to look for all of them
  read = new Map(); // Name of a source -> the V8 steps at which it was read
  #when = new WeakMap();
  #fields = new Map(); // Object -> key -> node, as the script wrote them
  #lists = new Lists(this.#fields);
  #names = new Map(); // Object -> name of a field -> the sources of that name
  #symbols = new Map(); // Object -> what was written under symbols and private names
  #holds = new Map(); // Object -> objects that were put into it by built-in calls
  // Object -> { whole, entry }: the built-in calls that made it or could have changed it. `whole` is for all that it
  // holds together, `entry` for one entry that nobody saw being written.
  #touched = new Map();
  #language = new Set(); // Math, JSON and the like
  #born = new Set(); // Objects that were made while the script was watched: what they hold is known
  #raw = new Bytes(); // Which byte holds what, for buffers that were made while the script was watched
  #bytes = new Map(); // Any other typed array or buffer -> { node }, one for all that share their bytes
  #parents = new Set(); // Objects others can inherit from
  #dates = new Set();
  #watched; // Functions whose code is in the recording, as "script:start"
  #by = new WeakMap(); // A read nobody wrote here -> what it was made of
  #seen = new WeakSet();
  #page = null; // Number of the object whose properties are the variables of the page
  #underOther = new WeakSet(); // Reads of such a variable that the script wrote under its other name
  #back = new WeakMap(); // Call -> what functions of the script gave while it ran
  #answers = new WeakMap(); // Call -> the same, one node for each time the function ran
  #promises = new Promises();
  #patterns = new Map(); // RegExp -> { source, flags }
  #got = new WeakMap(); // Call that gives one entry of an object -> { from, key }
  #targets = new WeakMap();
  #sources = new WeakMap();
  #letters = new WeakMap(); // Text -> the sources of each of its characters
  #starts = new WeakMap(); // Text -> where each letter begins that `for of` gives
  #thrown = null;
  #caught = new Map(); // Value -> node, for the variable of a `catch`
  #nested = 0;
  #wanted;
  #most;
  #watch;
  #splitting = new Set();
  // With `wanted` only: text -> what it was put together of, see kidsOf(). Object -> key -> the step in which the
  // script wrote it. Object -> the step in which it was made.
  #kids = new WeakMap();
  #counts = new Map(); // List or bytes -> what chose how many entries they have, and none of the entries
  #chosenNames = new Map(); // Object -> pattern of the names that a reading chose for a write -> { fits, by, since }
  #around = new Map(); // Object -> what was written to one of those in it, see #wroteInOneOf()
  #shared = new Set(); // Objects of which nobody knows whether something was written to them
  #plain = new WeakMap(); // The first read of a place -> the same without what chose the place, see heldBy()
  #wrote = new Map();
  #madeAt = new Map();
  #unsplit = new WeakMap(); // Sources of a text that was put together, nobody knows how -> the length of that text

  constructor(records, wanted, most, watch = {}) {
    this.#wanted = wanted;
    this.#watch = watch;
    this.#most = most;
    this.#watched = new Set(
      records.filter((r) => r.kind === 'FunctionCode').map(({ fields: f }) => `${f.script}:${f.function}`),
    );
    const seen = (node) => {
      if (wanted) node.step ??= this.shadow.steps;
    };
    this.shadow = new Shadow(records, {
      load: (node, object, key) => {
        seen(node);
        this.#load(node, object, key);
        watch.load?.(node, object, key);
      },
      write: (cell, node, object, key) => {
        seen(node);
        this.#write(node, object, key);
        watch.write?.(node, object, key);
      },
      put: (frame, name, node) => {
        seen(node);
        this.#parameter(frame, node, name);
        watch.put?.(node);
      },
      call: (node, frame) => {
        seen(node);
        this.#call(node, frame);
        watch.call?.(node, frame);
      },
      at: (step, frame, instruction) => {
        seen(frame.acc); // Now, because a result that is returned is kept by nobody but the caller
        this.#at(frame, instruction);
        watch.at?.(frame, instruction);
      },
      enter: (frame, caller, passed) => {
        watch.enter?.(frame, caller, passed);
        frame.passed = passed;
        frame.spread = passed.list ?? spreadBy(caller?.call);
        frame.each = this.#each(frame, caller);
        if (!caller && this.#promises.hasReactions(frame.code)) frame.each = { reacts: true };
      },
      leave: (gone, caller) => {
        this.#leave(gone, caller);
        watch.leave?.(gone, caller);
      },
      branch: watch.branch,
      everyRead: true,
      caught: (frame) => this.#catch(frame),
      runsWith: (generators, v) => this.#promises.runsWith(generators, v),
      oneOf: (nodes) => this.#oneOf(nodes),
      isShared: (v) => Boolean(this.#raw.viewOf(v)?.store.isShared) || this.#isOpen(v),
      isAsked: (v) => Boolean(this.#ownerOf(v)),
    });
  }

  // What the browser told here, or null; what a value nobody wrote was made of; and the function that really ran.
  sourceAt = (node) => this.#own(node);
  makerOf = (node) => this.#by.get(node);
  /**
   * What a text was put together of: [{ node, start, end, map, put }], or undefined when nobody knows. `start` and
   * `end` are characters of the text. `map` turns characters behind `start` into those of the piece, where it was
   * encoded.
   * `put` is the step in which the script wrote the piece into the object or list that became the text. A constant of a
   * literal has no node.
   */
  kidsOf(node) {
    if (typeof node.v !== 'string') return undefined;
    this.#chars(node);
    const under = !this.#kids.has(node) && this.#under(node); // One of a long row, see #climb()
    if (under) this.#kids.set(node, kidsIn(under.parts.map((n) => ({ text: String(n.v), node: n }))));
    return this.#kids.get(node);
  }
  /** The nearest other value with this text that went into `node`, or null when it is not among `most` values. */
  textIn(node, text, most) {
    const seen = new Set([node]);
    for (const next of seen) {
      if (next.v === text && next !== node) return next;
      for (const [input] of this.#inputs(next)) if (seen.size < most) seen.add(input);
    }
    return null;
  }
  /** Every reading that went into a value: [{ name, step, v }], or null when more than `most` values are behind it. */
  readsIn(node, most) {
    const out = [];
    const seen = new Set([node]);
    const stack = [node];
    while (stack.length) {
      spend();
      const top = stack.pop();
      if (!this.sources(top).size) continue;
      const name = this.#own(top);
      if (name) out.push({ name, step: this.#when.get(top), v: top.v });
      for (const [input] of this.#inputs(top)) {
        if (seen.has(input)) continue;
        if (seen.size >= most) return null;
        seen.add(input);
        stack.push(input);
      }
    }
    return out;
  }
  // Tells it what a value was made of that was passed where nobody could see it.
  explain = (node, from) => this.#by.set(node, made(from, 'element'));
  targetOf = (node) => this.#target(node);
  titleOf = (node) => this.#title(this.#target(node));

  // --- What happens, in the order in which it happens ---

  // A function gave something to a built-in or to a bytecode that ran it, such as a callback, a getter or toString().
  #leave(gone, caller) {
    if (gone.reaction && gone.last?.name === 'Return') this.#promises.gives(gone.reaction, gone.acc);
    if (!caller || !/^(Return|SuspendGenerator)$/.test(gone.last?.name)) return;
    caller.ran = true;
    const { callee, receiver, args, name } = caller.call ?? {};
    const isIt = (one) => one?.v?.what === 'function' && one.v.about === `${gone.code.script}:${gone.code.start}`;
    const called = [callee, ...(/^(call|apply)$/.test(name) ? [receiver, args[0]] : [])].find(isIt);
    if (called) gone.acc = this.#pickedIn(gone.acc, called); // Another function would have given something else
    if (called && called === callee) return;
    const own = this.sources(gone.acc);
    const { from, refs, sure, all } = (caller.back ??= { from: NONE, refs: [], sure: null, all: [], count: 0 });
    caller.back.count++;
    caller.back.latest = gone.acc;
    if (all.length <= MOST_PARTS) all.push(gone.acc);
    if (gone.acc.v instanceof Ref) refs.push(gone.acc);
    caller.back.from = union(from, own);
    caller.back.sure = both(sure, certain(own));
    // What reduce(), every() and the like give is what the last run gave, and a longer list has another last one.
    const count = callee?.v?.what === 'native' && this.#counts.get(receiver?.v?.id);
    if (count && gone.acc.v !== undefined) gone.acc = picked(gone.acc, count);
    // That there was a last run at all is what the ones before it decided.
    if (isNative(callee?.v) && known.ASKS.has(callee.v.about) && from.size)
      gone.acc = picked(gone.acc, fixed(asChoice(from)));
  }
  // A built-in runs this function for the entries of a list, Map or Set, or for the letters of a text: { of, at, some,
  // before }. `at` is which entry it is, if that is known, `some` stands for one of them, and `before` is what the last
  // run gave to reduce().
  #each({ code }, caller) {
    const { callee, receiver, args = [] } = caller?.call ?? {};
    if (!isNative(callee?.v)) return null;
    if (caller.call.name === 'new' && callee.v.about === 'Promise') {
      if (caller.opaque) caller.opaque.promise = caller.call;
      return { settles: caller.call };
    }
    if (/^replace(All)?$/.test(callee.v.about)) return this.#eachPlace(code, caller);
    // Array.from(list, f) and the like, or list.map(f)
    const { about } = callee.v;
    const isFrom = /^(from|groupBy)$/.test(about) && isNative(receiver?.v);
    const [of, { v } = {}] = isFrom ? args : [receiver, args[0]];
    if ((!isFrom && !Object.hasOwn(known.GIVES, about)) || !(isPlain(of?.v) || (isFrom && canIterate(of?.v))))
      return null;
    if (v?.what !== 'function' || v.about !== `${code.script}:${code.start}`) return null;
    const { count = 0, from = NONE, refs = [], latest } = caller.back ?? {};
    const inOrder = isFrom || known.EACH.has(about);
    const gives =
      isPlain(of.v) && !isList(of.v) && !isFrom ? ['entry', 'entry'] : (known.GIVES[about] ?? ['entry', 'at']);
    const each = { of, gives, some: maybe(made([of, args[1], fixed(from), ...refs])) };
    if (about === 'reduce') {
      const first = args.length > 1 ? 0 : 1;
      each.before = count ? latest : args[1];
      each.at = count + first;
    } else if (inOrder) each.at = count;
    return each;
  }
  // What the function is given that a built-in runs for the entries of something.
  #entryGiven(node, what, { of, at, some, before }) {
    if (what === 'at') this.#by.set(node, CONSTANT);
    if (what === 'before' && before && isSame(before.v, node.v)) this.#by.set(node, before);
    else if (what === 'before' && !before && at === 1 && this.#isAt(of.v, 0, node.v)) this.#tookFrom(node, of, 0);
    else if (what === 'entry' && at !== undefined && isList(of.v) && this.#isAt(of.v, at, node.v))
      this.#tookFrom(node, of, at);
    else if (what === 'entry' && at !== undefined && typeof of.v === 'string') this.#letterGiven(node, of, at);
    if (what === 'at' || node.v === undefined || this.#by.has(node)) return;
    this.#by.set(node, some);
    this.sources(some); // Now: it can hold something else later
    this.#adopt(node.v, some);
  }
  // Whether this entry of a list can be the one with this value. The functions that run a callback leave holes out, and
  // the trace does not tell where a list has some: then the callback is given a later one.
  #isAt(list, at, v) {
    if (this.#raw.viewOf(list)) return true;
    const field = this.#lists.at(list.id, at);
    if (field) return field.op === 'next' || isUnseen(field) || isSame(field.v, v);
    const fields = this.#fields.get(list.id) ?? NONE;
    if (fields.size > MOST_PARTS) return false; // Too many to look through each time: it is one of them
    for (const [n, one] of fields) if (n > at && isSame(one.v, v) && this.sources(one).size) return false;
    return true;
  }
  // An object that nobody has seen before, such as the pair that a Map gives, holds what is in the Map.
  #objectGiven(v, n, { of, gives, at, some }) {
    if (gives[n] !== 'entry' || !isPlain(v) || this.#known(v)) return;
    const isExact = at !== undefined && isList(of.v) && this.#isAt(of.v, at, v);
    this.sources(some);
    this.#adopt(v, isExact ? this.#held({ v }, of.v, { op: 'const', v: at }) : some);
  }
  #letterGiven(node, of, count) {
    if (!this.#starts.has(of)) {
      let at = 0;
      this.#starts.set(
        of,
        Array.from(of.v, (char) => (at += char.length) - char.length),
      );
    }
    const at = this.#starts.get(of)[count];
    if (at !== undefined && of.v.startsWith(node.v, at)) this.#by.set(node, partOf(of, at, node.v));
  }
  // The same for text.replace(what, f): { of, place }, the place in the text that it is given.
  #eachPlace({ script, start }, { call, back }) {
    const { callee, receiver, args } = call;
    const { v } = args[1] ?? {};
    if (typeof receiver?.v !== 'string' || v?.what !== 'function' || v.about !== `${script}:${start}`) return null;
    call.places ??= this.#placesIn(receiver.v, args[0], callee.v.about);
    const place = call.places?.[back?.count ?? 0];
    return place ? { of: receiver, place } : null;
  }
  // Where replace() finds something, or null. What it looks for picks the places, so it must not be made of a reading.
  #placesIn(text, what, name) {
    const pattern = typeof what?.v === 'string' ? what.v : this.#patterns.get(what?.v?.id);
    if (pattern === undefined || this.sources(made([what])).size) return null;
    return placesOf(text, pattern, name === 'replaceAll');
  }
  // It gets what was found, the groups, where that is, and the whole text.
  #placeGiven(node, number, { of, place: { start, end, groups } }) {
    const [from, to] = [[start, end], ...groups][number - 1] ?? [];
    if (from !== undefined && node.v === of.v.slice(from, to)) this.#by.set(node, partOf(of, from, node.v));
    else if (number === groups.length + 2 && node.v === start) this.#by.set(node, CONSTANT);
    else if (number === groups.length + 3 && node.v === of.v) this.#by.set(node, of);
  }
  // A parameter that no traced code gave directly can still be an entry of a list that is known.
  #parameter(frame, node, name) {
    const { each, passed } = frame;
    if (each?.settles && /^a[01]$/.test(name)) this.#promises.resolver(each.settles, node.v);
    if (each?.reacts && name === 'a0' && !frame.reaction) {
      frame.reaction = this.#promises.reaction(frame.code, node.v);
      this.#comesOut(node, frame.reaction?.nodes ?? []);
    }
    if (each?.settles || each?.reacts) return;
    const isLong = isGiven(node) && node.op === 'const' && /^a\d+$/.test(name);
    const [, number] = isLong ? [name, Number(name.slice(1)) + 1] : /^parameter (\d+)$/.exec(node.what) || [];
    if (number === undefined) {
      if (each?.gives && node.op === 'const' && /^a\d$/.test(name)) this.#objectGiven(node.v, Number(name[1]), each);
      return;
    }
    if (each?.place) {
      this.#placeGiven(node, Number(number), each);
      return;
    }
    if (each?.gives[number - 1]) this.#entryGiven(node, each.gives[number - 1], each);
    if (passed?.list && number >= passed.at) this.#took(node, passed.list.v, number - passed.at);
  }
  #takeBack(frame) {
    const { back } = frame;
    frame.back = null;
    return back ? [fixed(back.from), ...back.refs] : [];
  }
  #catch(frame) {
    frame.opaque = null;
    const { acc } = frame;
    // After an `await` that failed, it is the same node: nothing is made of itself.
    if (this.#thrown && this.#thrown !== acc && isSame(this.#thrown.v, acc.v)) this.#by.set(acc, this.#thrown);
    this.#thrown = null;
  }

  // Takes what a bytecode without a formula is given, and what it gave when the function goes on.
  #at(frame, instruction) {
    if (frame.opaque) this.#finish(frame, frame.opaque);
    else if (frame.back) this.#back.set(frame.acc, this.#takeBack(frame)); // `'' + object` runs its toString()
    frame.opaque = null;
    frame.back = null;
    frame.ran = false;
    const { name, operands } = instruction;
    if (name === 'Throw' || name === 'ReThrow') this.#thrown = frame.acc;
    if (ruleOf(name) !== 'made' && !/^(ToObject|ResumeGenerator|Construct\w*)$/.test(name)) return;
    const held = (register) => frame.regs.get(register)?.node;
    if (name === 'CreateCatchContext') this.#caught.set(held(operands[0]).v, held(operands[0]));
    const at = known.ROWS[name];
    const outputs = outputsOf(instruction);
    const listed = at === undefined ? [] : row(operands[at], operands[at + 1]);
    const single = operands.filter((o, n) => typeof o === 'string' && n !== at && !outputs.includes(o));
    const args = [...listed, ...single].map(held);
    // The function and its `this`, for the object of a generator.
    if (name === 'InvokeIntrinsic' && args[0]?.op === 'const' && args[0].v === OTHER) args.length = 0;
    if (known.READS_ACCUMULATOR.test(name)) args.push(frame.acc);
    const isNames = name === 'ForInNext' || name === 'ForInEnumerate';
    const node = isNames ? made([this.#namesOf(held(operands[0]))], name) : made(args, name);
    this.sources(node); // Now, as with a call: the objects can hold something else later
    const first = held(operands[0]);
    const { v } = first ?? {};
    frame.opaque = { instruction, node, outputs, first, listed: listed.map(held), last: args.at(-1) };
    if (!/^Construct/.test(name) || !isCode(v)) return;
    if (v.what !== 'native') return;
    if (known.PLAIN.test(v.about)) return;
    listed.forEach((r, n) => held(r) && this.#hand(`new ${v.about}`, held(r), n));
  }
  #finish(frame, opaque) {
    if (!frame.back && (this.#finishEntry(frame, opaque) || this.#finishAsync(frame, opaque))) return;
    const { node, outputs, first, listed, last } = opaque;
    const { name } = opaque.instruction;
    const { acc } = frame;
    const maker = first?.v;
    const all = made([node, ...this.#takeBack(frame)], name);
    for (const register of outputs) {
      const { node: out } = frame.regs.get(register) ?? {};
      if (out && isGiven(out) && name !== 'ResumeGenerator') this.#by.set(out, all);
    }
    if (isGiven(acc) && !isObject(acc.v)) this.#by.set(acc, all);
    const objects = node.args.filter(({ v }) => v instanceof Ref);
    // These can define getters or copy fields into an object they are given.
    if (/^(CallRuntime|CallJSRuntime|InvokeIntrinsic)/.test(name))
      for (const { v } of objects) if (isPlain(v)) this.#touch(v, all, maybe(all), objects);
    if (!(acc.v instanceof Ref) || isCode(acc.v)) return;
    const { id } = acc.v;
    if (name === 'CreateRegExpLiteral') {
      const [at, , flags] = opaque.instruction.operands;
      this.#patterns.set(id, patternOf(frame.code.constants[at], flags));
    }
    if (/^Create(Unm|M)appedArguments$|^CreateRestParameter$/.test(name)) return this.#arguments(frame, id, name);
    if (/^Construct/.test(name)) {
      const about = maker instanceof Ref && maker.what === 'native' ? maker.about : '';
      if (about === 'Date') this.#dates.add(id);
      if (about === 'Promise') this.#promises.made(opaque.promise, acc.v);
      const [source, flags] = listed;
      if (about === 'RegExp' && typeof source?.v === 'string') this.#patterns.set(id, patternOf(source.v, flags?.v));
      if (acc.op === 'given') this.#by.set(acc, all);
      // A class that was not watched put into it what nobody saw.
      if (!about && !frame.ran)
        return this.#touch(acc.v, made([all, SOME_FUNCTION]), together([maybe(all), SOME_FUNCTION]), objects);
      this.#born.add(id);
      if (!frame.ran && this.#newBytes(acc.v, about, listed)) return;
      if (known.SHARES.test(about)) this.#share(acc.v, objects.find(({ v }) => this.#isBuffer(v))?.v);
      if (!about) return; // Its fields were seen being written
      if (known.MAPS.test(about)) this.#lists.addMap(id);
      const isCopy = known.SHARES.test(about) && listed[0];
      return this.#touch(acc.v, all, maybe(all, isCopy ? this.#inEach(listed[0]) : NOTHING), objects);
    }
    this.#born.add(id);
    if (name === 'CloneObject' && this.#copyFields(acc.v, [first])) return;
    this.#touch(acc.v, all, maybe(all, name === 'CreateArrayFromIterable' ? this.#inEach(last) : NOTHING), objects);
  }
  // Bytecodes that give single entries of an object. True when it is known which, and nothing else has to be done.
  #finishEntry(frame, { instruction: { name }, outputs, first, last }) {
    const { acc } = frame;
    const isObject = acc.v instanceof Ref;
    switch (name) {
      case 'ForInNext': {
        if (typeof acc.v !== 'string' || !(first?.v instanceof Ref) || interfaceOf(first.v)) return false;
        const rest = this.#rest(first.v, true);
        this.#by.set(acc, this.#names.get(first.v.id)?.get(acc.v) ?? (rest ? maybe(rest) : CONSTANT));
        return true;
      }
      case 'GetIterator':
        if (isObject && !frame.ran && canIterate(first?.v)) this.#lists.iterate(acc.v.id, first);
        return false;
      case 'ForOfNext': {
        const next = first?.v instanceof Ref && this.#lists.next(first.v.id);
        if (next) this.#entry(acc, next);
        return Boolean(next) || (isObject && this.#known(acc.v));
      }
      case 'ArrayDestructure':
        if (!isList(last?.v)) return false;
        for (const [at, register] of outputs.entries()) {
          const { node } = frame.regs.get(register) ?? {};
          if (node) this.#entry(node, { of: last, at });
        }
        return true;
      case 'CreateArrayFromIterable':
        return isObject && !frame.ran && this.#copyList(acc.v, last);
      default:
        return false;
    }
  }
  // An async function waits, goes on or ends. True when nothing else has to be done.
  #finishAsync({ acc, regs, code }, { instruction: { name, operands }, listed }) {
    if (name === 'ResumeGenerator') {
      const from = this.#promises.goesOn(regs.get(operands[0])?.node, code, acc.v);
      this.#comesOut(acc, from);
      return true; // Without an answer it stays unknown
    }
    if (name !== 'InvokeIntrinsic') return false;
    const [generator, node] = listed;
    if (operands[0] === INTRINSIC.await) this.#promises.waits(generator, node, code);
    else if (operands[0] === INTRINSIC.resolve || operands[0] === INTRINSIC.reject) this.#promises.ends(acc.v, node);
    else return operands[0] === INTRINSIC.enter;
    if (acc.v instanceof Ref) this.#born.add(acc.v.id);
    return true;
  }
  // What is one of these, and nothing tells which. When all of them have the same sources, those are sure.
  #oneOf(given) {
    const nodes = [...new Set(given.filter(Boolean))];
    const [first] = nodes;
    if (nodes.length < 2) return first;
    if (nodes.length > MOST_CHOICES) return unknown('one of many that wait');
    const sources = nodes.map((node) => this.sources(node));
    const isSure = sources.every((s) => same(s, sources[0]));
    const isOne = nodes.every(({ v }) => v !== OTHER && isSame(v, first.v));
    if (isOne && first.v instanceof Ref) return first; // One object, whoever has it
    return {
      ...made(isSure ? nodes : nodes.map((node) => maybe(node)), 'settled'),
      ...(isOne ? { v: first.v } : { isOpen: true }),
    };
  }
  // `node` is what came out of one of the promises `from`.
  #comesOut(node, from) {
    const { v } = node;
    const found = this.#oneOf(from.map((one) => this.#settledWith(one)).map((one) => this.#failedWith(one, v)));
    if (!found || (isObject(v) && found.v instanceof Ref && v.id === found.v.id)) return;
    if (v === undefined && found.v === undefined) return;
    const isIt = found.op === 'made' || isSame(found.v, v);
    const by = isIt ? found : unknown('what a promise gave');
    if (!isObject(v)) this.#by.set(node, by);
    else if (found.entries && v.what === 'Array') {
      for (const [n, entry] of found.entries) this.#put(v.id, n, entry);
      this.#born.add(v.id);
    } else this.#adopt(v, by);
  }
  // all() gives a list. Anything else is what one of its promises failed with.
  #failedWith(found, v) {
    if (!found?.entries || (v instanceof Ref && v.what === 'Array')) return found;
    const all = [...found.entries.values()];
    return all.find((one) => isSame(one.v, v)) ?? this.#oneOf(all);
  }
  // The node of what is in a promise, or one made of all that can be in it.
  #settledWith(from, depth = 0) {
    if (depth > MOST_CHOICES) return unknown('what a promise gave');
    const found = this.#promises.settled(from);
    if (!found || found.op) return found;
    if (found.maker) return made([found.maker], 'settled');
    if (found.parts) {
      const parts = found.parts.map((one) => this.#settledWith(one, depth + 1) ?? CONSTANT);
      return made([maybe(made(parts))], 'settled');
    }
    if (found.some) return this.#oneOf(found.some.map((one) => this.#settledWith(one, depth + 1) ?? CONSTANT));
    if (!found.entries) return unknown('what a promise gave');
    const entries = new Map([...found.entries].map(([n, one]) => [n, this.#settledWith(one, depth + 1) ?? CONSTANT]));
    return { ...made([...entries.values()], 'settled'), entries };
  }
  // `node` is what the list or text `of` holds at `at`.
  #entry(node, { of, at }) {
    if (typeof of.v !== 'string') return this.#tookFrom(node, of, at);
    if (typeof node.v === 'string') this.#by.set(node, partOf(of, at, node.v));
    return undefined;
  }
  // The same from an object that was chosen itself.
  #tookFrom(node, of, key) {
    const from = this.#pickedIn(this.#took(node, of.v, key), of);
    this.#by.set(node, from);
    return from;
  }
  #took(node, v, key) {
    const from = this.#held(node, v, { op: 'const', v: key }) ?? CONSTANT;
    this.#by.set(node, from);
    this.#adopt(node.v, from);
    return from;
  }
  // A new list with the entries of another one, or with the characters of a text.
  #copyList(v, node, given = []) {
    if (this.#chosenBy(node).size) return false;
    if (typeof node?.v === 'string') {
      let at = 0;
      const parts = [...node.v].map((char) => ({ node: partOf(node, (at += char.length) - char.length, char) }));
      return parts.length <= MOST_PARTS && this.#copied(v, [], this.#lists.copy(v, parts));
    }
    if (this.#raw.viewOf(node?.v)) {
      for (const [n, field] of this.#fieldsOf(node.v)) this.#put(v.id, n, field);
      return this.#copied(v, [node.v], true);
    }
    if (node?.v?.what !== 'Array') return false;
    return this.#copied(v, [node.v], this.#lists.slice(v, node.v, given));
  }
  // What else was in the ones it was copied from can be in the new one too.
  #copied(v, from, isExact) {
    if (!isExact) return false;
    this.#born.add(v.id);
    this.#counted(v, from);
    const all = from.filter((one) => this.#rest(one));
    if (all.length) {
      const [whole, entry] = [false, true].map((isEntry) => together(all.map((one) => this.#rest(one, isEntry))));
      this.#touched.set(v.id, { whole: maybe(whole), entry: all.length > 1 ? maybe(entry) : entry });
    }
    const names = from.map((one) => this.#names.get(one.id)).filter(Boolean);
    if (names.length) this.#names.set(v.id, new Map(names.flatMap((one) => [...one])));
    return true;
  }
  // Object.assign() and `{ ...object }`, as long as all that is in the objects was seen being written.
  #copyFields(v, from) {
    const isClear = ({ v: one }) =>
      !(one instanceof Ref) || (isPlain(one) && !isList(one) && !this.#rest(one) && !this.#symbols.has(one.id));
    if (!from.every((node) => node && typeof node.v !== 'string' && isClear(node) && !this.#chosenBy(node).size))
      return false;
    for (const { v: one } of from)
      for (const [key, node] of (one instanceof Ref && this.#fields.get(one.id)) || []) {
        this.#put(v.id, key, node);
        if (this.#wanted) this.#wroteIn(v.id, key, this.#wrote.get(one.id)?.get(key) ?? this.#madeAt.get(one.id));
      }
    for (const { v: one } of from) if (one instanceof Ref) this.#copyNames(v, one);
    return true;
  }
  // A field takes along what its name is made of.
  #copyNames(v, one) {
    const over = [...(this.#chosenNames.get(one.id) ?? [])];
    if (over.length)
      this.#chosenNames.set(v.id, new Map(over.map(([name, all]) => [name, { ...all, since: new Set(all.since) }])));
    const names = this.#names.get(one.id);
    if (!names) return;
    const all = new Map(this.#names.get(v.id));
    for (const [name, node] of names) all.set(name, this.#more(all.get(name), node));
    this.#names.set(v.id, all);
  }
  // The sources that every entry of a list, or every character of a text, has.
  #inEach(node) {
    const { v } = node ?? {};
    if (typeof v === 'string') return new Set(this.#chars(node).reduce((all, from) => both(all, certain(from)), null));
    if (!isList(v)) return NOTHING;
    const fields = [...this.#fieldsOf(v)].filter(([key]) => typeof key === 'number');
    const rest = this.#rest(v, true);
    if (!rest && fields.length !== this.#lengthOf(v)) return NOTHING; // The others are constants
    let sure = rest ? certain(this.sources(rest)) : null;
    for (const [, field] of fields) sure = both(sure, certain(this.sources(field)));
    return sure ?? NOTHING;
  }
  // `arguments` and `...rest` hold what the function was given.
  #arguments(frame, id, name) {
    const { passed, code, regs, spread } = frame;
    const at = passed.list ? passed.at : passed.length;
    const named = code.params - 1; // Without `this`
    const from = name === 'CreateRestParameter' ? named : 0;
    const { length, entries } = (spread && passed.length && this.#spreadOf(spread.v, spread)) || {};
    const count = Math.max(spread ? at - 1 + (length ?? 0) : 0, passed.length - 1);
    const given = (n) => (length !== undefined && n + 1 >= at ? entries.get(n + 1 - at) : passed[n + 1]);
    for (let n = from; n < Math.max(count, named); n++) {
      const node = regs.get(`a${n}`)?.node ?? given(n);
      if (node && (n < count || !passed.length)) this.#put(id, n - from, node);
    }
    if (length !== undefined) {
      this.#copied({ id }, spread.v instanceof Ref ? [spread.v] : [], true);
      return;
    }
    if (spread && passed.length) {
      // The entries of a Set, of an iterator and the like: which one is where is not followed.
      this.#touch({ id }, made([spread]), maybe(made([spread])), []);
      this.#born.add(id);
      return;
    }
    // When nobody saw the call, there can be more of them.
    const all = Array.from({ length: count }, (_, n) => n < named || passed[n + 1]);
    if (passed.length && all.every(Boolean)) this.#born.add(id);
  }
  // What `...value` gives one by one: { length, entries }, place -> node, or null when that is not known.
  #spreadOf(v, node) {
    if (typeof v !== 'string') {
      const length = this.#lengthOf(v);
      return length === undefined ? null : { length, entries: this.#fieldsOf(v) };
    }
    const entries = new Map();
    let at = 0;
    for (const char of v) entries.set(entries.size, partOf(node, (at += char.length) - char.length, char));
    return { length: entries.size, entries };
  }

  #load(node, object, key) {
    // Reading a variable that a reading was kept in gives the same node, long after the browser was asked.
    if (!this.#when.has(node)) this.#when.set(node, this.shadow.steps);
    if (node.op !== 'cell' || node.from || this.#seen.has(node)) return;
    this.#seen.add(node);
    const { v } = object;
    // A function that nobody watched is told when it is called, and nothing holds nothing, unless a reading chose what
    // was written there or how many there are.
    const isNothing = node.v === undefined && !(v instanceof Ref && (this.#counts.has(v.id) || this.#isOpen(v)));
    if (isNothing || isCode(node.v)) return;
    if (typeof v === 'string') return;
    const by = (from) => from && this.#by.set(node, from);
    if (!(v instanceof Ref)) return by(unknown('a property'));
    if (v.what === 'text') return by(object);
    if (v.about && v.what === 'scope' && isPage(key.v, node.v)) this.#page ??= node.v.id;
    const twin = this.#underOtherName(node, v, key);
    if (twin) {
      this.#underOther.add(node);
      return by(twin);
    }
    const outside = this.#ownerOf(v);
    if (outside) {
      by(this.#touched.get(v.id)?.entry);
      if (known.SPACES.test(key.v) && node.v instanceof Ref) {
        this.#born.add(node.v.id);
        this.#language.add(node.v.id);
      }
      return this.#adopt(node.v, source(`${outside}.${nameOf(key)}`));
    }
    if (key.v === 'length') this.#lists.setLength(v, node.v);
    const from = this.#held(node, v, key);
    by(from);
    this.#adopt(node.v, from);
    // What was read there was there, though nobody saw it being put there: an object inside a literal.
    const place = placeOf(key.v);
    if (node.v instanceof Ref && !isSymbol(key) && !this.#fields.get(v.id)?.has(place)) {
      this.#put(v.id, place, key.op === 'const' && object.op === 'const' ? node : this.#withoutWay(node));
      const around = isObject(node.v) && !isCode(node.v) && this.#around.get(v.id);
      if (around) this.#mayHaveWritten(node.v, around.by, around);
      if (around) this.#around.set(node.v.id, around);
    }
    if (key.v === 'buffer' && node.v instanceof Ref) this.#bufferOf(v, node.v);
    if (key.v === 'prototype' && node.v instanceof Ref) this.#parents.add(node.v.id);
    return undefined;
  }
  // `T` and `window.T` are one variable, unless T was declared with let. So only the same value counts.
  #underOtherName(node, v, key) {
    const other = v.what === 'scope' && v.about ? this.#page : v.id === this.#page ? VARIABLES : null;
    const written = other !== null && this.#fields.get(other)?.get(placeOf(key.v));
    return written && isSame(written.v, node.v) ? written : null;
  }
  // What a read is made of that Shadow did not see being written. Nothing means that it is a constant.
  #held(node, v, key) {
    return this.#orWritten(v, key.v, this.#heldIn(node, v, key), node.v);
  }
  #heldIn(node, v, key) {
    const { id } = v;
    if (v.what === 'scope') return this.#variable(node, id, key);
    if (isSymbol(key)) {
      const one = this.#fields.get(id)?.get(key.cell);
      if (one && isSame(one.v, node.v)) return one;
      const more = [this.#symbols.get(id), this.#rest(v, true)].filter(Boolean);
      return node.v === undefined || !more.length ? null : made(more);
    }
    const place = placeOf(key.v);
    const isNumber = typeof key.v === 'number' || typeof place === 'number';
    if (node.v === undefined && isNumber && this.#counts.has(id)) return this.#counts.get(id);
    const view = this.#raw.viewOf(v);
    if (view && isNumber) return this.#byteAt(v, Number(place) * view.size, view.kind, true, node.v);
    const count = /^(length|byteLength)$/.test(key.v) && (view?.store.lengthFrom ?? this.#counts.get(id));
    if (count) return count;
    const field = this.#lists.at(id, place);
    if (field?.op === 'next') {
      this.#entry(node, field);
      return this.#by.get(node);
    }
    if (field && (isSame(field.v, node.v) || isUnseen(field))) return field;
    if (key.v === 'stack') return this.#told('Error.stack');
    if (isCode(v)) return this.#ofFunction(node, v, key, field);
    const rest = this.#rest(v, true);
    if (rest) return key.v === 'length' && isList(v) ? maybe(rest) : rest;
    if (field && key.v !== 'length') return unknown('a field that changed');
    return this.#inherited(node, key);
  }
  #variable(node, id, key) {
    const field = this.#fields.get(id)?.get(placeOf(key.v));
    if (field && isSame(field.v, node.v)) return field;
    // V8 puts the value of a `catch` there itself.
    const error = this.#caught.get(node.v);
    if (error) return error;
    return unknown('a variable');
  }
  #ofFunction(node, v, key, field) {
    if (key.v === 'name' || key.v === 'length') return null;
    if (this.#touched.has(v.id)) return this.#touched.get(v.id).entry;
    if (v.what !== 'native') return unknown(field ? 'a field that changed' : 'a field of a function');
    // RegExp.$1 and the like tell of the last search.
    return known.PLAIN.test(v.about) && v.about !== 'RegExp'
      ? null
      : this.#told(`${v.about || 'a built-in function'}.${nameOf(key)}`);
  }
  #inherited(node, key) {
    const found = [...this.#parents].map((id) => this.#fields.get(id)?.get(placeOf(key.v))).filter(Boolean);
    const same = found.find((field) => isSame(field.v, node.v));
    return same ?? (found.length ? maybe(made(found)) : null);
  }
  // An object that was met for the first time where it was read: what it holds came the same way.
  #adopt(v, from) {
    if (!isPlain(v) || this.#known(v)) return;
    if (from && from !== CONSTANT) this.#touched.set(v.id, { whole: from, entry: from });
    this.#born.add(v.id);
  }
  #known = (v) => this.#born.has(v.id);

  #told(name) {
    const node = source(name);
    this.#when.set(node, this.shadow.steps);
    return node;
  }
  #wroteIn(id, key, step) {
    if (step === undefined) return;
    if (!this.#wrote.has(id)) this.#wrote.set(id, new Map());
    this.#wrote.get(id).set(key, step);
  }
  #put(id, key, node) {
    if (!this.#fields.has(id)) this.#fields.set(id, new Map());
    this.#fields.get(id).set(key, node);
  }
  #write(node, object, key) {
    const { v } = object;
    if (!(v instanceof Ref)) return;
    const place = placeOf(key.v);
    const view = this.#raw.viewOf(v);
    if (isSymbol(key)) {
      if (key.cell) this.#put(v.id, key.cell, node);
      this.#symbols.set(v.id, this.#more(this.#symbols.get(v.id), node));
    } else if (view && (typeof key.v === 'number' || typeof place === 'number')) {
      if (typeof place === 'number') this.#raw.write(view, place * view.size, { node, kind: view.kind });
    } else {
      this.#put(v.id, place, node);
      this.#lists.wrote(v, place, node);
      if (this.#wanted && v.what !== 'scope' && v.what !== 'typed') this.#wroteIn(v.id, place, this.shadow.steps);
    }
    if (key.v === '__proto__' && node.v instanceof Ref) this.#parents.add(node.v.id);
    this.#mark(v, node);
    if (v.what === 'scope') return;
    this.#name(v, key);
    if (isList(v) || (isPlain(v) && typeof key.v === 'number')) this.#chose(v, key);
    if (isPlain(v) && !isList(v)) this.#wroteUnder(v, key);
    this.#wroteInOneOf(object, key.op === 'const' ? place : undefined);
    // Setting a property of a browser object, such as document.cookie, hands the value out.
    if (interfaceOf(v)) this.#hand(`${v.about}.${nameOf(key)} =`, node, 0);
  }
  // What the name of a field or the key of a Map is made of.
  #name(v, key) {
    if (!key || key.op === 'const') return;
    const from = this.sources(key);
    if (!from.size) return;
    if (!this.#names.has(v.id)) this.#names.set(v.id, new Map());
    const names = this.#names.get(v.id);
    names.set(nameOf(key), this.#more(names.get(nameOf(key)), fixed(isList(v) ? asChoice(from) : from)));
  }
  // What chose a place, or nothing when no reading did.
  #choice(...keys) {
    const from = keys.map((key) => (key ? asChoice(this.sources(key)) : NONE)).reduce(union, NONE);
    return from.size ? fixed(from) : undefined;
  }
  // Something was written to a list, or to an object that is used as one, at a place that is made of readings. With
  // other ones it would stand in another place, so what is in every place tells of them, also where nobody wrote.
  #chose(v, ...keys) {
    const view = this.#raw.viewOf(v);
    const by = this.#choice(...keys, view?.by);
    if (!by) return;
    this.#touch(v, by, by, []);
    const all = this.#touched.get(this.#idOf(v)).entry;
    if (view) this.#raw.choose(view, all);
    else this.#lists.choose(v, all);
  }
  // How many entries a list has can hang on a reading that chose none of them: where slice() ends, or how many there
  // were in the lists that this one was copied from. With another one there are more or less of the same entries. What
  // moves by it, is counted from the end or is not there at all does have it, see #fromEnd.
  #counted(v, from, end) {
    const before = from.map((one) => this.#counts.get(one.id)).filter(Boolean);
    const by = this.#choice(end, ...before);
    if (by) this.#counts.set(v.id, by);
  }
  // What chose how long a list is, if one of these places in it is counted from its end.
  #fromEnd = (v, ...places) =>
    places.some((place) => typeof place?.v === 'number' && place.v < 0) ? this.#counts.get(v.id) : undefined;
  #countOf = (v) => (this.#counts.has(v.id) ? this.sources(this.#counts.get(v.id)) : NONE);
  // Something was written under a name that is made of a reading. With another one it would stand in another field: in
  // each whose name has the letters that do not come from it.
  #wroteUnder(v, key) {
    const all = this.#chosenNames.get(v.id) ?? new Map();
    for (const { since } of all.values()) since.add(String(key.v));
    if (typeof key.v !== 'string') return;
    const by = this.#choice(key);
    if (!by) return;
    const like = this.pieces(key).map(({ text, from }) => (from.size ? '.*' : RegExp.escape(text)));
    const name = `^${like.join('')}$`;
    const before = all.get(name);
    // A literal defines a field that is not there yet: with another name its value would be the same.
    const isNew = /^Define/.test(this.shadow.frames.at(-1)?.last?.name);
    all.set(name, {
      fits: new RegExp(name, 's'),
      by: before ? this.#more(before.by, maybe(by)) : fixed(this.sources(maybe(by))),
      since: new Set(isNew ? [key.v] : []),
    });
    this.#chosenNames.set(v.id, all);
    this.#shared.add(v.id);
  }
  // The same value, with what may have written another one under this name.
  #orWritten({ id }, key, node, v = node?.v) {
    const all = this.#chosenNames.get(id);
    if (!all || typeof key === 'symbol' || key instanceof Ref) return node;
    const name = String(key);
    const by = [...all.values()].filter(({ fits, since }) => !since.has(name) && fits.test(name)).map((one) => one.by);
    return by.length ? picked(node ?? { ...CONSTANT, v }, made(by)) : node;
  }
  #namesOver = (v) => [...(this.#chosenNames.get(v.id)?.values() ?? [])].map(({ by }) => by);
  // Something was written to an object that a reading chose. With another one it would stand in another object of the
  // same list, so all of them tell of it. `name`: where, if that is known.
  #wroteInOneOf(object, name) {
    const way = this.#chosenBy(object);
    if (!way.size) return;
    const by = fixed(way);
    const seen = new Set();
    for (const { v } of this.#amongWhich(object)) this.#wroteInside(v, by, name, seen);
  }
  // The objects around this one out of which a reading chose it.
  #amongWhich(object) {
    const all = [];
    for (let n = 0, node = object; node && n < DEEPEST; n++) {
      const got = this.#got.get(node);
      const around = node.op === 'cell' ? node.args[0] : got?.of;
      if (!around) node = node.op === 'picked' || node.op === 'maybe' ? node.args[0] : this.#by.get(node);
      else if (isObject(around.v) && around.v.what !== 'scope' && this.#chosenBy(node).size) {
        all.push(around);
        node = around;
      } else node = this.#heldBy(node);
    }
    return all;
  }
  #wroteInside(v, by, name, seen) {
    if (seen.has(v.id) || seen.size > MOST_PARTS) return;
    seen.add(v.id);
    this.#around.set(v.id, { by, name }); // For what is met in there later
    for (const { v: one } of [...this.#fieldsOf(v).values(), ...(this.#lists.mapOf(v)?.values() ?? [])]) {
      if (!isObject(one) || isCode(one) || (interfaceOf(one) && !this.#lists.mapOf(one))) continue;
      this.#mayHaveWritten(one, by, { name });
      this.#wroteInside(one, by, name, seen);
    }
  }
  // What is in this object can have been written where a reading chose it, or not.
  #mayHaveWritten(v, by, { name }) {
    if (!by) return;
    const may = maybe(by);
    this.#touch(v, may, may, []);
    this.#shared.add(v.id);
    const all = this.#touched.get(this.#idOf(v)).entry;
    const view = this.#raw.viewOf(v);
    if (view) return void this.#raw.choose(view, all);
    this.#lists.choose(v, all, name === undefined ? { isAny: true } : { name });
    const map = this.#lists.mapOf(v);
    for (const [key, node] of map ?? []) map.set(key, picked(node, may));
  }
  // One node for everything that was put in the same place, however often that was.
  #more(before, node) {
    const from = union(before ? this.sources(before) : NONE, this.sources(node));
    return before && from === this.sources(before) ? before : fixed(from);
  }

  // Two typed arrays, or an array and its buffer, are the same bytes: a number written as one kind is read as
  // another.
  #isBuffer = (v) => v instanceof Ref && v.what === 'object' && !v.about;
  #share(a, b) {
    if (!b) return;
    for (const v of [a, b]) this.#loseBytes(v);
    const all = this.#bytes.get(a.id) ?? this.#bytes.get(b.id) ?? { node: null, sure: null };
    for (const { id } of [a, b]) {
      if (this.#bytes.get(id) === all) continue;
      this.#bytes.set(id, all);
      const fields = this.#fields.get(id);
      const touched = this.#touched.get(id);
      for (const node of [...(fields?.values() ?? []), touched?.whole]) if (node) all.node = this.#more(all.node, node);
      if (fields?.size || !this.#born.has(id)) all.sure = NOTHING;
      else if (touched) all.sure = both(all.sure, certain(this.sources(touched.entry)));
      if (!this.#born.has(id)) all.node = this.#more(all.node, SOME_OBJECT);
    }
  }
  // --- Bytes that are followed one by one ---

  // All windows onto the same bytes were touched together.
  #idOf = (v) => this.#raw.viewOf(v)?.store.id ?? v.id;
  #lengthOf = (v) => (isList(v) ? this.#raw.viewOf(v)?.length : undefined) ?? this.#lists.lengthOf(v);
  // Key -> node, for a buffer the element that these bytes give.
  #fieldsOf(v) {
    const view = this.#raw.viewOf(v);
    const own = this.#lists.all(v.id) ?? NONE;
    if (!view && this.#chosenNames.has(v.id))
      return new Map([...own].map(([key, node]) => [key, this.#orWritten(v, key, node)]));
    if (!view) return own;
    const out = new Map();
    const rest = this.#rest(v, true);
    for (const [n, found] of this.#raw.elements(view)) {
      const isConstant = !rest && !found.by && found.nodes.every((node) => node === CONSTANT);
      if (!isConstant) out.set(n, this.#madeOf(found, rest)); // As everywhere, a constant has no node
    }
    for (const [key, node] of own) out.set(key, node);
    return out;
  }
  // The node has the value of the element: it can be one byte of a larger number.
  #madeOf({ nodes, isWhole, v = OTHER, by }, rest) {
    if (nodes.length === 1 && !by && (isWhole || !rest) && isSame(nodes[0].v, v)) return nodes[0];
    // The same parts give the same node each time. A buffer can be in what made its own bytes, and a walk that meets a
    // new node every time it reads the buffer never ends.
    const parts = [...nodes, isWhole ? null : rest, by];
    let place = this.#joined;
    for (const part of [...parts, v]) {
      if (!place.has(part)) {
        spend();
        place.set(part, new Map());
      }
      place = place.get(part);
    }
    if (!place.has(JOINED)) place.set(JOINED, { ...made(parts, 'bytes'), v });
    return place.get(JOINED);
  }
  #joined = new Map(); // Part -> the next part -> ... -> value -> JOINED -> node
  // What V8 read there as `is`. Nothing means that it is a constant.
  #byteAt(v, at, kind, little, is) {
    const found = this.#raw.read(this.#raw.viewOf(v), at, kind, little);
    const rest = this.#rest(v, true);
    if (!found || is === undefined) return rest;
    if (found.v !== undefined && !isSame(found.v, is)) return rest ?? unknown('a field that changed');
    return this.#madeOf(found, rest);
  }
  // `new` of a typed array, a buffer or a DataView. True when it is known what each of its bytes is.
  #newBytes(v, about, listed) {
    const kind = kindOfClass(about);
    const [first, start, count] = listed;
    if (!kind && about !== 'DataView' && about !== 'ArrayBuffer') return false;
    if (about !== 'DataView' && (first?.v === undefined || typeof first.v === 'number')) {
      if (about === 'ArrayBuffer' && start) return false; // One that can grow
      const lengthFrom = first && this.sources(first).size ? first : undefined;
      // V8 rounds it down, and what is no number is 0.
      this.#raw.add(v, { kind, length: Math.trunc(first?.v ?? 0) || 0, lengthFrom });
      return true;
    }
    if (about === 'ArrayBuffer') return false;
    if (isList(first?.v)) return this.#bytesOfList(v, kind, first);
    if (!this.#isBuffer(first?.v) || !this.#known(first.v) || this.#bytes.has(first.v.id)) return false;
    const isWhole = (n) => n?.v === undefined || (Number.isInteger(n.v) && n.v >= 0);
    if (!isWhole(start) || !isWhole(count) || this.#fields.get(first.v.id)?.size) return false;
    const of = this.#follow(first.v);
    this.#raw.share(v, of, { kind, start: start?.v, length: count?.v, by: this.#choice(start, of.by) });
    this.#counted(v, [], count);
    return true;
  }
  // The window onto a buffer that is met for the first time. What touched it before touched its bytes.
  #follow(v) {
    const known = this.#raw.viewOf(v);
    if (known) return known;
    const touched = this.#touched.get(v.id);
    const view = this.#raw.add(v, {});
    if (touched) this.#touched.set(view.store.id, touched);
    return view;
  }
  #bufferOf(v, buffer) {
    const view = this.#raw.viewOf(v);
    if (!view) {
      if (v.what === 'typed') this.#share(v, buffer);
      return;
    }
    if (!this.#raw.viewOf(buffer)) this.#raw.buffer(buffer, view);
    this.#counted(buffer, [v]);
    this.#born.add(buffer.id);
  }
  // A typed array with the entries of a list, each as its kind writes it.
  #bytesOfList(v, kind, { v: list }) {
    const length = this.#lengthOf(list);
    if (length === undefined || !kind) return false;
    const view = this.#raw.add(v, { kind, length });
    this.#putList(view, 0, list);
    const [whole, entry] = [this.#rest(list), this.#rest(list, true)];
    if (whole) this.#touched.set(view.store.id, { whole: maybe(whole), entry });
    this.#born.add(v.id);
    return true;
  }
  #putList(view, at, list) {
    const from = this.#raw.viewOf(list);
    if (from?.kind === view.kind) return this.#raw.copy(from, 0, from.length * from.size, view, at * view.size);
    const fields = this.#fieldsOf(list); // Before anything is written: these can be the same bytes
    if (!this.#overwrite(view, at, this.#lengthOf(list), this.#rest(list, true))) return false;
    for (const [n, node] of fields)
      if (typeof n === 'number') this.#raw.write(view, (at + n) * view.size, { node, kind: view.kind });
    return true;
  }
  #bytesFrom(v, nodes) {
    const kind = v.about;
    if (!kind) return false;
    const view = this.#raw.add(v, { kind, length: nodes.length });
    for (const [n, node] of nodes.entries()) this.#raw.write(view, n * view.size, { node, kind });
    this.#born.add(v.id);
    return true;
  }
  // A DataView reads a number.
  #takeBytes(node, { name, self, given }) {
    const [kind, at] = [kindOfMethod(name), given[0]?.v ?? 0];
    if (!name.startsWith('get') || !kind || !this.#raw.viewOf(self?.v) || !Number.isInteger(at)) return;
    const from = this.#byteAt(self.v, at, kind, Boolean(given[1]?.v), node.v) ?? CONSTANT;
    this.#got.set(node, { from, key: given[0] });
  }
  // Functions that write bytes or give new ones. True when it is known what each byte is now.
  #followsBytes(node, { name, self, given }) {
    const { v } = self ?? {};
    const out = node.v?.what === 'typed' || this.#isBuffer(node.v) ? node.v : null;
    const isNew = out && !this.#known(out);
    if (isNew && name === 'encode' && typeof given[0]?.v === 'string') {
      const [text] = given;
      const view = this.#raw.add(out, { kind: 'u8', length: widthOf(text.v), lengthFrom: text });
      this.#born.add(out.id);
      return this.#raw.writeText(view, text.v, (at, char) => partOf(text, at, char)) || this.#loseBytes(out);
    }
    if (isNew && /^(from|of)$/.test(name) && isNative(v)) {
      if (name === 'of') return this.#bytesFrom(out, given);
      return given.length === 1 && isList(given[0].v) && this.#bytesOfList(out, out.about, given[0]);
    }
    if (name === 'encodeInto') {
      const view = this.#raw.viewOf(given[1]?.v);
      if (view?.length !== undefined && typeof given[0].v === 'string')
        this.#raw.writeText(view, given[0].v, (at, char) => partOf(given[0], at, char));
      else if (given[1]?.v instanceof Ref) this.#touchBy(node, given[1], []);
      return false; // What it gives is an object with two numbers
    }
    const view = this.#raw.viewOf(v);
    if (view) view.store.isShared = true;
    if (!view || !this.#changesBytes(view, { name, v, given, out: isNew ? out : null })) return false;
    const places = placesIn(name, given);
    if (known.isView(name) || known.PLACES[name]) this.#chose(v, ...places, this.#fromEnd(v, ...places));
    if (name === 'slice') this.#chose(out, given[0], view.by, this.#fromEnd(v, given[0]));
    return true;
  }
  #changesBytes(view, { name, v, given, out }) {
    const { length, size, kind } = view;
    const [first, second, third] = given;
    const from = cutPlace(first?.v ?? 0);
    const start = placeIn(length, from) ?? (from >= 0 ? from : null);
    const end = placeIn(length, second?.v ?? length);
    if (out && /^(slice|subarray)$/.test(name)) this.#counted(out, [v], second);
    if (known.isView(name)) {
      const written = kindOfMethod(name);
      if (!name.startsWith('set') || !Number.isInteger(first?.v ?? 0)) return false;
      if (!written) return this.#loseBytes(v);
      this.#raw.write(view, first?.v ?? 0, { node: second ?? CONSTANT, kind: written, little: Boolean(third?.v) });
      return true;
    }
    switch (name) {
      case 'subarray':
        if (!out || start === null || (second && end === null)) return false;
        this.#raw.share(out, view, {
          kind,
          start: start * size,
          length: end === null ? undefined : Math.max(end - start, 0),
          by: this.#choice(first, view.by, this.#fromEnd(v, first)),
        });
        this.#born.add(out.id);
        return true;
      case 'slice': {
        if (!out || start === null || end === null) return false;
        const count = Math.max(end - start, 0);
        const copy = this.#raw.add(out, { kind, length: count });
        const touched = this.#touched.get(view.store.id);
        if (touched) this.#touched.set(copy.store.id, touched);
        this.#born.add(out.id);
        return this.#raw.copy(view, start * size, (start + count) * size, copy, 0) || this.#loseBytes(out);
      }
      case 'set': {
        const at = second?.v ?? 0;
        if (!isList(first?.v) || !Number.isInteger(at) || this.#lengthOf(first.v) === undefined) return false;
        const rest = this.#rest(first.v);
        if (rest) return false;
        return this.#putList(view, at, first.v);
      }
      case 'fill': {
        const [from, to] = [placeIn(length, second?.v ?? 0), placeIn(length, third?.v ?? length)];
        if (!kind || from === null || to === null || to - from > MOST_FILLED) return false;
        for (let n = from; n < to; n++) this.#raw.write(view, n * size, { node: first ?? CONSTANT, kind });
        return true;
      }
      case 'copyWithin': {
        const [into, from, to] = [first, second, third].map((n, k) => placeIn(length, n?.v ?? [0, 0, length][k]));
        if ([into, from, to].includes(null)) return false;
        return this.#raw.copy(view, from * size, Math.min(to, from + length - into) * size, view, into * size);
      }
      default:
        return false;
    }
  }
  // Constants of a list have no node, and what a built-in put there has none either: that is `rest`. Where they are
  // written, what stood there before is gone.
  #overwrite(view, at, count, rest = CONSTANT) {
    if (count > MOST_FILLED) return false;
    const entry = { node: rest, size: view.size, kind: 'any' };
    for (let n = 0; n < count; n++) this.#raw.write(view, (at + n) * view.size, entry);
    return true;
  }
  // Something happens to these bytes that is not followed: from now on they are only known all together.
  #loseBytes(v) {
    const view = this.#raw.viewOf(v);
    if (!view) return false;
    const touched = this.#touched.get(view.store.id);
    const { objects, nodes } = this.#raw.forget(view);
    const all = { node: fixed(nodes.map((node) => this.sources(node)).reduce(union, NONE)), sure: NOTHING };
    for (const id of objects) {
      this.#bytes.set(id, all);
      if (touched) this.#touched.set(id, touched);
    }
    return false;
  }
  // The bytes of a typed array or buffer as a text, UTF-8 if they are that, otherwise a letter for each byte. Nothing
  // when not all of them are known.
  #textOf(v) {
    const view = this.#raw.viewOf(v);
    const content = view && this.#raw.contentOf(view);
    const rest = view && this.#rest(v, true);
    if (!content || (rest && content.records.includes(undefined))) return null;
    const { bytes, records } = content;
    let text;
    try {
      text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
    } catch {
      text = Buffer.from(bytes).toString('latin1');
    }
    const isBytes = text.length === bytes.length && bytes.some((byte) => byte > 127);
    const letters = [];
    const kids = [];
    let at = 0;
    for (const char of text) {
      const mine = records.slice(at, at + (isBytes ? 1 : widthOf(char)));
      at += mine.length;
      const from = mine.reduce((all, one) => (one ? union(all, this.sources(one.node)) : all), NONE);
      addKid(kids, mine[0]?.node, letters.length, char.length);
      for (let n = 0; n < char.length; n++) letters.push(from);
    }
    return { op: 'bytes', args: kids.map((kid) => kid.node), v: text, letters, kids, isBytes };
  }
  // The text of fromCharCode(...list), with a letter for each entry.
  #ofCodes(node, list) {
    const [length, fields] = [this.#lengthOf(list), this.#fieldsOf(list)];
    if (length !== node.v.length || (this.#rest(list, true) && fields.size < length)) return null;
    const letter = (n) => {
      const field = fields.get(n);
      const isIt =
        !field || field === CONSTANT || typeof field.v !== 'number' || (field.v & 0xffff) === node.v.charCodeAt(n);
      return isIt ? { text: node.v[n], from: [field ? this.sources(field) : NONE], node: field } : null;
    };
    const parts = Array.from({ length }, (_, n) => letter(n));
    return parts.every(Boolean) ? join(parts) : null;
  }

  // Something went into bytes that several objects share. No source is in every one of them any more.
  #mark({ id }, node, isNew = false) {
    const bytes = this.#bytes.get(id);
    if (!bytes) return;
    bytes.node = this.#more(bytes.node, node);
    if (!isNew) bytes.sure = NOTHING;
  }

  // `whole` is what all of the object is made of from now on, `entry` what one entry can be made of.
  #touch(v, whole, entry, given, isNew = false) {
    const id = this.#idOf(v);
    const before = isNew ? null : this.#touched.get(id);
    this.#touched.set(id, {
      whole: before ? this.#both(before.whole, whole) : whole,
      entry: before ? this.#both(before.entry, entry) : entry,
    });
    this.#mark(v, whole, isNew);
    this.sources(whole); // Now, as with a call
    this.sources(entry);
    for (const node of given) {
      if (node.v.id === v.id || isCode(node.v)) continue;
      if (!this.#holds.has(v.id)) this.#holds.set(v.id, new Map());
      this.#holds.get(v.id).set(node.v.id, node);
    }
  }
  #isOpen = (v) => this.#lists.isChosen(v) || this.#shared.has(v.id);
  // The later of two reasons, if it says all that the earlier one does.
  #both(before, node) {
    const [old, now] = [this.sources(before), this.sources(node)];
    if ([...old].every(([name, how]) => STRENGTH[now.get(name)] >= STRENGTH[how])) return node;
    if ([...now].every(([name, how]) => STRENGTH[old.get(name)] >= STRENGTH[how])) return before;
    return together([before, node]);
  }
  #call(node, frame) {
    this.#when.set(node, this.shadow.steps);
    // A new object holds nothing yet. What a constructor was given is seen at its bytecode, see #at.
    if (isNew(node)) {
      if (node.name === 'fresh' && node.v instanceof Ref) this.#born.add(node.v.id);
      if (this.#wanted && node.v instanceof Ref) this.#madeAt.set(node.v.id, this.shadow.steps);
      return;
    }
    const target = this.#target(node);
    if (this.#promises.resolves(target.fn, target.given)) return;
    const { sure = NOTHING, all = [] } = frame.back ?? {};
    const back = [...this.#takeBack(frame), ...this.#callbacks(target)];
    // A function that is called for each entry is called more often for a longer list.
    const count = target.self?.v instanceof Ref && !isList(node.v) && this.#counts.get(target.self.v.id);
    const isEach = count && target.given.some(({ v }) => isCode(v));
    if (back.length || isEach) this.#back.set(node, isEach ? [...back, count] : back);
    if (all.length) this.#answers.set(node, all);
    if (this.#promises.called(target, node.v, (v) => this.#fieldsOf(v))) {
      if (node.v instanceof Ref) this.#born.add(node.v.id);
      return;
    }
    this.#promises.gave(node.v, node);
    const passes = this.#passes(target);
    // crypto.subtle does the work and is no part of what comes out.
    const isPart = (arg) => arg.v instanceof Ref && !(arg === target.self && isCipher(target));
    const objects = givesNames(target) ? [] : node.args.filter(isPart);
    if (passes && !back.length) this.#take(node, target);
    if (passes && known.isView(target.name)) this.#takeBytes(node, target);
    if (passes && target.name === 'find') this.#found(node, target, all);
    // Now, because an object that was given can hold something else later.
    if (objects.length) {
      this.sources(node);
      if (typeof node.v === 'string') this.#chars(node);
    }
    // What is encrypted is worth seeing, although it comes back.
    if (target.fn.what === 'native' && (!passes || isCipher(target))) {
      this.calls++;
      target.given.forEach((arg, n) => this.#hand(this.#title(target), arg, n));
    }
    if (target.name === 'create' && target.given[0]?.v instanceof Ref) this.#parents.add(target.given[0].v.id);
    if (passes && isList(node.v) && !/^(slice|subarray|splice)$/.test(target.name))
      this.#counted(node.v, [target.self?.v, target.given[0]?.v].filter(isList));
    // A copy of an object that was chosen is made of it as a whole.
    const isCopy = isObject(node.v) && !this.#known(node.v) && objects.some((one) => this.#chosenBy(one).size);
    const isDefining = known.DEFINES.has(target.name) && this.#isLanguage(target.self?.v);
    const changed = isDefining ? target.given[0] : target.self;
    const isChange = known.CHANGES.has(target.name) || /^set\w+\d$/.test(target.name) || changed !== target.self;
    const isFollowed =
      passes && !isCopy && (back.length ? this.#collects(node, target, all) : this.#follows(node, target));
    if (passes && isChange && changed) this.#wroteInOneOf(changed);
    if (isFollowed) return;
    if (node.v instanceof Ref && !isCode(node.v)) {
      const isNew = !this.#known(node.v);
      const entry = maybe(node, isNew ? this.#sure(node, target, passes, sure) : NOTHING);
      const isGiven = objects.some(({ v }) => v.id === node.v.id); // Then it is looked at below
      if (isNew || (!passes && !isGiven)) this.#touch(node.v, node, entry, objects, isNew);
      this.#born.add(node.v.id);
      if (target.name === 'subarray') this.#share(node.v, target.self.v);
    }
    if (!passes) this.#touchGiven(node, target, back, objects);
    else if (target.name === 'assign') this.#touchBy(node, target.given[0], objects);
    else if (known.CHANGES.has(target.name) || /^set\w+\d$/.test(target.name))
      this.#touchBy(node, target.self, objects);
  }
  // A function of the language changed this object, and nobody knows which of its entries.
  #touchBy(node, changed, objects) {
    const { v } = changed ?? {};
    if (!(v instanceof Ref)) return;
    if (this.#raw.viewOf(v)) this.#raw.clear(this.#raw.viewOf(v));
    this.#touch(v, node, maybe(node), objects);
    if (known.CHANGES.has(node.name) && node.name !== 'set') this.#lists.mix(v);
    if (/^(push|pop|shift|unshift|splice)$/.test(node.name)) this.#lists.setLength(v, NaN);
  }
  // Functions nobody knows, such as those of the browser, could have changed what they were given.
  #touchGiven(node, { fn, name, self, given }, back, objects) {
    const isKnown = fn.what === 'native' && name;
    for (const one of objects) {
      const { v } = one;
      if (isKnown && known.FILLS.test(name) && v.what === 'typed') {
        const view = this.#raw.viewOf(v);
        if (view && this.#raw.writeAll(view, node)) continue;
        if (view) this.#raw.clear(view);
        this.#touch(v, node, node, objects, true);
        this.#lists.mix(v);
      } else if (isKnown && v.id === self?.v?.id) {
        // What a method gave is its answer and not a part of its object, but what it was given can be in there now.
        const into = made([...given, ...back]);
        if (this.sources(into).size) this.#touch(v, maybe(into), maybe(into), objects);
      } else if (!isKnown || !this.#isLanguage(v) || known.DEFINES.has(name)) {
        if (name === 'defineProperty' && one === given[0] && this.#define(given)) continue;
        this.#touch(v, maybe(node), maybe(node), objects);
        this.#lists.setLength(v, NaN);
      }
    }
  }
  // Math, Date and the like: what one of their functions gave is in none of the others.
  #isLanguage = (v) => v instanceof Ref && (v.what === 'native' || this.#language.has(v.id));
  // Object.defineProperty(object, 'name', { value }), as long as all of it is known.
  #define([object, key, how]) {
    if (!key || isSymbol(key) || !(how?.v instanceof Ref) || !this.#known(how.v) || this.#rest(how.v)) return false;
    const fields = this.#fields.get(how.v.id) ?? new Map();
    if (fields.has('get') || fields.has('set')) return false;
    // A constant has no node.
    if (fields.has('value') || isList(object.v)) this.#write(fields.get('value') ?? CONSTANT, object, key);
    else this.#fields.get(object.v.id)?.delete(placeOf(key.v));
    return true;
  }
  // The sources that every entry of a new object has.
  #sure(node, { name, self, given }, passes, back) {
    if (!passes) return new Set([this.#own(node)]);
    const isText = typeof self?.v === 'string' || isList(self?.v);
    const data = isText ? self : given[0];
    const run = given.find(({ v }) => isCode(v));
    if (/^(map|flatMap|from)$/.test(name) && run) return run.v.what === 'native' ? NOTHING : back;
    return known.WHOLE.has(name) ? this.#inEach(data) : NOTHING;
  }

  // Functions that give one entry: which one it is.
  #take(node, { name, self, given }) {
    const { v } = self ?? {};
    if (!known.TAKES.has(name) || !(v instanceof Ref)) return;
    const map = this.#lists.mapOf(v);
    if (map && name === 'get') {
      const entry = map.get(Lists.keyOf(given[0]));
      const from = entry && isSame(entry.v, node.v) ? entry : (this.#rest(v, true) ?? CONSTANT);
      this.#got.set(node, { from, key: given[0], of: self });
      this.#adopt(node.v, from);
      return;
    }
    if (!isList(v) || !/^(at|pop|shift)$/.test(name)) return;
    const length = this.#lengthOf(v);
    const wanted = cutPlace(given[0]?.v ?? 0);
    const at = { at: wanted >= 0 ? wanted : placeIn(length, wanted), pop: placeIn(length, -1), shift: 0 }[name];
    if (at === null) return;
    const place = { at: given[0] ?? CONSTANT, pop: { v: -1 }, shift: CONSTANT }[name];
    this.#got.set(node, {
      from: this.#took(node, v, at),
      key: this.#choice(place.op && place, this.#fromEnd(v, place)),
      of: self,
    });
  }
  #found(node, { self }, all) {
    if (!isList(self?.v) || !all.length) return;
    const from = node.v === undefined ? CONSTANT : this.#took(node, self.v, all.length - 1);
    this.#got.set(node, { from, key: made(this.#back.get(node)), of: self });
  }
  // Lists made of what functions of the script gave, one entry each time.
  #collects(node, { name, self, given }, all) {
    const { v } = node;
    if (v?.what === 'typed' && !this.#known(v) && /^(map|from)$/.test(name)) return this.#bytesFrom(v, all);
    if (v?.what !== 'Array' || this.#known(v) || all.length > MOST_PARTS) return false;
    const length = Number(v.about);
    const isAll = name === 'map' ? isList(self?.v) : name === 'from' && given.length === 2;
    if (isAll && all.length === length)
      return this.#copied(v, [], this.#lists.copy(v, all.map((one) => ({ node: one })))); // prettier-ignore
    if (name !== 'filter' || self?.v?.what !== 'Array' || all.length !== this.#lengthOf(self.v)) return false;
    const kept = [...all.keys()].filter((n) => all[n].v);
    if (kept.length !== length) return false;
    const fields = this.#fields.get(self.v.id);
    for (const [n, from] of kept.entries()) if (fields?.has(from)) this.#put(v.id, n, fields.get(from));
    return this.#copied(v, [self.v], true);
  }
  // Functions of the language after which it is known where each entry is. True when there is nothing else to do.
  #follows(node, target) {
    const { name, self, given } = target;
    const { v } = self ?? {};
    if (this.#isAboutObject(name, v, given) && this.#followsObject(node, target)) return true;
    if (this.#followsBytes(node, target)) return true;
    const out = node.v instanceof Ref ? node.v : null;
    const map = this.#lists.mapOf(v);
    if (map && /^(set|delete|clear)$/.test(name)) {
      if (name === 'clear') map.clear();
      else map.delete(Lists.keyOf(given[0]));
      if (name === 'set') map.set(Lists.keyOf(given[0]), given[1] ?? CONSTANT);
      if (name === 'set') this.#name(v, given[0]);
      return true;
    }
    if (out && /^(values|\[Symbol\.iterator\])$/.test(name) && canIterate(v)) this.#lists.iterate(out.id, self);
    if (out && name === 'next' && v instanceof Ref) {
      const next = this.#lists.next(v.id);
      if (!next) return false;
      this.#born.add(out.id);
      this.#put(out.id, 'value', { op: 'next', args: [node], v: OTHER, ...next });
      return true;
    }
    if (name === 'assign') return given[0]?.v instanceof Ref && this.#copyFields(given[0].v, given.slice(1));
    if (out && !this.#known(out) && this.#copies(out, name, self, given)) return true;
    if (!known.CHANGES.has(name) || !this.#lists.change(name, v, given, node.v)) return false;
    if (name === 'reverse') this.#chose(v, this.#counts.get(v.id));
    if (name !== 'splice') return true;
    this.#copied(out, [v], true); // Before the list tells of where it was cut
    this.#chose(out, given[0], this.#fromEnd(v, given[0]));
    this.#counted(out, [], given[1]);
    this.#chose(v, ...placesIn(name, given), this.#fromEnd(v, given[0]));
    return true;
  }
  // Object.create(object) and the like. True when there is nothing else to do.
  #followsObject(node, { name, self, given }) {
    const [object, key, more] = given;
    const out = node.v instanceof Ref ? node.v : null;
    switch (name) {
      case 'create':
        if (key?.v instanceof Ref && !this.#defineAll(node, key)) return false;
        if (out) this.#born.add(out.id);
        return true;
      case 'construct':
        if (object.v.what !== 'function') return false;
        if (out) this.#born.add(out.id); // Its fields were seen being written
        return true;
      case 'defineProperty':
        if (!this.#define(given))
          this.#touchBy(
            node,
            object,
            [key, more].filter((one) => one?.v instanceof Ref),
          );
        return true;
      case 'defineProperties':
        if (!this.#defineAll(object, key))
          this.#touchBy(
            node,
            object,
            [key].filter((one) => one?.v instanceof Ref),
          );
        return true;
      case '__defineGetter__':
      case '__defineSetter__':
        this.#touchBy(node, self, [key]);
        return true;
      case 'setPrototypeOf':
        if (key?.v instanceof Ref) this.#parents.add(key.v.id);
        return true;
      case 'getOwnPropertyDescriptor': {
        const field = object?.v instanceof Ref && !isSymbol(key) && this.#fieldsOf(object.v).get(placeOf(key?.v));
        if (!out || !field || this.#rest(object.v)) return false;
        this.#born.add(out.id);
        this.#put(out.id, 'value', field);
        return true;
      }
      case 'getOwnPropertySymbols':
        if (out) this.#born.add(out.id);
        return true;
      default:
        return known.ABOUT.has(name);
    }
  }
  #defineAll(object, { v: all } = {}) {
    if (!(all instanceof Ref) || !this.#known(all) || this.#rest(all)) return false;
    this.#copyNames(object.v, all);
    return [...this.#fieldsOf(all)].every(([key, how]) =>
      this.#define([object, { ...CONSTANT, op: 'const', v: key }, how]),
    );
  }
  #copies(out, name, self, given) {
    const { v } = self ?? {};
    if (name === 'from' && given.length === 1) return this.#copyList(out, given[0]);
    if (name === 'of') return this.#copied(out, [], this.#lists.copy(out, given.map((node) => ({ node })))); // prettier-ignore
    if (name === 'slice' && v?.what === 'Array') {
      if (!this.#copyList(out, self, given)) return false;
      this.#chose(out, given[0], this.#fromEnd(v, given[0]));
      this.#counted(out, [v], given[1]);
      return true;
    }
    if (name === 'concat' && v?.what === 'Array') {
      const parts = [self, ...given].map((node) => (node.v?.what === 'Array' ? { list: node.v } : { node }));
      const lists = parts.flatMap(({ list }) => list ?? []);
      if (!this.#copied(out, lists, this.#lists.copy(out, parts))) return false;
      // What stands behind a list has another place when that one is longer.
      const before = parts.slice(0, -1).map(({ list }) => list && this.#counts.get(list.id));
      this.#chose(out, ...before);
      return true;
    }
    const pattern = this.#patterns.get(given[0]?.v?.id);
    if (typeof v === 'string' && pattern && given.length === 1) return this.#foundIn(out, name, self, pattern);
    if (name !== 'split' || typeof v !== 'string' || typeof given[0]?.v !== 'string') return false;
    const between = given[0].v;
    const texts = v.split(between);
    if (texts.length > MOST_PARTS || String(texts.length) !== out.about || this.sources(given[0]).size) return false;
    let at = 0;
    const parts = texts.map((text) => {
      const node = partOf(self, at, text);
      at += text.length + between.length;
      return { node };
    });
    return this.#copied(out, [], this.#lists.copy(out, parts));
  }
  // The list that match(/.../g) or split(/.../) gives.
  #foundIn(out, name, self, pattern) {
    const { v } = self;
    const isMatch = name === 'match' && pattern.flags.includes('g');
    if (!isMatch && name !== 'split') return false;
    const places = placesOf(v, isMatch ? pattern : { ...pattern, flags: `${pattern.flags}g` });
    if (!places || places.some(({ start, end, groups }) => !isMatch && (start === end || groups.length))) return false;
    const starts = [0, ...places.map(({ end }) => end)];
    const parts = isMatch
      ? places.map(({ start, end }) => partOf(self, start, v.slice(start, end)))
      : starts.map((start, n) => partOf(self, start, v.slice(start, places[n]?.start)));
    if (parts.length > MOST_PARTS || String(parts.length) !== out.about) return false;
    return this.#copied(out, [], this.#lists.copy(out, parts.map((node) => ({ node })))); // prettier-ignore
  }
  // The function that really runs: { fn, name, self, given }, also behind call(), apply() and Reflect.apply().
  #target(node) {
    if (this.#targets.has(node)) return this.#targets.get(node);
    const [self, ...given] = node.args;
    let out = { fn: node.callee.v, self, given };
    if (!(out.fn instanceof Ref)) out.fn = new Ref(0, 'nothing', '');
    if (out.fn.what === 'native' && (node.name === 'call' || node.name === 'apply')) {
      const direct = isCode(self?.v);
      const [fn, on, ...more] = direct ? [self, ...given] : given; // The other way is Reflect.apply()
      if (isCode(fn?.v)) out = { fn: fn.v, self: on, given: node.name === 'call' ? more : this.#listed(more[0]) };
      out.isSpread = node.name === 'apply' && !!more[0] && out.given[0] === more[0]; // A list instead of what is in it
    }
    out.name = out.fn.what === 'native' ? out.fn.about : '';
    this.#targets.set(node, out);
    return out;
  }
  // The fields of a list, or the list itself when they are not all known.
  #listed(list) {
    if (!list || !(list.v instanceof Ref)) return [];
    const fields = this.#fieldsOf(list.v);
    if (!fields.size || this.#rest(list.v)) return [list];
    const all = Array.from({ length: fields.size }, (_, n) => fields.get(n));
    return all.every(Boolean) ? all : [list];
  }
  // Functions a built-in was given to run. What those of the script gave was collected when they returned.
  #callbacks(target) {
    if (!known.CALLS.has(target.name) || this.#lists.lengthOf(target.self?.v) === 0) return [];
    return target.given.flatMap(({ v }) => {
      if (!isCode(v)) return [];
      if (v.what === 'native') return known.PASSES.has(v.about) ? [] : [source(this.#title({ fn: v, name: v.about }))];
      return v.what === 'function' && this.#watched.has(v.about) ? [] : [SOME_FUNCTION];
    });
  }
  #passes = ({ fn, name, self, given = [] }) =>
    isCipher({ fn, name, self }) ||
    (fn.what === 'native' && isNative(self?.v) && self.v.about === 'Promise' && known.PROMISES.has(name)) ||
    (fn.what === 'native' && this.#isAboutObject(name, self?.v, given)) ||
    (fn.what === 'native' &&
      (known.PASSES.has(name) || known.CHANGES.has(name) || known.isView(name)) &&
      (!interfaceOf(self?.v) || known.HOLDS.test(self.v.about)) &&
      !(name === 'toString' && this.#dates.has(self?.v?.id))); // That shows the time zone
  // A function of Object, Reflect or Object.prototype that is given an object of the script. Of anything else it tells
  // what the browser or its version has.
  #isAboutObject(name, self, given) {
    const isNamespace = this.#isLanguage(self);
    const v = isNamespace ? given[0]?.v : self;
    if (name === 'construct' && isNamespace)
      return v?.what === 'function' ? this.#watched.has(v.about) : isNative(v) && known.BUILDS.test(v.about);
    if (!known.OBJECTS.has(name)) return false;
    return !(v instanceof Ref) || v.what === 'function' || (isPlain(v) && !this.#isLanguage(v));
  }
  #title({ fn, name, self }) {
    if (fn.what !== 'native') return fn.what === 'bound' ? 'unknown: a bound function' : 'unknown: a function';
    const v = self?.v;
    const own = this.#dates.has(v?.id) ? 'Date' : interfaceOf(v);
    const owner = own || (v instanceof Ref && v.what === 'native' ? v.about : '');
    if (!name) return 'unknown: a built-in function';
    return owner ? `${owner}.${name}` : name === 'random' ? 'Math.random' : name;
  }

  #hand(to, node, argument) {
    const put = (path, value) => {
      const pieces = this.pieces(value);
      const handed = { step: this.shadow.steps, to, argument, path, pieces, ...(value.isBytes && { isBytes: true }) };
      if (!pieces.some((p) => p.from.size)) return void this.#watch.constant?.(handed, value);
      if (this.#wanted?.(handed)) this.#addSteps(value, pieces);
      this.#watch.hand?.(handed, value);
      this.handed.push(handed);
    };
    const seen = new Set();
    const visit = (path, value) => {
      const { v } = value;
      if (!(v instanceof Ref) || v.what === 'text') return put(path, value);
      if (isCode(v) || seen.has(v.id)) return undefined;
      seen.add(v.id);
      const count = this.#counts.get(v.id);
      if (count) put([...path, 'length'], { ...picked(count, count), v: this.#lengthOf(v) });
      if (this.#raw.viewOf(v))
        return put(path, this.#textOf(v) ?? made([...this.#fieldsOf(v).values(), this.#rest(v)]));
      const fields = this.#fields.get(v.id);
      if (!isPlain(v)) return put(path, value);
      for (const [key, field] of fields ?? []) visit([...path, String(key)], field);
      for (const field of this.#lists.mapOf(v)?.values() ?? []) visit([...path, '*'], field);
      const way = this.#chosenBy(value);
      const over = [...this.#namesIn(v), ...this.#namesOver(v)];
      const rest = made([this.#rest(v), ...over, this.#symbols.get(v.id), way.size && fixed(way)]);
      if (rest.args.length) put(path, rest);
      for (const held of this.#holds.get(v.id)?.values() ?? []) visit([...path, '*'], held);
      return undefined;
    };
    visit([], node);
  }

  #addSteps(node, pieces) {
    const done = new Map(); // Pieces of the same sources have the same steps
    for (const piece of pieces) {
      if (!piece.from.size) continue;
      const names = [...piece.from.keys()].sort().join('\n');
      if (!done.has(names)) done.set(names, this.#stepsOf(node, piece.from));
      piece.steps = done.get(names);
    }
  }
  #stepsOf(node, from) {
    const steps = new Set();
    const seen = new Set([node]);
    const stack = [node];
    while (stack.length) {
      spend();
      const top = stack.pop();
      const sources = [...this.sources(top).keys()];
      if (!sources.some((name) => from.has(name))) continue;
      if (top.step !== undefined && sources.every((name) => from.has(name))) steps.add(top.step);
      for (const [input] of this.#inputs(top)) {
        if (seen.has(input)) continue;
        seen.add(input);
        stack.push(input);
      }
    }
    return [...steps].sort((a, b) => a - b);
  }

  // --- Where a value came from ---

  // The chain of a hash is as long as its loop, so this keeps its own stack. Objects can hold what was made of them,
  // so nodes can form a circle: all that are in one are finished together, or one of them would lack what came later.
  sources(node) {
    const done = this.#sources.get(node);
    if (done) return done;
    const stack = [];
    const open = new Map(); // Node -> its entry, until its sources are known
    const members = []; // The open ones that are no more on the stack come after the one that they wait for
    const enter = (next) => {
      const letter = this.#letter(next);
      const inputs = letter ? null : this.#inputs(next);
      if (letter || inputs.every(([input]) => this.#sources.has(input))) {
        this.#sources.set(next, letter ?? this.#join(next, inputs));
        return;
      }
      const entry = { node: next, inputs, at: 0, index: members.length, low: members.length };
      open.set(next, entry);
      members.push(entry);
      stack.push(entry);
    };
    enter(node);
    while (stack.length) {
      spend();
      if (members.length > this.#most) {
        this.#stop(members);
        break;
      }
      const top = stack.at(-1);
      if (top.at < top.inputs.length) {
        const [input] = top.inputs[top.at++];
        if (this.#sources.has(input)) continue;
        const met = open.get(input);
        if (met) top.low = Math.min(top.low, met.low);
        else enter(input);
        continue;
      }
      stack.pop();
      if (top.low < top.index) {
        const before = stack.at(-1);
        before.low = Math.min(before.low, top.low);
        continue;
      }
      const circle = members.splice(top.index);
      this.#close(circle);
      for (const { node: one } of circle) open.delete(one);
    }
    return this.#sources.get(node);
  }
  #close(circle) {
    for (let isNew = true; isNew;) {
      isNew = false;
      for (const { node, inputs } of circle) {
        const from = this.#join(node, inputs);
        if (circle.length > 1 && !same(from, this.#sources.get(node) ?? NONE)) isNew = true;
        this.#sources.set(node, from);
      }
    }
  }
  // Better an answer that says that it is not whole than one that takes all memory.
  #stop(members) {
    this.stopped = true;
    let all = new Map([[STOPPED, 'value']]);
    for (const { inputs } of members) for (const [input] of inputs) all = union(all, this.#sources.get(input) ?? NONE);
    for (const { node } of members) this.#sources.set(node, all);
  }

  #join(node, inputs) {
    const own = this.#own(node);
    if (own) this.#readAt(own, this.#when.get(node));
    const setOf = (input, how) => (how === 'way' ? choices : (set) => set)(this.#sources.get(input) ?? NONE);
    const sets = inputs.map(([input, how]) => [setOf(input, how), how]).filter(([set]) => set.size);
    if (node.op === 'fixed') return node.from;
    if (!own && !sets.length) return NONE;
    if (!own && sets.length === 1 && sets[0][1] === 'value') return sets[0][0];
    const all = new Map();
    for (const [set, how] of sets)
      for (const [name, was] of set) {
        add(all, name, how === 'maybe' && !node.sure?.has(name) ? 'maybe' : how === 'choice' ? asChosen(was) : was);
      }
    if (own) all.set(own, 'value');
    return all;
  }
  #readAt(name, step) {
    if (!this.read.has(name)) this.read.set(name, new Set());
    if (step !== undefined) this.read.get(name).add(step);
  }
  #ownerOf = (v) => (v instanceof Ref && v.what === 'scope' && v.about ? 'global' : interfaceOf(v));
  // The name of what the browser told here, if this is such a place.
  #own(node) {
    const given = this.#watch.nameOf?.(node);
    if (given) return given;
    if (node.op === 'source') return node.name;
    if (node.op === 'cell' && !node.from && node.as !== 'char' && !this.#underOther.has(node)) {
      const [object, key] = node.args;
      const plain = !(node.v instanceof Ref) || node.v.what === 'text';
      const owner = this.#ownerOf(object.v);
      return plain && owner && node.v !== undefined ? `${owner}.${nameOf(key)}` : null;
    }
    // Better a source without a proper name than one that nobody hears of.
    if (isGiven(node) && !this.#by.has(node))
      return node.v === undefined || node.what === 'LdaConstant' ? null : `unknown: ${node.what ?? 'a long text'}`;
    if (node.op !== 'call' || node.name === 'fresh') return null;
    const { v } = node.callee;
    if (isNew(node)) {
      const clock = v.about === 'Date' && !node.args.length;
      return clock || !(known.PLAIN.test(v.about) || known.HOLDS.test(v.about)) ? `new ${v.about}` : null;
    }
    const target = this.#target(node);
    return this.#passes(target) ? null : this.#title(target);
  }
  // What a value is made of that was read from a place. A place that was read before in another way has the node of
  // that first read. What chose it there says nothing about this read.
  #heldBy(node) {
    const { from, cell } = node;
    if (!from) return this.#by.get(node);
    let first = from;
    while (cell && first.op === 'cell' && first.cell === cell && first.from) first = first.from;
    return first.op === 'cell' && first.cell === cell && cell ? this.#withoutWay(first) : first;
  }
  // The same read, and nothing of what chose the place.
  #withoutWay(first) {
    if (!this.#plain.has(first)) {
      const [object, key] = first.args;
      const plain = {
        ...first,
        args: [isObject(object.v) ? { ...CONSTANT, v: object.v } : object, { ...CONSTANT, v: key.v }],
      };
      this.#plain.set(first, plain);
      for (const known of [this.#by, this.#when]) if (known.has(first)) known.set(plain, known.get(first));
      if (this.#underOther.has(first)) this.#underOther.add(plain);
    }
    return this.#plain.get(first);
  }
  // What chose this place or its object, where a reading did.
  #way({ args: [object, key] }) {
    const way = this.#chosenBy(object);
    return key.op === 'const' ? way : union(asChoice(this.sources(key)), way);
  }
  // What chose this object among others. What is in it is told by its fields.
  #chosenBy(node) {
    return isObject(node?.v) && node.v.what !== 'scope' ? choices(this.sources(node)) : NONE;
  }
  // The same value, which was found in an object that was chosen.
  #pickedIn(node, object) {
    const way = this.#chosenBy(object);
    return way.size ? picked(node, fixed(way)) : node;
  }
  #inputs(node) {
    if (this.#watch.nameOf?.(node)) return [];
    const value = (list) => list.filter(Boolean).map((input) => [input, 'value']);
    const way = (object) => (isObject(object?.v) && object.v.what !== 'scope' ? [[object, 'way']] : []);
    if (node.op === 'cell') {
      const [object, key] = node.args;
      if (node.as === 'char')
        return [
          [object, 'value'],
          [key, 'choice'],
        ];
      const whole = typeof object.v === 'string' ? value([object]) : [];
      return [...value([this.#heldBy(node)]), ...whole, [key, 'choice'], ...way(object)];
    }
    if (node.op === 'const' || isGiven(node)) return value([this.#by.get(node)]);
    if (node.op === 'together' || node.op === 'picked') return value(node.args);
    if (node.op === 'call' && node.callee) {
      const named = this.#target(node);
      if (givesNames(named)) return value([this.#namesOf(named.given[0])]);
    }
    if (node.op === 'maybe') return [[node.args[0], 'maybe']];
    const got = this.#got.get(node);
    if (got) return [...value([got.from]), ...(got.key ? [[got.key, 'choice']] : []), ...way(got.of)];
    const target = node.op === 'call' && !isNew(node) ? this.#target(node) : null;
    const { self } = target ?? {};
    const isTaken = known.TAKES.has(target?.name) && self?.v instanceof Ref && this.#passes(target);
    const isIdle = (arg) =>
      arg === self && (isTaken || isCipher(target) || (target.fn.what === 'native' && this.#isLanguage(self.v)));
    const args = [...node.args.filter((arg) => !isIdle(arg)), ...(this.#back.get(node) ?? [])];
    if (target && known.ABOUT.has(target.name) && !target.given[1]?.v?.id && this.#passes(target)) return value(args);
    if (isTaken) return [...value([...args, ...this.#inside(args)]), ...this.#inside([self]).map((in_) => [in_, 'maybe'])]; // prettier-ignore
    if (node.op === 'call' && node.callee)
      return [...way(node.callee), ...this.#ofParts(node, args).map((input) => [input, 'value'])];
    return value(this.#ofParts(node, args));
  }
  // What a call or a calculation is made of, with all that is in the objects among it.
  #ofParts(node, args) {
    if (!args.some(({ v }) => v instanceof Ref)) return args;
    // A calculation with an object asks it for a value; a typeof or a comparison of two objects does not.
    if (/^(typeof|isObject|instanceof|===|!|bool)$/.test(node.op)) return args;
    return [...args, ...this.#inside(args, node.op === 'call' && !this.#passes(this.#target(node)))];
  }
  // Everything the script put into objects, also into those inside them. For an object of the browser it is all that
  // can be read there, unless `closed`: a function of the browser that is given a <div> does not tell what is in it.
  #inside(nodes, closed = false) {
    const out = [];
    const open = nodes.map(({ v }) => v);
    const seen = new Set();
    while (open.length) {
      spend();
      const v = open.pop();
      if (!(v instanceof Ref) || v.what === 'text' || v.what === 'scope' || seen.has(v.id)) continue;
      seen.add(v.id);
      if (!isCode(v)) {
        if (interfaceOf(v) && !isPlain(v)) {
          if (!closed) out.push(source(`${v.about}.*`));
          continue;
        }
        out.push(
          this.#rest(v),
          ...this.#namesIn(v),
          this.#symbols.get(v.id),
          ...this.#namesOver(v),
          this.#counts.get(v.id),
        );
      }
      for (const field of [...this.#fieldsOf(v).values(), ...(this.#lists.mapOf(v)?.values() ?? [])]) {
        out.push(field);
        if (field.v instanceof Ref) open.push(field.v);
      }
      for (const held of this.#holds.get(v.id)?.values() ?? []) open.push(held.v);
    }
    return out.filter(Boolean);
  }
  #namesIn = (v) => this.#names.get(v.id)?.values() ?? [];
  // What else an object can hold, besides the fields the script was seen writing. Nothing: only constants. `isEntry`:
  // what one entry can be made of, and not all of them together.
  #rest(v, isEntry = false) {
    const touched = this.#touched.get(this.#idOf(v));
    const bytes = this.#bytes.get(v.id);
    if (isEntry && bytes?.node && bytes.entry?.args[0] !== bytes.node)
      bytes.entry = maybe(bytes.node, bytes.sure ?? NOTHING);
    const all = isEntry ? [touched?.entry, bytes?.entry] : [touched?.whole, bytes?.node];
    if (!this.#known(v)) all.push(SOME_OBJECT);
    const some = all.filter(Boolean);
    return some.length > 1 ? together(some) : some[0];
  }
  #namesOf(node) {
    const { v } = node ?? {};
    if (!(v instanceof Ref)) return node;
    if (interfaceOf(v)) return source(`${v.about}.*`);
    const way = this.#chosenBy(node);
    return made([...this.#namesIn(v), this.#rest(v), way.size && fixed(way)]);
  }
  // One character of a text has its own sources, not those of the whole text.
  #letter(node) {
    if (node.op === 'part' && this.#nested <= NESTED) {
      this.#nested++;
      const letters = this.#cut(this.#chars(node.args[0]), node.start, node.start + node.v.length);
      this.#nested--;
      return letters.reduce(union, NONE);
    }
    if (node.op !== 'cell' || node.from || this.#nested > NESTED || this.#watch.nameOf?.(node)) return null;
    const [object, key] = node.args;
    if (typeof object.v !== 'string' || !(key.v >= 0 && key.v < object.v.length)) return null;
    this.#nested++;
    const [from] = this.#cut(this.#chars(object), key.v, key.v + 1);
    const chosen = this.sources(key);
    this.#nested--;
    return union(from, asChoice(chosen));
  }

  // Which part of a text came from where.
  pieces(node) {
    const { v } = node;
    if (typeof v !== 'string')
      return [{ text: v instanceof Ref || v === OTHER ? '' : String(v), from: this.sources(node) }];
    const chars = this.#chars(node);
    const out = [];
    for (const [n, from] of chars.entries()) {
      const last = out.at(-1);
      if (last && same(last.from, from)) last.text += v[n];
      else out.push({ text: v[n], from });
    }
    return out;
  }
  // The sources of every single character.
  #chars(node, depth = 0) {
    if (!this.#letters.has(node)) {
      if (this.#splitting.has(node)) return filled(node.v.length, this.sources(node));
      this.#climb(node);
      if (this.#letters.has(node)) return this.#letters.get(node);
      this.#splitting.add(node);
      this.#letters.set(node, this.#split(node, depth));
      this.#splitting.delete(node);
    }
    return this.#letters.get(node);
  }
  // A text that was put together piece by piece hangs on the one before it, thousands of times. So that the calls here
  // do not, and not every text on the way keeps a list of its letters, it is done from the first one on in blocks.
  #climb(node) {
    const row = [];
    let low = { next: node };
    while (low && !this.#letters.has(low.next) && !this.#splitting.has(low.next)) {
      spend();
      row.push({ node: low.next });
      low = this.#under(low.next);
      row.at(-1).under = low;
    }
    if (row.length <= BLOCK) return;
    if (!low) row.pop(); // It was not put together, or nobody knows how
    let letters = this.#chars(low?.next ?? row.at(-1).under.next);
    let [before, after] = [[], []];
    for (let n = row.length - 1; n >= 0; n--) {
      const { next, parts } = row[n].under;
      for (const [k, part] of parts.entries()) {
        if (part === next) continue;
        const own = this.#text(part, 0).from;
        if (k) after.push(own);
        else before.push(own);
      }
      if (n && n % BLOCK) continue;
      spend(row[n].node.v.length);
      letters = [].concat(...before.reverse(), letters, ...after);
      [before, after] = [[], []];
      this.#letters.set(row[n].node, letters);
    }
  }
  // { parts, next }: what this text was joined of or read from, `next` being the longest. Null for anything else.
  #under(node) {
    const { op, v, args } = node;
    if (typeof v !== 'string' || this.#watch.nameOf?.(node)) return null;
    if (op === 'cell') {
      const by = this.#heldBy(node);
      return by?.v === v && !this.#way(node).size ? { parts: [by], next: by } : null;
    }
    if (op !== '+' || !args.every((n) => typeof n.v === 'string' || typeof n.v === 'number')) return null;
    const [first, last] = args.map((n) => String(n.v));
    if (first.length + last.length !== v.length || !v.startsWith(first) || !v.endsWith(last)) return null;
    const next = first.length >= last.length ? args[0] : args[1];
    return typeof next.v === 'string' ? { parts: args, next } : null;
  }
  #split(node, depth) {
    const { v, op, args } = node;
    if (typeof v !== 'string') return [];
    const whole = () => {
      const all = this.sources(node);
      const isMixed = all.size && op === 'call' && !isNew(node) && known.JOINS.has(this.#target(node).name);
      const from = isMixed ? new Map(all) : all;
      if (isMixed) this.#unsplit.set(from, v.length);
      return filled(v.length, from);
    };
    if (depth > DEEPEST || this.#watch.nameOf?.(node)) return whole();
    const made = this.#rule(node, op, args, depth);
    if (made?.text !== v) return whole();
    if (this.#wanted) this.#kids.set(node, made.kids ?? kidsIn([made]));
    return made.from;
  }
  #text(node, depth) {
    if (typeof node.v === 'string') return { text: node.v, from: this.#chars(node, depth + 1), node };
    if (node.v instanceof Ref || typeof node.v === 'symbol') return null;
    const text = String(node.v);
    return { text, from: filled(text.length, this.sources(node)), node };
  }
  #rule(node, op, args, depth) {
    const text = (n) => (n ? this.#text(n, depth) : null);
    const glue = (parts) => (parts.every(Boolean) ? join(parts) : null);
    if (op === '+') return glue(args.map(text));
    if (op === 'cell') {
      const by = this.#heldBy(node);
      if (by && isSame(by.v, node.v)) return along(text(by), this.#way(node));
      const [object, key] = args;
      if (typeof object.v !== 'string' || typeof key.v !== 'number') return null;
      return this.#part(text(object), key.v, key.v + 1, this.sources(key));
    }
    if (op === 'given') return this.#ofGiven(node, text);
    if (op === 'picked') {
      return along(text(args[0]), this.sources(args[1]));
    }
    if (op === 'bytes') return { text: node.v, from: node.letters, kids: node.kids };
    if (op === 'part') return this.#part(text(args[0]), node.start, node.start + node.v.length, NONE);
    if (this.#got.has(node)) return text(this.#got.get(node).from);
    if (op !== 'call' || isNew(node)) return null;
    if (this.#back.has(node) && !/^replace(All)?$/.test(node.name)) return null;
    const target = this.#target(node);
    if (!this.#passes(target)) return null;
    const { self, given } = target;
    const number = (n, otherwise) => (n === undefined || n.v === undefined ? otherwise : n.v);
    const of = typeof self?.v === 'string' ? text(self) : null;
    const chosen = () => given.map((n) => this.sources(n)).reduce(union, NONE);
    switch (target.name) {
      case 'fromCharCode':
        if (given.length === 1 && isList(given[0].v)) return this.#ofCodes(node, given[0].v);
        if (!given.every((g) => typeof g.v === 'number')) return null;
        return join(given.map((g) => ({ text: String.fromCharCode(g.v), from: [this.sources(g)], node: g })));
      case 'concat':
        return of && glue([of, ...given.map(text)]);
      case 'charAt':
        return of && this.#part(of, number(given[0], 0), number(given[0], 0) + 1, chosen());
      case 'slice':
      case 'substring': {
        if (!of || [...given].some((g) => typeof g.v !== 'number' && g.v !== undefined)) return null;
        const place = (n) => (target.name === 'slice' && n < 0 ? Math.max(0, of.text.length + n) : n);
        return this.#part(of, place(number(given[0], 0)), place(number(given[1], of.text.length)), chosen());
      }
      case 'toUpperCase':
      case 'toLowerCase':
        return of && letterwise(of, (char) => char[target.name]());
      case 'substr': {
        const start = number(given[0], 0);
        const from = start < 0 ? Math.max(0, of?.text.length + start) : start;
        return of && this.#part(of, from, from + number(given[1], Infinity), chosen());
      }
      case 'at':
        return of && this.#part(of, placeIn(of.text.length, number(given[0], 0)), undefined, chosen(), 1);
      case 'trim':
      case 'trimStart':
      case 'trimEnd': {
        if (!of) return null;
        const start = target.name === 'trimEnd' ? 0 : of.text.length - of.text.trimStart().length;
        return this.#part(of, start, start + node.v.length, NONE);
      }
      case 'padStart':
      case 'padEnd': {
        if (!of) return null;
        const missing = node.v.length - of.text.length;
        const filler = given[1]?.v === undefined ? plain(' ') : text(given[1]);
        if (!(missing >= 0) || !filler) return null;
        // How many there are follows from the length of the text.
        const pad = plain((missing ? filler.text : '').repeat(Math.ceil(missing / (filler.text.length || 1))).slice(0, missing)); // prettier-ignore
        const why = asChoice(of.from.reduce(union, NONE));
        pad.from = pad.from.map((_, n) => union(filler.from[n % filler.from.length], why));
        return join(target.name === 'padStart' ? [pad, of] : [of, pad]);
      }
      case 'repeat':
        return of && number(given[0], 0) <= MOST_PARTS ? join(filled(number(given[0], 0), of)) : null;
      case 'String':
      case 'toString':
      case 'valueOf':
        return target.name === 'String' ? text(given[0]) : of;
      case 'replace':
      case 'replaceAll':
        return of && this.#replaced(node, of, target, text);
      case 'atob': {
        const coded = text(given[0]);
        return coded && fromBase64(coded, union, !this.#isPutTogether(given[0]));
      }
      case 'decodeURIComponent':
      case 'decodeURI': {
        const coded = text(given[0]);
        const decode = target.name === 'decodeURI' ? decodeURI : decodeURIComponent;
        return coded && unescaped(coded, decode, union);
      }
      case 'encodeURIComponent':
      case 'encodeURI': {
        const plain = text(given[0]);
        if (!plain) return null;
        const encode = target.name === 'encodeURI' ? encodeURI : encodeURIComponent;
        return letterwise(plain, (char) => (char.isWellFormed() ? encode(char) : null));
      }
      case 'btoa': {
        const plain = text(given[0]);
        return plain && toBase64(plain, union, (set) => this.#unsplit.has(set));
      }
      case 'join': {
        if (!isList(self?.v)) return null;
        const fields = this.#fieldsOf(self.v);
        if (!fields.size) return null;
        const between = given[0]?.v === undefined ? ',' : given[0].v;
        if (typeof between !== 'string') return null;
        const length = this.#lengthOf(self.v) ?? fields.size;
        const count = this.#countOf(self.v);
        // Constants of a literal have no node. They are what stands between the separators.
        const texts = between ? node.v.split(between) : [];
        const isPlainText = texts.length === length && !this.#rest(self.v);
        const parts = [];
        for (let n = 0; n < length; n++) {
          if (n)
            parts.push(
              along({ text: between, from: given[0] ? this.#text(given[0], depth).from : filled(1, NONE) }, count),
            );
          if (fields.has(n)) parts.push(text(fields.get(n)));
          else if (isPlainText) parts.push({ text: texts[n], from: filled(texts[n].length, NONE) });
          else return null;
        }
        return glue(parts);
      }
      case 'decode': {
        const bytes = this.#textOf(given[0]?.v);
        return bytes?.v === node.v && !bytes.isBytes ? text(bytes) : null;
      }
      case 'stringify':
        return given.length === 1 && typeof node.v === 'string'
          ? this.#json(given[0], parsedJson(node.v), depth)
          : null;
      default:
        return null;
    }
  }
  // Whether a text was made of several, as far as that was seen.
  #isPutTogether(node) {
    let made = node;
    for (let n = 0; n < NESTED && (made?.op === 'cell' || made?.op === 'given'); n++) made = made.from ?? this.#by.get(made); // prettier-ignore
    return made?.op === '+' || (made?.op === 'call' && !isNew(made) && known.JOINS.has(this.#target(made).name));
  }
  // What replace() gives, with a text, or with what a function of the script gave for each place.
  #replaced(node, of, { name, given }, text) {
    const [what, by] = given;
    const places = this.#placesIn(of.text, what, name);
    if (!places) return null;
    const cut = (start, end) => this.#part(of, start, end, NONE);
    if (!isCode(by?.v)) {
      const put = text(by);
      return put && replaced(of.text, places, cut, (n) => written(put, places[n], cut));
    }
    const answers = this.#answers.get(node) ?? [];
    if (answers.length !== places.length) return null;
    return replaced(of.text, places, cut, (n) => text(answers[n]));
  }
  // A template asks for the text of a value.
  #ofGiven(node, text) {
    const by = this.#by.get(node);
    if (!by) return null;
    if (by.op !== 'made') return isSame(by.v, node.v) ? text(by) : null;
    const [opaque, ...back] = by.args;
    return by.name === 'ToString' && !back.length ? text(opaque.args.at(-1)) : null;
  }
  // Characters of a text. When it was put together of several things and could not be split, nobody knows which of
  // them is in a piece.
  #cut(chars, start, end) {
    const piece = chars.slice(start, end);
    const loose = new Map();
    return piece.map((set) => {
      if (!(this.#unsplit.get(set) > piece.length)) return set;
      if (!loose.has(set)) loose.set(set, new Map([...set.keys()].map((name) => [name, 'maybe'])));
      return loose.get(set);
    });
  }
  #part(whole, start, end, chosen, size) {
    if (!whole || !(start >= 0)) return null;
    end ??= start + size;
    const from = this.#cut(whole.from, start, end).map((set) => (chosen.size ? union(set, asChoice(chosen)) : set));
    const text = whole.text.slice(start, end);
    const map = (a, b) => [a + start, b + start];
    return { text, from, kids: whole.node && [{ node: whole.node, start: 0, end: text.length, map }] };
  }
  // What an object in `ref` is made of that nobody saw being put there. It can be one that `ref` got from another
  // object, and that has changed since.
  #withHeld(ref, rest) {
    const held = [...((ref && this.#holds.get(ref.id)) ?? NONE).values(), this.#around.get(ref?.id)?.by].filter(
      Boolean,
    );
    return held.length ? made([rest, maybe(made(held))]) : rest;
  }
  // As JSON.stringify writes it. `is` is what came out. What the script did not write itself while it was watched,
  // such as the constants of a literal, has the sources of the call that made the object, or none.
  #json(node, is, depth, put) {
    const say = (text, from = NONE) => ({ text, from: filled(text.length, from) });
    const all = () => (node ? this.sources(made([node])) : NONE);
    if (is === null || typeof is !== 'object') {
      if (typeof is !== 'string') return { ...say(JSON.stringify(is), all()), node, put };
      const isKnown = node?.v === is;
      const change = (char) => JSON.stringify(char).slice(1, -1);
      const inner = isKnown ? letterwise(this.#text(node, depth), change) : say(change(is), all());
      const quote = say('"', isKnown ? NONE : all());
      return join([quote, { ...inner, put }, quote]);
    }
    const ref = node?.v instanceof Ref ? node.v : null;
    const fields = ref && this.#fieldsOf(ref);
    const rest = ref ? this.#rest(ref, true) : node;
    const names = (ref && this.#names.get(ref.id)) ?? new Map();
    const list = Array.isArray(is);
    // The name of a field that a built-in put there came the same way as its value, also in an object inside another.
    const unseen = !list && rest ? this.sources(maybe(rest)) : NONE;
    const nameFrom = (key) =>
      names.has(key) ? this.sources(names.get(key)) : fields?.has(placeOf(key)) ? NONE : unseen;
    const parts = Object.entries(is).flatMap(([key, value], n) => {
      const field = fields?.get(placeOf(key));
      // One that is something else now was changed by what else the object holds, or by nobody that was seen.
      const same = field && (field.v instanceof Ref || field.v === OTHER || isSame(field.v, value));
      const known = same ? field : field ? made([maybe(field), rest ?? SOME_OBJECT]) : rest;
      const held = known === rest && value && typeof value === 'object' ? this.#withHeld(ref, rest) : known;
      const from = field || !ref ? held : this.#orWritten(ref, key, held, value ?? undefined);
      const colon = list ? [] : [say(JSON.stringify(key), nameFrom(key)), say(':')];
      const wrote = ref && this.#wrote.get(ref.id);
      const step = wrote?.get(placeOf(key)) ?? this.#madeAt.get(ref?.id) ?? put;
      return [say(n ? ',' : ''), ...colon, this.#json(from, value, depth + 1, step)];
    });
    const count = list && ref ? this.#countOf(ref) : NONE;
    const text = join([say(list ? '[' : '{', count), ...parts, say(list ? ']' : '}', count)]);
    const whole = along(text, this.#chosenBy(ref && node));
    // Where something stands in a list can tell something too.
    if (!list || !names.size) return whole;
    const places = [...names.values()].map((node) => this.sources(node)).reduce(union, NONE);
    return along(whole, places);
  }
}

// Sources that are known already.
const fixed = (from) => ({ op: 'fixed', args: [], v: OTHER, from });
// What a function was given with `...`, if its caller did that. A getter runs without a call.
const spreadBy = (call) =>
  call?.isSpread && (call.name === 'call' || !isNative(call.callee?.v)) ? call.args.at(-1) : undefined;
// Only the readings of a set that chose something, or that may have.
const choices = (set) => {
  const some = [...set].filter(([, how]) => how !== 'value');
  return some.length === set.size ? set : some.length ? new Map(some) : NONE;
};
// A text whose letters have these sources as well.
const along = (text, more) => (text && more.size ? { ...text, from: text.from.map((set) => union(set, more)) } : text);
const isObject = (v) => v instanceof Ref && v.what !== 'text';
// What came from somewhere that the walk did not see. A text too long for the trace looks like a constant there.
const isGiven = ({ op, v }) => op === 'given' || (op === 'const' && v instanceof Ref && v.what === 'text');
// The trace writes no symbols down, and a private name is one.
const isSymbol = ({ v }) => typeof v === 'symbol' || v instanceof Ref;
// Values that the trace does not tell where they were made, such as the bytes of getRandomValues().
const MOST_CHOICES = 32; // Promises that can be the one that came out
const isUnseen = (node) =>
  node.op === 'picked'
    ? isUnseen(node.args[0])
    : node.op === 'made' && /^(bytes|settled)$/.test(node.name) && node.v === OTHER;
// The arguments that say where something is written.
const placesIn = (name, given) => (known.PLACES[name] ?? [0]).map((n) => given[n]);
const nameOf = (key) => (isSymbol(key) ? 'a symbol' : String(key.v));
const isCipher = ({ fn, name, self }) =>
  fn.what === 'native' && interfaceOf(self?.v) === 'SubtleCrypto' && known.CIPHERS.has(name);
// The names of the fields say nothing about what is in them.
const givesNames = ({ fn, name, given }) =>
  fn.what === 'native' && /^(keys|getOwnPropertyNames|ownKeys)$/.test(name) && given[0]?.v instanceof Ref;
// What picks a value is a choice, and what may be in what picks it may be one.
const asChosen = (how) => (how === 'maybe' ? how : 'choice');
const asChoice = (set) => new Map([...set].map(([name, how]) => [name, asChosen(how)]));
const certain = (set) => new Set([...set].filter(([, how]) => how === 'value').map(([name]) => name));
// The names that are in both. Null: there was nothing yet.
const both = (a, b) => (a ? new Set([...a].filter((name) => b.has(name))) : b);
/** Notes how a source went in, unless something stronger is known. */
export function add(all, name, how) {
  if (STRENGTH[how] > (STRENGTH[all.get(name)] ?? 0)) all.set(name, how);
}
const same = (a, b) => a === b || (a.size === b.size && [...a].every(([name, how]) => b.get(name) === how));
function union(a, b) {
  if (a === b || !b.size) return a;
  if (!a.size) return b;
  spend(a.size + b.size);
  const all = new Map(a);
  for (const [name, how] of b) add(all, name, how);
  return all;
}
