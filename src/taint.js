// Follows values from what the browser told a script to what the script handed out, over a recording of every bytecode
// (engine/v8/steps.h). docs/TAINT.md says what is followed and what is not.
//
// Nothing is guessed: a text is only split into pieces when the pieces put together give exactly the text V8 had.
// Otherwise the whole text counts as made of everything that went into it.
import { Buffer } from './platform.js';
import { outputsOf, row, ruleOf } from './bytecodes.js';
import { OTHER, Ref, Shadow, isCode, isSame, stepsOf } from './shadow.js';
import * as known from './taint-names.js';

const NONE = new Map();
const NESTED = 300; // Texts made of characters of texts made of characters...
const MOST_OPEN = 1_000_000; // Values that wait for their sources at the same time, about 300 MB
const STOPPED = 'unknown: stopped, more sources may exist';
// The interface of an object of the browser, such as Navigator.
const interfaceOf = (v) => (v instanceof Ref && v.what === 'object' ? v.about : '');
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
// maps the name of each source to 'value' (it went into the calculation) or 'choice' (it only picked what was read).
// `calls`: how often something was handed to the outside at all, also constants. `odd` and `unhandled`: results that
// came out differently on paper, and bytecodes nobody knows. `stopped`: a value had more sources than were looked for.
// With any of these, the answer can lack something.
// `read`: source -> the steps at which it was read.
//
// `wanted(handed)` picks those whose pieces also get `steps`: the steps of V8, in order, that made this piece or
// something else of nothing but its sources. That costs memory, so it is only noted when it is asked for. `most`: how
// many values may wait for their sources at the same time.
export function follow(records, thread = threadsOf(records)[0], { wanted, most = MOST_OPEN } = {}) {
  const mine = records.filter((r) => `${r.process}:${r.stream}` === thread);
  const taint = new Taint(mine, wanted, most);
  const { shadow } = taint;
  shadow.run(stepsOf(mine));
  const { handed, calls, read, stopped } = taint;
  const { steps, odd, unhandled } = shadow;
  return { handed, calls, read, steps, stopped, odd, unhandled: Object.fromEntries(unhandled) };
}

// Why an answer can lack something, one sentence each. "Nothing left" is only true when this is empty.
export function doubts(records, runs) {
  const out = [];
  for (const { thread, odd, unhandled, stopped, handed } of runs) {
    const names = Object.keys(unhandled);
    if (names.length) out.push(`bytecodes that C1 does not know ran: ${names.join(', ')}`);
    if (stopped) out.push('the search for sources was stopped, more sources may exist');
    if (odd) out.push(`${odd} results came out differently than in V8, so their sources can be wrong`);
    const mine = records.filter((r) => `${r.process}:${r.stream}` === thread);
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
// Nodes of this file. A source is a place the browser told something, an unknown is one that nobody saw being written.
const made = (args, name = '') => ({ op: 'made', name, args: args.filter(Boolean), v: OTHER });
// Several reasons for one object: what they were made of counts, and not once more what the object itself holds.
const together = (args) => ({ op: 'together', args, v: OTHER });
const source = (name) => ({ op: 'source', args: [], v: OTHER, name });
const unknown = (what) => source(`unknown: ${what}`);
const SOME_OBJECT = unknown('a field of an object');
const SOME_FUNCTION = unknown('a function');

// `watch` may have load, write, put, call, at, branch, enter and leave, as src/shadow.js calls them, and
// hand(handed, node) for what goes to the outside. src/source-slice.js uses it to keep the order of what happened.
export class Taint {
  handed = [];
  calls = 0;
  stopped = false; // Whether something had too many sources to look for all of them
  read = new Map(); // Name of a source -> the V8 steps at which it was read
  #when = new WeakMap();
  #fields = new Map(); // Object -> key -> node, as the script wrote them
  #names = new Map(); // Object -> the sources of the names of its fields
  #symbols = new Map(); // Object -> what was written under symbols and private names
  #holds = new Map(); // Object -> objects that were put into it by built-in calls
  #touched = new Map(); // Object -> the last built-in call that made it or could have changed it
  #born = new Set(); // Objects that were made while the script was watched: what they hold is known
  #bytes = new Map(); // Typed array or buffer -> { node }, one for all that share their bytes
  #parents = new Set(); // Objects others can inherit from
  #dates = new Set();
  #watched; // Functions whose code is in the recording, as "script:start"
  #by = new WeakMap(); // A read nobody wrote here -> what it was made of
  #seen = new WeakSet();
  #back = new WeakMap(); // Call -> what functions of the script gave while it ran
  #targets = new WeakMap();
  #sources = new WeakMap();
  #letters = new WeakMap(); // Text -> the sources of each of its characters
  #thrown = null;
  #caught = new Map(); // Value -> node, for the variable of a `catch`
  #nested = 0;
  #wanted;
  #most;
  #watch;
  #splitting = new Set();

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
        watch.put?.(node);
      },
      call: (node, frame) => {
        seen(node);
        this.#call(node, frame);
        watch.call?.(node, frame);
      },
      at: (step, frame, instruction) => {
        this.#at(frame, instruction);
        watch.at?.(frame, instruction);
      },
      enter: (frame, caller, passed) => {
        watch.enter?.(frame, caller, passed);
        frame.passed = passed;
      },
      leave: (gone, caller) => {
        this.#leave(gone, caller);
        watch.leave?.(gone, caller);
      },
      branch: watch.branch,
      everyRead: watch.everyRead,
      caught: (frame) => this.#catch(frame),
    });
  }

  // What the browser told here, or null; what a value nobody wrote was made of; and the function that really ran.
  sourceAt = (node) => this.#own(node);
  makerOf = (node) => this.#by.get(node);
  // Tells it what a value was made of that was passed where nobody could see it.
  explain = (node, from) => this.#by.set(node, made(from, 'element'));
  targetOf = (node) => this.#target(node);
  titleOf = (node) => this.#title(this.#target(node));

  // --- What happens, in the order in which it happens ---

  // A function gave something to a built-in or to a bytecode that ran it, such as a callback, a getter or toString().
  #leave(gone, caller) {
    if (!caller || !/^(Return|SuspendGenerator)$/.test(gone.last?.name)) return;
    caller.ran = true;
    const { v } = caller.call?.callee ?? {};
    if (v instanceof Ref && v.what === 'function' && v.about === `${gone.code.script}:${gone.code.start}`) return;
    const { from, refs } = (caller.back ??= { from: NONE, refs: [] });
    if (gone.acc.v instanceof Ref) refs.push(gone.acc);
    caller.back.from = union(from, this.sources(gone.acc));
  }
  #takeBack(frame) {
    const { back } = frame;
    frame.back = null;
    return back ? [fixed(back.from), ...back.refs] : [];
  }
  #catch(frame) {
    frame.opaque = null;
    const { acc } = frame;
    if (this.#thrown && isSame(this.#thrown.v, acc.v)) this.#by.set(acc, this.#thrown);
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
    if (ruleOf(name) !== 'made' && !/^(ToObject|Construct\w*)$/.test(name)) return;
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
    const { v } = held(operands[0]) ?? {};
    frame.opaque = { instruction, node, outputs, maker: v };
    if (!/^Construct/.test(name) || !isCode(v)) return;
    if (v.what !== 'native') return;
    if (known.PLAIN.test(v.about)) return;
    listed.forEach((r, n) => held(r) && this.#hand(`new ${v.about}`, held(r), n));
  }
  #finish(frame, { instruction: { name }, node, outputs, maker }) {
    const { acc } = frame;
    const all = made([node, ...this.#takeBack(frame)], name);
    for (const register of outputs) {
      const { node: out } = frame.regs.get(register) ?? {};
      if (out?.op === 'given' && name !== 'ResumeGenerator') this.#by.set(out, all);
    }
    if (acc.op === 'given' && !(acc.v instanceof Ref)) this.#by.set(acc, all);
    const objects = node.args.filter(({ v }) => v instanceof Ref);
    // These can define getters or copy fields into an object they are given.
    if (/^(CallRuntime|CallJSRuntime|InvokeIntrinsic)/.test(name))
      for (const { v } of objects) if (isPlain(v)) this.#touch(v, all, objects);
    if (!(acc.v instanceof Ref) || isCode(acc.v)) return;
    const { id } = acc.v;
    if (/^Create(Unm|M)appedArguments$|^CreateRestParameter$/.test(name)) return this.#arguments(frame, id, name);
    if (/^Construct/.test(name)) {
      const about = maker instanceof Ref && maker.what === 'native' ? maker.about : '';
      if (about === 'Date') this.#dates.add(id);
      if (acc.op === 'given') this.#by.set(acc, all);
      // A class that was not watched put into it what nobody saw.
      if (!about && !frame.ran) return this.#touch(acc.v, made([all, SOME_FUNCTION]), objects);
      this.#born.add(id);
      if (known.SHARES.test(about)) this.#share(acc.v, objects.find(({ v }) => this.#isBuffer(v))?.v);
      if (!about) return; // Its fields were seen being written
    }
    this.#born.add(id);
    this.#touch(acc.v, all, objects);
  }
  // `arguments` and `...rest` hold what the function was given.
  #arguments(frame, id, name) {
    const { passed, code, regs } = frame;
    const named = code.params - 1; // Without `this`
    const from = name === 'CreateRestParameter' ? named : 0;
    const count = Math.max(passed.length - 1, 0);
    for (let n = from; n < Math.max(count, named); n++) {
      const node = regs.get(`a${n}`)?.node ?? passed[n + 1];
      if (node && (n < count || !passed.length)) this.#put(id, n - from, node);
    }
    // When nobody saw the call, there can be more of them.
    const all = Array.from({ length: count }, (_, n) => n < named || passed[n + 1]);
    if (passed.length && all.every(Boolean)) this.#born.add(id);
  }

  #load(node, object, key) {
    this.#when.set(node, this.shadow.steps);
    if (node.op !== 'cell' || node.from || this.#seen.has(node)) return;
    this.#seen.add(node);
    // A function that nobody watched is told when it is called.
    if (node.v === undefined || isCode(node.v)) return;
    const { v } = object;
    if (typeof v === 'string') return;
    const by = (from) => from && this.#by.set(node, from);
    if (!(v instanceof Ref)) return by(unknown('a property'));
    if (v.what === 'text') return by(object);
    const outside = this.#ownerOf(v);
    if (outside) {
      by(this.#touched.get(v.id));
      if (known.SPACES.test(key.v) && node.v instanceof Ref) this.#born.add(node.v.id);
      return this.#adopt(node.v, source(`${outside}.${nameOf(key)}`));
    }
    const from = this.#held(node, v, key);
    by(from);
    this.#adopt(node.v, from);
    // What was read there was there, though nobody saw it being put there: an object inside a literal.
    if (node.v instanceof Ref && !isSymbol(key) && !this.#fields.get(v.id)?.has(key.v)) this.#put(v.id, key.v, node);
    if (key.v === 'buffer' && v.what === 'typed' && node.v instanceof Ref) this.#share(v, node.v);
    if (key.v === 'prototype' && node.v instanceof Ref) this.#parents.add(node.v.id);
    return undefined;
  }
  // What a read is made of that Shadow did not see being written. Nothing means that it is a constant.
  #held(node, v, key) {
    const { id } = v;
    if (v.what === 'scope') return this.#variable(node, id, key);
    if (isSymbol(key)) {
      const one = this.#fields.get(id)?.get(key.cell);
      if (one && isSame(one.v, node.v)) return one;
      const more = [this.#symbols.get(id), this.#touched.get(id), this.#known(v) ? null : SOME_OBJECT].filter(Boolean);
      return node.v === undefined || !more.length ? null : made(more);
    }
    const field = this.#fields.get(id)?.get(key.v);
    if (field && isSame(field.v, node.v)) return field;
    if (key.v === 'stack') return this.#told('Error.stack');
    if (isCode(v)) return this.#ofFunction(node, v, key, field);
    const rest = this.#rest(v);
    if (rest) return rest;
    if (field && key.v !== 'length') return unknown('a field that changed');
    return this.#inherited(key);
  }
  #variable(node, id, key) {
    const field = this.#fields.get(id)?.get(key.v);
    if (field && isSame(field.v, node.v)) return field;
    // V8 puts the value of a `catch` there itself.
    const error = this.#caught.get(node.v);
    if (error) return error;
    return unknown('a variable');
  }
  #ofFunction(node, v, key, field) {
    if (key.v === 'name' || key.v === 'length') return null;
    if (this.#touched.has(v.id)) return this.#touched.get(v.id);
    if (v.what !== 'native') return unknown(field ? 'a field that changed' : 'a field of a function');
    // RegExp.$1 and the like tell of the last search.
    return known.PLAIN.test(v.about) && v.about !== 'RegExp'
      ? null
      : this.#told(`${v.about || 'a built-in function'}.${nameOf(key)}`);
  }
  #inherited(key) {
    const found = [...this.#parents].map((id) => this.#fields.get(id)?.get(key.v)).filter(Boolean);
    return found.length ? made(found) : null;
  }
  // An object that was met for the first time where it was read: what it holds came the same way.
  #adopt(v, from) {
    if (!isPlain(v) || this.#known(v)) return;
    if (from) this.#touched.set(v.id, from);
    this.#born.add(v.id);
  }
  #known = (v) => this.#born.has(v.id);

  #told(name) {
    const node = source(name);
    this.#when.set(node, this.shadow.steps);
    return node;
  }
  #put(id, key, node) {
    if (!this.#fields.has(id)) this.#fields.set(id, new Map());
    this.#fields.get(id).set(key, node);
  }
  #write(node, object, key) {
    const { v } = object;
    if (!(v instanceof Ref)) return;
    if (isSymbol(key)) {
      if (key.cell) this.#put(v.id, key.cell, node);
      this.#symbols.set(v.id, this.#more(this.#symbols.get(v.id), node));
    } else this.#put(v.id, key.v, node);
    if (key.v === '__proto__' && node.v instanceof Ref) this.#parents.add(node.v.id);
    const bytes = this.#bytes.get(v.id);
    if (bytes) bytes.node = this.#more(bytes.node, node);
    if (key.op !== 'const' && v.what !== 'scope') {
      const from = this.sources(key);
      if (from.size) this.#names.set(v.id, this.#more(this.#names.get(v.id), fixed(isList(v) ? asChoice(from) : from)));
    }
    // Setting a property of a browser object, such as document.cookie, hands the value out.
    if (interfaceOf(v)) this.#hand(`${v.about}.${nameOf(key)} =`, node, 0);
  }
  // One node for everything that was put in the same place, however often that was.
  #more(before, node) {
    const from = union(before ? this.sources(before) : NONE, this.sources(node));
    return before && from === this.sources(before) ? before : fixed(from);
  }

  // Two typed arrays, or an array and its buffer, are the same bytes: a number written as one kind is read as another.
  #isBuffer = (v) => v instanceof Ref && v.what === 'object' && !v.about;
  #share(a, b) {
    if (!b) return;
    const all = this.#bytes.get(a.id) ?? this.#bytes.get(b.id) ?? { node: null };
    for (const { id } of [a, b]) {
      if (this.#bytes.get(id) === all) continue;
      this.#bytes.set(id, all);
      for (const node of [...(this.#fields.get(id)?.values() ?? []), this.#touched.get(id)])
        if (node) all.node = this.#more(all.node, node);
      if (!this.#born.has(id)) all.node = this.#more(all.node, SOME_OBJECT);
    }
  }

  #touch(v, by, given) {
    this.#touched.set(v.id, by);
    const bytes = this.#bytes.get(v.id);
    if (bytes) bytes.node = this.#more(bytes.node, by);
    for (const node of given) {
      if (node.v.id === v.id || isCode(node.v)) continue;
      if (!this.#holds.has(v.id)) this.#holds.set(v.id, new Map());
      this.#holds.get(v.id).set(node.v.id, node);
    }
  }
  #call(node, frame) {
    this.#when.set(node, this.shadow.steps);
    // A new object holds nothing yet. What a constructor was given is seen at its bytecode, see #at.
    if (isNew(node)) {
      if (node.name === 'fresh' && node.v instanceof Ref) this.#born.add(node.v.id);
      return;
    }
    const target = this.#target(node);
    const back = [...this.#takeBack(frame), ...this.#callbacks(target)];
    if (back.length) this.#back.set(node, back);
    const passes = this.#passes(target);
    const objects = givesNames(target) ? [] : node.args.filter(({ v }) => v instanceof Ref);
    // Now, because an object that was given can hold something else later.
    if (objects.length) {
      this.sources(node);
      if (typeof node.v === 'string') this.#chars(node);
    }
    if (target.fn.what === 'native' && !passes) {
      this.calls++;
      target.given.forEach((arg, n) => this.#hand(this.#title(target), arg, n));
    }
    if (target.name === 'create' && target.given[0]?.v instanceof Ref) this.#parents.add(target.given[0].v.id);
    if (node.v instanceof Ref && !isCode(node.v)) {
      if (!this.#known(node.v) || !passes) this.#touch(node.v, node, objects);
      this.#born.add(node.v.id);
      if (target.name === 'subarray') this.#share(node.v, target.self.v);
    }
    if (!passes) for (const { v } of objects) this.#touch(v, node, objects);
    else if (target.name === 'assign' && target.given[0]?.v instanceof Ref)
      this.#touch(target.given[0].v, node, objects);
    else if (known.CHANGES.has(target.name) || known.isView(target.name))
      if (target.self?.v instanceof Ref) this.#touch(target.self.v, node, objects);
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
    const fields = this.#fields.get(list.v.id);
    if (!fields || this.#rest(list.v)) return [list];
    const all = Array.from({ length: fields.size }, (_, n) => fields.get(n));
    return all.every(Boolean) ? all : [list];
  }
  // Functions a built-in was given to run. What those of the script gave was collected when they returned.
  #callbacks(target) {
    if (!known.CALLS.has(target.name)) return [];
    return target.given.flatMap(({ v }) => {
      if (!isCode(v)) return [];
      if (v.what === 'native') return known.PASSES.has(v.about) ? [] : [source(this.#title({ fn: v, name: v.about }))];
      return v.what === 'function' && this.#watched.has(v.about) ? [] : [SOME_FUNCTION];
    });
  }
  #passes = ({ fn, name, self }) =>
    fn.what === 'native' &&
    (known.PASSES.has(name) || known.CHANGES.has(name) || known.isView(name)) &&
    (!interfaceOf(self?.v) || known.HOLDS.test(self.v.about)) &&
    !(name === 'toString' && this.#dates.has(self?.v?.id)); // That shows the time zone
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
      if (!pieces.some((p) => p.from.size)) return;
      const handed = { step: this.shadow.steps, to, argument, path, pieces };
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
      const fields = this.#fields.get(v.id);
      if (!isPlain(v)) return put(path, value);
      for (const [key, field] of fields ?? []) visit([...path, String(key)], field);
      const rest = [this.#rest(v), this.#names.get(v.id), this.#symbols.get(v.id)].filter(Boolean);
      if (rest.length) put(path, made(rest));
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

  // The chain of a hash is as long as its loop, so this keeps its own stack. Objects can hold what was made of them, so
  // nodes can form a circle: all that are in one are finished together, or one of them would lack what came later.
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
    const sets = inputs.map(([input, how]) => [this.#sources.get(input) ?? NONE, how]).filter(([set]) => set.size);
    if (node.op === 'fixed') return node.from;
    if (!own && !sets.length) return NONE;
    if (!own && sets.length === 1 && sets[0][1] === 'value') return sets[0][0];
    const all = new Map();
    for (const [set, how] of sets)
      for (const [name, was] of set) {
        const now = how === 'choice' ? 'choice' : was;
        if (all.get(name) !== 'value') all.set(name, now);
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
    if (node.op === 'source') return node.name;
    if (node.op === 'cell' && !node.from && node.as !== 'char') {
      const [object, key] = node.args;
      const plain = !(node.v instanceof Ref) || node.v.what === 'text';
      const owner = this.#ownerOf(object.v);
      return plain && owner && node.v !== undefined ? `${owner}.${nameOf(key)}` : null;
    }
    // Better a source without a proper name than one that nobody hears of.
    if (node.op === 'given' && !this.#by.has(node))
      return node.v === undefined || node.what === 'LdaConstant' ? null : `unknown: ${node.what}`;
    if (node.op !== 'call' || node.name === 'fresh') return null;
    const { v } = node.callee;
    if (isNew(node)) {
      const clock = v.about === 'Date' && !node.args.length;
      return clock || !(known.PLAIN.test(v.about) || known.HOLDS.test(v.about)) ? `new ${v.about}` : null;
    }
    const target = this.#target(node);
    return this.#passes(target) ? null : this.#title(target);
  }
  #inputs(node) {
    const value = (list) => list.filter(Boolean).map((input) => [input, 'value']);
    if (node.op === 'cell') {
      const [object, key] = node.args;
      if (node.as === 'char')
        return [
          [object, 'value'],
          [key, 'choice'],
        ];
      const from = node.from ?? this.#by.get(node);
      return [...value([from]), ...(typeof object.v === 'string' ? value([object]) : []), [key, 'choice']];
    }
    if (node.op === 'given') return value([this.#by.get(node)]);
    if (node.op === 'together') return value(node.args);
    if (node.op === 'call' && node.callee) {
      const target = this.#target(node);
      if (givesNames(target)) return value([this.#namesOf(target.given[0])]);
    }
    const args = [...node.args, ...(this.#back.get(node) ?? [])];
    if (!args.some(({ v }) => v instanceof Ref)) return value(args);
    // A calculation with an object asks it for a value; a typeof or a comparison of two objects does not.
    if (/^(typeof|isObject|instanceof|===|!|bool)$/.test(node.op)) return value(args);
    return value([...args, ...this.#inside(args, node.op === 'call' && !this.#passes(this.#target(node)))]);
  }
  // Everything the script put into objects, also into those inside them. For an object of the browser it is all that
  // can be read there, unless `closed`: a function of the browser that is given a <div> does not tell what is in it.
  #inside(nodes, closed = false) {
    const out = [];
    const open = nodes.map(({ v }) => v);
    const seen = new Set();
    while (open.length) {
      const v = open.pop();
      if (!(v instanceof Ref) || v.what === 'text' || v.what === 'scope' || seen.has(v.id)) continue;
      seen.add(v.id);
      if (!isCode(v)) {
        if (interfaceOf(v) && !isPlain(v)) {
          if (!closed) out.push(source(`${v.about}.*`));
          continue;
        }
        out.push(this.#rest(v), this.#names.get(v.id), this.#symbols.get(v.id));
      }
      for (const field of this.#fields.get(v.id)?.values() ?? []) {
        out.push(field);
        if (field.v instanceof Ref) open.push(field.v);
      }
      for (const held of this.#holds.get(v.id)?.values() ?? []) open.push(held.v);
    }
    return out.filter(Boolean);
  }
  // What else an object can hold, besides the fields the script was seen writing. Nothing: only constants.
  #rest(v) {
    const all = [this.#touched.get(v.id), this.#bytes.get(v.id)?.node, this.#known(v) ? null : SOME_OBJECT];
    const some = all.filter(Boolean);
    return some.length > 1 ? together(some) : some[0];
  }
  #namesOf(node) {
    const { v } = node ?? {};
    if (!(v instanceof Ref)) return node;
    if (interfaceOf(v)) return source(`${v.about}.*`);
    return made([this.#names.get(v.id), this.#rest(v)]);
  }
  // One character of a text has its own sources, not those of the whole text.
  #letter(node) {
    if (node.op !== 'cell' || node.from || this.#nested > NESTED) return null;
    const [object, key] = node.args;
    if (typeof object.v !== 'string' || !(key.v >= 0 && key.v < object.v.length)) return null;
    this.#nested++;
    const from = this.#chars(object)[key.v];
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
      if (this.#splitting.has(node)) return Array(node.v.length).fill(this.sources(node));
      this.#splitting.add(node);
      this.#letters.set(node, this.#split(node, depth));
      this.#splitting.delete(node);
    }
    return this.#letters.get(node);
  }
  #split(node, depth) {
    const { v, op, args } = node;
    if (typeof v !== 'string') return [];
    const whole = () => Array(v.length).fill(this.sources(node));
    if (depth > 2000) return whole();
    const made = this.#rule(node, op, args, depth);
    if (!made) return whole();
    return made.text === v ? made.from : whole();
  }
  #text(node, depth) {
    if (typeof node.v === 'string') return { text: node.v, from: this.#chars(node, depth + 1) };
    if (node.v instanceof Ref || typeof node.v === 'symbol') return null;
    const text = String(node.v);
    return { text, from: Array(text.length).fill(this.sources(node)) };
  }
  #rule(node, op, args, depth) {
    const text = (n) => (n ? this.#text(n, depth) : null);
    const glue = (parts) => (parts.every(Boolean) ? join(parts) : null);
    if (op === '+') return glue(args.map(text));
    if (op === 'cell') {
      if (node.from) return text(node.from);
      const by = this.#by.get(node);
      if (by && isSame(by.v, node.v)) return text(by);
      const [object, key] = args;
      if (typeof object.v !== 'string' || typeof key.v !== 'number') return null;
      return this.#part(text(object), key.v, key.v + 1, this.sources(key));
    }
    if (op === 'given') return this.#ofGiven(node, text);
    if (op !== 'call' || isNew(node) || this.#back.has(node)) return null;
    const target = this.#target(node);
    if (!this.#passes(target)) return null;
    const { self, given } = target;
    const number = (n, otherwise) => (n === undefined || n.v === undefined ? otherwise : n.v);
    const of = typeof self?.v === 'string' ? text(self) : null;
    switch (target.name) {
      case 'fromCharCode':
        if (!given.every((g) => typeof g.v === 'number')) return null;
        return { text: String.fromCharCode(...given.map((g) => g.v)), from: given.map((g) => this.sources(g)) };
      case 'concat':
        return of && glue([of, ...given.map(text)]);
      case 'charAt':
        return of && this.#part(of, number(given[0], 0), number(given[0], 0) + 1, NONE);
      case 'slice':
      case 'substring': {
        if (!of || [...given].some((g) => typeof g.v !== 'number' && g.v !== undefined)) return null;
        const place = (n) => (target.name === 'slice' && n < 0 ? Math.max(0, of.text.length + n) : n);
        return this.#part(of, place(number(given[0], 0)), place(number(given[1], of.text.length)), NONE);
      }
      case 'toUpperCase':
      case 'toLowerCase':
        return of && { text: of.text[target.name](), from: of.from };
      case 'encodeURIComponent':
      case 'encodeURI': {
        const plain = text(given[0]);
        if (!plain) return null;
        const encode = target.name === 'encodeURI' ? encodeURI : encodeURIComponent;
        const out = { text: '', from: [] };
        for (let n = 0; n < plain.text.length;) {
          const char = String.fromCodePoint(plain.text.codePointAt(n));
          if (!char.isWellFormed()) return null;
          const made = encode(char);
          out.text += made;
          out.from.push(...Array(made.length).fill(plain.from[n]));
          n += char.length;
        }
        return out;
      }
      case 'btoa': {
        const plain = text(given[0]);
        if (!plain) return null;
        // Four characters for three bytes: each holds bits of one or two of them.
        const length = Math.ceil(plain.text.length / 3) * 4;
        const from = Array.from({ length }, (_, n) => {
          const first = Math.floor(n / 4) * 3 + [0, 0, 1, 2][n % 4];
          const second = [first, first + 1, first + 1, first][n % 4];
          return union(plain.from[first] ?? NONE, plain.from[second] ?? NONE);
        });
        return { text: Buffer.from(plain.text, 'latin1').toString('base64'), from };
      }
      case 'join': {
        if (!isList(self?.v)) return null;
        const fields = this.#fields.get(self.v.id);
        if (!fields) return null;
        const between = given[0]?.v === undefined ? ',' : given[0].v;
        if (typeof between !== 'string') return null;
        const parts = [];
        for (let n = 0; fields.has(n); n++) {
          if (n) parts.push({ text: between, from: Array(between.length).fill(this.sources(given[0] ?? self)) });
          parts.push(text(fields.get(n)));
        }
        return glue(parts);
      }
      case 'stringify':
        return given.length === 1 && typeof node.v === 'string'
          ? this.#json(given[0], JSON.parse(node.v), depth)
          : null;
      default:
        return null;
    }
  }
  // A template asks for the text of a value.
  #ofGiven(node, text) {
    const by = this.#by.get(node);
    if (!by) return null;
    if (by.op !== 'made') return isSame(by.v, node.v) ? text(by) : null;
    const [opaque, ...back] = by.args;
    return by.name === 'ToString' && !back.length ? text(opaque.args.at(-1)) : null;
  }
  #part(whole, start, end, chosen) {
    if (!whole || !(start >= 0)) return null;
    const from = whole.from.slice(start, end).map((set) => (chosen.size ? union(set, asChoice(chosen)) : set));
    return { text: whole.text.slice(start, end), from };
  }
  // As JSON.stringify writes it. `is` is what came out. What the script did not write itself while it was watched, such
  // as the constants of a literal, has the sources of the call that made the object, or none.
  #json(node, is, depth) {
    const say = (text, from = NONE) => ({ text, from: Array(text.length).fill(from) });
    const all = () => (node ? this.sources(made([node])) : NONE);
    if (is === null || typeof is !== 'object') {
      if (typeof is !== 'string' || node?.v !== is) return say(JSON.stringify(is), all());
      const from = this.#chars(node, depth + 1);
      const parts = [say('"')];
      for (let n = 0; n < is.length;) {
        const char = String.fromCodePoint(is.codePointAt(n));
        parts.push(say(JSON.stringify(char).slice(1, -1), from[n]));
        n += char.length;
      }
      return join([...parts, say('"')]);
    }
    const ref = node?.v instanceof Ref ? node.v : null;
    const fields = ref && this.#fields.get(ref.id);
    const rest = ref ? this.#rest(ref) : node;
    const names = ref && this.#names.has(ref.id) ? this.sources(this.#names.get(ref.id)) : NONE;
    const list = Array.isArray(is);
    const parts = Object.entries(is).flatMap(([key, value], n) => {
      const field = fields?.get(list ? Number(key) : key) ?? fields?.get(Number(key));
      // One that is something else now was changed by what else the object holds, or by nobody that was seen.
      const same = field && (field.v instanceof Ref || field.v === OTHER || isSame(field.v, value));
      const from = same ? field : made([field, rest ?? (field && SOME_OBJECT)]);
      const colon = list ? [] : [say(JSON.stringify(key), names), say(':')];
      return [say(n ? ',' : ''), ...colon, this.#json(from, value, depth + 1)];
    });
    const whole = join([say(list ? '[' : '{'), ...parts, say(list ? ']' : '}')]);
    // Where something stands in a list can tell something too.
    return list && names.size ? { text: whole.text, from: whole.from.map((set) => union(set, names)) } : whole;
  }
}

// Sources that are known already.
const fixed = (from) => ({ op: 'fixed', args: [], v: OTHER, from });
// The trace writes no symbols down, and a private name is one.
const isSymbol = ({ v }) => typeof v === 'symbol' || v instanceof Ref;
const nameOf = (key) => (isSymbol(key) ? 'a symbol' : String(key.v));
const join = (parts) => ({ text: parts.map((p) => p.text).join(''), from: parts.flatMap((p) => p.from) });
// The names of the fields say nothing about what is in them.
const givesNames = ({ fn, name, given }) =>
  fn.what === 'native' && (name === 'keys' || name === 'getOwnPropertyNames') && given[0]?.v instanceof Ref;
const asChoice = (set) => new Map([...set.keys()].map((name) => [name, 'choice']));
const same = (a, b) => a === b || (a.size === b.size && [...a].every(([name, how]) => b.get(name) === how));
function union(a, b) {
  if (a === b || !b.size) return a;
  if (!a.size) return b;
  const all = new Map(a);
  for (const [name, how] of b) if (all.get(name) !== 'value') all.set(name, how);
  return all;
}
