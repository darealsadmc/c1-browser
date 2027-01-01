// Only the code that made one text, taken from a recording of every bytecode: a list of calculations in the order in
// which
// they ran, without the VM, the functions and the loops around them. src/reroll.js makes loops of it again, and
// src/slice-text.js writes it down.
//
// Nothing is guessed. Every calculation is done again while the list is made, and one that does not give what V8 had
// becomes an input with its recorded value, named as such. So the list always gives the recorded text, and the
// inputs say how much of it is explained.
import { chosenOf, isWayOut } from './equal-requests.js';
import { begins, spend, untilLimit, withLimit } from './limit.js';
import { sliceFrom } from './core.js';
import { parsedJson } from './exact-json.js';
import { CALC, isCode, isSame, OTHER, Ref, stepsOf } from './shadow.js';
import { Taint, threadsOf } from './taint.js';

const MOST_LOOPS = 50; // Inside each other, at one place in the code
const LONGEST = 200_000; // Calculations. More would not be read by anybody

const words = (text) => new Set(text.split(' '));
// Functions that give the same for the same, by what they are called on.
const OF_VALUES = words(
  'at charAt charCodeAt codePointAt concat endsWith includes indexOf lastIndexOf padEnd padStart repeat replaceAll slice split startsWith substr substring toFixed toLowerCase toPrecision toString toUpperCase trim trimEnd trimStart valueOf',
);
const OF_LISTS = words('at concat includes indexOf join keys lastIndexOf slice subarray toReversed values');
const CHANGING = words('copyWithin fill pop push reverse set shift splice unshift');
const OF_VIEWS = /^(get|set)(Big)?(Int|Uint|Float)(8|16|32|64)$/;
const isChanging = (name) => CHANGING.has(name) || (OF_VIEWS.test(name) && name.startsWith('set'));
const isOfList = (name) => OF_LISTS.has(name) || (OF_VIEWS.test(name) && name.startsWith('get'));
const OF_MATH = words(
  'abs acos acosh asin asinh atan atan2 atanh cbrt ceil clz32 cos cosh exp expm1 floor fround hypot imul log log10 log1p log2 max min pow round sign sin sinh sqrt tan tanh trunc',
);
const ALONE = words(
  'Array Boolean Number String atob btoa decodeURI decodeURIComponent encodeURI encodeURIComponent escape isFinite isNaN parseFloat parseInt unescape',
);
const OWNED = words(
  'Array.from Array.of JSON.stringify Number.parseFloat Number.parseInt Object.keys Object.values String.fromCharCode String.fromCodePoint',
);
export const KINDS = {
  i8: Int8Array,
  u8: Uint8Array,
  clamped: Uint8ClampedArray,
  i16: Int16Array,
  u16: Uint16Array,
  i32: Int32Array,
  u32: Uint32Array,
  f32: Float32Array,
  f64: Float64Array,
};
const CLASSES = Object.fromEntries([Array, ArrayBuffer, DataView, ...Object.values(KINDS)].map((c) => [c.name, c]));
const ONE = new Set(['neg', 'not', '!', 'bool', 'number', 'clamped', ...Object.keys(KINDS)]);
export const isTwo = (op) => op in CALC && !ONE.has(op) && op !== 'imul';

const isText = (v) => typeof v === 'string' || (v instanceof Ref && v.what === 'text');
const isValue = (v) => v !== OTHER && (!(v instanceof Ref) || v.what === 'text');
const isObject = (v) => v instanceof Ref && v.what !== 'text' && v.what !== 'scope' && !isCode(v);
const constant = (v) => ({ op: 'const', args: [], v });
// What was written there, for a value that was read from an object or a variable.
function plain(node) {
  while (node.op === 'cell' && node.from) node = node.from;
  return node;
}

// What happened to values and objects while the script ran, in order.
class History {
  now = 0; // The step of V8, with a fraction for what happens in the same one
  time = new WeakMap(); // Node -> when it was first there
  events = new Map(); // Object -> [{ time, key, node } | { time, call }]
  makers = new Map(); // Object -> the call that made it
  seen = new Map(); // Object -> key -> what was read there, for lists written in the code
  found = [];
  bounds = []; // Conditions that ended a loop: { op, limit: node, all: [{ time, count, answer }] }
  decisions = []; // Every branch that did not hang on a constant alone: { node, place, time }
  #asked = new Map(); // Place in the code -> its conditions that can still go on
  callbacks = new WeakMap(); // Function that was called -> what the functions it ran gave
  iterators = new Map(); // Object -> { of: what it goes through, next: number }
  rounds = new Map(); // What an iterator gave -> { of, at: number }
  memory = new Map(); // Buffer or view -> all that show the same bytes, itself among them
  sizes = new Map(); // Typed array that a function filled -> its length
  bytes = []; // Buffers and views that something outside was given: { to, node, time }

  constructor(records, thread, is, limits) {
    const mine = records.filter((r) => `${r.process}:${r.stream}` === thread);
    this.taint = new Taint(mine, undefined, undefined, {
      everyRead: true,
      put: (node) => this.#at(node),
      load: (node, object, key) => {
        this.#at(node);
        const { v } = object;
        if (key.v === 'buffer' && isObject(node.v) && this.isBytes(v)) {
          if (!this.makers.has(node.v.id)) this.makers.set(node.v.id, node);
          this.#share(v.id, node.v.id);
        }
        const round = key.v === 'done' && this.rounds.get(v?.id);
        if (round) this.#through(round.name, round.at, round.of, !node.v);
        if (!(v instanceof Ref) || node.op !== 'cell' || node.from) return;
        if (!this.seen.has(v.id)) this.seen.set(v.id, new Map());
        const all = this.seen.get(v.id);
        if (!all.has(key.v)) all.set(key.v, node);
      },
      write: (node, object, key) => {
        this.#at(node);
        const { v } = object;
        if (v instanceof Ref && v.what !== 'scope') this.#add(v.id, { time: this.tick(), key, node });
      },
      call: (node, frame) => {
        this.#at(node);
        this.#called(node, frame);
      },
      at: (frame, instruction) => this.#step(frame, instruction),
      enter: (frame, caller, passed) => this.#enter(frame, caller, passed),
      leave: (gone, caller) => this.#leave(gone, caller),
      branch: (node, answer, frame, { offset }) =>
        this.#branch(node, answer, `${frame.code.number}:${offset}`, frame.code),
      hand: (handed, node) => this.#handed(handed, node, is, true),
      constant: (handed, node) => isWayOut(handed.to) && this.#handed(handed, node, is, false),
    });
    const { shadow } = this.taint;
    const run = () => shadow.run(stepsOf(mine));
    begins('following values');
    this.ended = untilLimit(() => shadow.where, run, limits);
  }
  // `isMade`: of a reading, and not a constant.
  #handed({ to, pieces }, node, is, isMade) {
    if (node.op === 'bytes') return; // They are in this.bytes, with the buffer they stood in
    const text = pieces.map((p) => p.text).join('');
    if (is(text)) this.found.push({ to, text, pieces, node, time: this.tick(), isMade });
  }
  tick() {
    const { steps } = this.taint.shadow;
    this.now = steps > this.now ? steps : this.now + FRACTION;
    return this.now;
  }
  #share(a, b) {
    const all = new Set([a, b, ...(this.memory.get(a) ?? []), ...(this.memory.get(b) ?? [])]);
    for (const id of all) this.memory.set(id, all);
  }
  isBytes = (v) => isObject(v) && (v.what === 'typed' || this.memory.has(v.id));
  // What a call outside was given, also inside a list or an object such as the options of fetch.
  #sent(node, given, time) {
    const visit = (n, deep) => {
      if (!isObject(n?.v)) return;
      if (this.isBytes(n.v)) this.bytes.push({ to: this.taint.titleOf(node), node: n, time });
      else if (deep) for (const e of this.events.get(n.v.id) ?? []) visit(e.node, deep - 1);
    };
    for (const n of given) visit(n, 2);
  }
  #at(node) {
    if (!this.time.has(node)) this.time.set(node, this.tick());
  }
  // `i < length`. Which of the two depends on an input is only known later, so both ways round are kept.
  #branch(asked, answer, place, { script, start, name }) {
    const time = this.tick();
    const decision = { node: asked, answer, place, script, start, name, time };
    if (asked.op !== 'const') this.decisions.push(decision);
    let condition = plain(asked);
    while (condition.op === '!' || condition.op === 'bool') {
      if (condition.op === '!') answer = !answer;
      condition = plain(condition.args[0]);
    }
    const { op, args } = condition;
    if (!(op in COMPARES) || typeof args[0].v !== 'number' || typeof args[1].v !== 'number') return;
    const [left, right] = args.map(plain);
    if (right.op !== 'const') this.#bound(place, left, right, op, answer, decision);
    if (left.op !== 'const') this.#bound(place, right, left, COMPARES[op], answer, decision);
  }
  // Only those are kept that ask with one more each time, about the same limit, until the answer is another one.
  #bound(place, counter, limit, op, answer, decision) {
    const count = counter.v;
    // In a VM all loops ask at the same place, so several go on there at once.
    if (!this.#asked.has(place)) this.#asked.set(place, new Map());
    const open = this.#asked.get(place); // What will be asked next -> the conditions until then
    const now = `${op} ${limit.v} ${count}`;
    const run = open.get(now) ?? { op, limit, all: [] };
    open.delete(now);
    run.all.push({ time: this.tick(), count, counter, answer, decision });
    const isOver = run.all.length > 1 && run.all.at(-2).answer !== answer;
    if (isOver && run.all.length > 2) this.bounds.push(run);
    if (!isOver) open.set(`${op} ${limit.v} ${count + 1}`, run);
    if (open.size > MOST_LOOPS) open.delete(open.keys().next().value);
  }
  #through(place, count, list, answer) {
    this.#bound(place, constant(count), { op: 'length', args: [list], v: 0, isLength: true }, '<', answer);
  }
  // Two bytecodes go through what they are given without a call that anybody could see.
  #waiting = new WeakMap();
  #step(frame, { name, operands }) {
    const before = this.#waiting.get(frame);
    if (before) {
      this.#waiting.delete(frame);
      const { v } = frame.acc;
      if (isObject(v) && before.isSpread) {
        const maker = { op: 'spread', args: [before.of], v };
        this.makers.set(v.id, maker);
        this.#at(maker);
      }
      if (isObject(v) && !before.isSpread) this.iterators.set(v.id, { of: before.of, next: 0 });
    }
    if (name === 'CreateArrayFromIterable') this.#waiting.set(frame, { of: frame.acc, isSpread: true });
    if (name === 'GetIterator') this.#waiting.set(frame, { of: frame.regs.get(operands[0])?.node });
  }
  #add(id, event) {
    if (!this.events.has(id)) this.events.set(id, []);
    this.events.get(id).push(event);
  }
  #called(node) {
    const { v } = node;
    if (isObject(v) && !this.makers.has(v.id) && !this.events.has(v.id)) this.makers.set(v.id, node);
    if (!node.callee) return;
    const { name, self, given, fn } = this.taint.targetOf(node);
    const time = this.time.get(node);
    if (fn.what !== 'native') return;
    this.#madeBytes(node, name, self);
    const through = name === 'next' && this.iterators.get(self?.v?.id);
    if (through && isObject(v)) {
      this.rounds.set(v.id, { of: through.of, at: through.next++, name: `iterator ${self.v.id}` });
      return;
    }
    if (isChanging(name) && isObject(self?.v)) this.#add(self.v.id, { time, call: node });
    else if (!isKnown(name, self) && !(node.name === 'new' && fn.about in CLASSES)) {
      this.#sent(node, node.name === 'new' ? node.args : given, time);
      for (const { v } of given) if (isObject(v)) this.#add(v.id, { time, call: node, isUnknown: true });
    }
    const gave = this.callbacks.get(node.callee);
    if (name === 'from' && gave && v?.what === 'typed') this.sizes.set(v.id, gave.length);
    if ((name === 'map' || name === 'from') && gave && isObject(v))
      gave.forEach((g, n) => this.#add(v.id, { time, key: constant(n), node: g }));
    if (gave?.of) this.#through(gave.name, gave.first + gave.length, gave.of, false);
    this.callbacks.delete(node.callee);
  }
  // Which buffers and views show the same bytes. A copy, such as slice() makes, shows its own.
  #madeBytes(node, name, self) {
    const { v } = node;
    const [first] = node.args; // Of a constructor, which has no receiver
    if (!isObject(v)) return;
    const isNew = node.name === 'new';
    if (isNew && node.callee.v.about === 'ArrayBuffer') this.#share(v.id, v.id);
    else if (isNew && node.callee.v.about in CLASSES && this.isBytes(first?.v) && first.v.what !== 'typed')
      this.#share(v.id, first.v.id);
    else if (name === 'subarray' && this.isBytes(self?.v)) this.#share(v.id, self.v.id);
    else if (name === 'slice' && this.isBytes(self?.v)) this.#share(v.id, v.id);
  }
  // A built-in runs a function with the elements of a list. Nobody saw them being passed, but where they stand is
  // known.
  #enter(frame, caller, passed) {
    const { call } = caller ?? {};
    const isFrom = call?.name === 'from' && call.args.length > 1;
    if (!call || passed.length || !(isFrom || RUNS.has(call.name))) return;
    const list = isFrom ? call.args[0] : call.receiver;
    if (!isObject(list?.v) && !(isFrom && isText(list?.v))) return;
    const gave = this.callbacks.get(call.callee) ?? [];
    this.callbacks.set(call.callee, gave);
    const hasSum = /^reduce$/.test(call.name);
    const first = hasSum && call.args.length < 2 ? 1 : 0;
    const n = gave.length + first;
    Object.assign(gave, { of: list, first, name: gave.name ?? `callback ${this.tick()}` });
    this.#through(gave.name, n, list, true);
    const element = (at, v) => {
      const node = {
        op: 'cell',
        args: [list, constant(at)],
        v,
        cell: null,
        from: isText(list.v) ? undefined : this.at(list.v.id, at),
      };
      if (node.from && !isSame(node.from.v, v)) node.from = undefined;
      if (!node.from) this.taint.explain(node, [list]);
      this.#at(node);
      return node;
    };
    const [, one, other] = frame.given;
    const sum = hasSum && (gave.at(-1) ?? call.args[1] ?? element(0, one));
    passed.push(undefined, ...(hasSum ? [sum] : []), element(n, hasSum ? other : one), constant(n));
  }
  #leave(gone, caller) {
    const gave = caller?.call && this.callbacks.get(caller.call.callee);
    if (gave && gone.last?.name === 'Return') gave.push(gone.acc);
  }
  // What stands in an object now, if only the script itself wrote into it.
  at(id, key) {
    const all = this.events.get(id) ?? [];
    if (all.some((e) => e.call)) return undefined;
    return all.findLast((e) => e.key.v === key)?.node ?? this.seen.get(id)?.get(key);
  }
}
const COMPARES = { '<': '>', '>': '<', '<=': '>=', '>=': '<=' }; // The same with its sides changed
const FRACTION = 2 ** -20; // Between two things that happen in one step
const RUNS = words('every filter find findIndex flatMap forEach map reduce some');
// The object of a function such as Math.floor. The steps do not name objects of the language, but these functions
// exist
// only there; and what one gives is compared anyway.
function ownerOf(self, name) {
  if (self?.v instanceof Ref && self.v.what === 'native') return self.v.about;
  return name === 'stringify' ? 'JSON' : OF_MATH.has(name) ? 'Math' : '';
}

const isEncoder = (name, self) => name === 'encode' && self?.v instanceof Ref && self.v.about === 'TextEncoder';

const isKnown = (name, self) =>
  [OF_LISTS, OF_VALUES, RUNS, ALONE, OF_MATH].some((names) => names.has(name)) ||
  OF_VIEWS.test(name) ||
  isEncoder(name, self) ||
  OWNED.has(`${ownerOf(self, name)}.${name}`);

// The calculations behind one text. A line is { op, args, v, name? }: `args` are { c: constant } or { s: line }, `v`
// what
// it gave. Lines with `effect` change the object that is their first argument. With `isSpread` the last argument is a
// list of arguments.
class Slice {
  lines = [];
  inputs = [];
  tables = 0; // Lists of which only the entries that were read are known
  #done = new Map(); // Node -> argument
  #objects = new Map(); // Object -> its line
  #kept = new Set(); // Objects that stay objects, because an input decides what is read or written in them

  // `until`: when the text or the object was handed out. What happens to an object later is not in it.
  constructor(history, target, until = history.now) {
    Object.assign(this, { history, target, until, taint: history.taint });
    this.#findMoved();
    this.#settle();
    const { nodes, events } = this.#needed;
    // Everything in the order in which it happened; what has no time of its own comes right before its first use.
    const timed = [
      ...[...nodes].filter((n) => history.time.has(n)).map((node) => ({ time: history.time.get(node), node })),
      ...events.map((e) => ({ time: e.time, event: e })),
    ].sort((p, q) => p.time - q.time);
    for (const { node, event, time } of timed) {
      this.#now = time;
      if (event) this.#happen(event);
      else if (!isObject(node.v)) this.#line(node);
    }
    this.result = this.#line(target);
    this.limits = this.#limits(nodes);
    this.decisions = this.#decisions();
  }
  // What ended the loops of the script, where it depends on an input and the calculations need it anyway:
  // { op, all: [{ time, count }], line }, with `line` for the limit. It is not one of the lines.
  #limits(nodes) {
    const out = [];
    for (const { limit, op, all } of this.history.bounds) {
      if (!all.every((a) => this.isFixed(a.counter))) continue;
      const form = limit.isLength ? { op: 'item', args: [limit.args[0], constant('length')] } : this.#form(limit);
      const isHere = (n) => (isObject(n.v) ? this.#objects.has(n.v.id) : nodes.has(plain(n)) || this.isFixed(n));
      if (form.op === 'input' || !form.args.every((n) => n && isHere(n))) continue;
      if (form.args.every((n) => !isObject(n.v) && this.isFixed(n))) continue;
      const line = { op: form.op, name: form.name, args: form.args.map(this.#argument) };
      try {
        line.v = evaluate(line, line.args.map(valueOf));
      } catch {
        continue;
      }
      const end = all.at(-1).count;
      const isEnd = CALC[op](end, line.v) === all.at(-1).answer && (limit.isLength || line.v === limit.v);
      if (typeof line.v === 'number' && isEnd && all.at(-2).answer !== CALC[op](end, line.v))
        out.push({ op, all, line });
    }
    return out;
  }
  // Branches that an input decided before the text was there. They are taken here as they were.
  #decisions() {
    const until = (!isObject(this.target.v) && this.history.time.get(this.target)) || this.until;
    return this.history.decisions.filter(({ node, time }) => time < until && !this.isFixed(node));
  }
  #now = 0;

  // --- What is needed ---

  // Whether a value is the same for all inputs. src/taint.js follows what was written, and not that an input can
  // decide
  // where; so a read from such an object counts as open, and with it whatever was made of it.
  #fixed = new Map();
  isFixed(node) {
    const stack = [node];
    while (stack.length) {
      spend();
      const top = stack.at(-1);
      if (this.#fixed.has(top)) {
        stack.pop();
        continue;
      }
      if (this.taint.sources(top).size || this.#isMoved(top)) {
        this.#fixed.set(top, false);
        continue;
      }
      const from = this.#moves.size ? [...top.args, top.from, this.taint.makerOf(top)].filter(Boolean) : [];
      const open = from.filter((n) => !this.#fixed.has(n) && !this.#asked.has(n));
      if (open.length) {
        this.#asked.add(top);
        stack.push(...open);
        continue;
      }
      this.#asked.delete(top);
      this.#fixed.set(top, from.every((n) => this.#fixed.get(n) ?? true)); // prettier-ignore
    }
    return this.#fixed.get(node);
  }
  #asked = new Set();
  #moves = new Map(); // Object -> when an input first decided where something stands in it
  #isMoved = (node) =>
    node.op === 'cell' && this.history.time.get(node) > (this.#moves.get(node.args[0].v?.id) ?? Infinity);
  #findMoved() {
    const all = [...this.history.events].flatMap(([id, list]) => list.map((e) => ({ id, e })));
    // A function that nobody knows may have changed something or not: src/shadow.js sees that by the values.
    const written = new Set();
    for (const { id, e } of all.sort((p, q) => p.e.time - q.e.time)) {
      // fill() on a new list moves nothing that anybody had put there.
      const isFirst =
        e.call && !written.has(id) && this.#inputsOf(e.call).every((n) => isObject(n.v) || this.isFixed(n));
      written.add(id);
      if (!this.#moves.has(id) && !e.isUnknown && !isFirst && (e.call || !this.isFixed(e.key)))
        for (const one of this.history.memory.get(id) ?? [id]) if (!this.#moves.has(one)) this.#moves.set(one, e.time);
    }
  }
  #needed;
  #settle() {
    for (;;) {
      const before = this.#kept.size;
      this.#needed = this.#collect();
      this.#isSettled = this.#kept.size === before;
      if (this.#isSettled) return;
    }
  }
  #collect() {
    const nodes = new Set();
    const until = new Map(); // Object -> up to when its events are needed
    const events = new Set();
    const births = new Set();
    // Each with the moment at which it was used: an object holds what was written into it until then.
    const open = [[this.target, this.until]];
    const use = (nodes, time) => {
      for (const node of nodes) if (node) open.push([node, time]);
    };
    const need = (id, time) => {
      this.#kept.add(id);
      const from = until.get(id) ?? -1;
      if (time <= from) return;
      until.set(id, time);
      const maker = this.history.makers.get(id);
      const born = this.history.time.get(maker) ?? time;
      const form = maker && this.#makerForm(maker);
      if (form) use(form.args, born);
      // What is made of another object is made when that one held what it held then.
      if (form?.args.some((a) => isObject(a.v)) && !births.has(id)) {
        births.add(id);
        events.add({ id, time: born, isBirth: true });
      }
      for (const other of this.history.memory.get(id) ?? []) need(other, time);
      for (const e of this.history.events.get(id) ?? []) {
        if (e.time > time) break;
        if (e.isUnknown) continue;
        // An object inside is read when this one is, with everything that was written into it until then.
        if (e.node && isObject(e.node.v)) need(e.node.v.id, time);
        if (e.time <= from) continue;
        events.add(Object.assign(e, { id }));
        use(e.call ? this.#inputsOf(e.call) : [e.key, e.node], e.time);
      }
    };
    while (open.length) {
      spend();
      const [node, used] = open.pop();
      if (nodes.has(node)) continue;
      if (isObject(node.v)) {
        need(node.v.id, used);
        continue;
      }
      if (node.op === 'const' || this.isFixed(node)) continue;
      nodes.add(node);
      if (nodes.size > LONGEST) throw new Error(`More than ${LONGEST} calculations made this`);
      use(this.#form(node).args, this.history.time.get(node) ?? used);
    }
    return { nodes, events: [...events] };
  }
  #inputsOf(call) {
    const { self, given } = this.taint.targetOf(call);
    return [self, ...given].filter((a) => a && !isCode(a.v));
  }

  // How a value is calculated: { op, args, name? }, or { op: 'input', name } when nobody can say.
  #forms = new Map();
  #form(node) {
    // While it is not known yet which objects stay, the same value can still get another form.
    if (!this.#isSettled) return this.#newForm(node);
    if (!this.#forms.has(node)) this.#forms.set(node, this.#newForm(node));
    return this.#forms.get(node);
  }
  #isSettled = false;
  #newForm(node) {
    const input = (name) => ({ op: 'input', name, args: [] });
    const own = this.taint.sourceAt(node);
    if (node.op === 'cell') {
      const [object, key] = node.args;
      if (node.as === 'char') return { op: 'method', name: 'charCodeAt', args: [object, key] };
      if (isText(object.v)) return { op: 'item', args: [object, key] };
      if (this.#mustStay(node, object, key)) return { op: 'item', args: [object, key] };
      if (node.from) return { op: 'same', args: [node.from] };
      const round = isObject(object.v) && this.history.rounds.get(object.v.id);
      if (round && key.v === 'value') return { op: 'item', args: [round.of, constant(round.at)] };
      if (own) return input(own);
      const by = this.taint.makerOf(node);
      if (by && by.op !== 'made' && isValue(by.v) && isSame(by.v, node.v)) return { op: 'same', args: [by] };
      return isObject(object.v) && this.#canStay(object.v) ? { op: 'item', args: [object, key] } : input(null);
    }
    if (own) return input(own);
    if (node.op === 'given') {
      const by = this.taint.makerOf(node);
      if (by?.op === 'made' && by.name === 'ToString') {
        const [opaque] = by.args;
        const from = opaque.args?.at(-1);
        if (from && isValue(from.v)) return { op: 'String', args: [from] };
      }
      if (by && by.op !== 'made' && isValue(by.v) && isSame(by.v, node.v)) return { op: 'same', args: [by] };
      return input(null);
    }
    if (node.op === 'call') return this.#isCall(node) ? this.#callForm(node) : input(null);
    if (node.op === 'typeof' || node.op === 'imul' || node.op in CALC) return { op: node.op, args: node.args };
    return input(null);
  }
  #isCall(node) {
    if (!node.callee) return false;
    const { fn, name, self, given } = this.taint.targetOf(node);
    if (fn.what !== 'native' || given.some((g) => !g || isCode(g.v))) return false;
    if (isText(self?.v) || typeof self?.v === 'number') return OF_VALUES.has(name);
    if (isEncoder(name, self)) return given.length === 1 && isText(given[0].v);
    if (isObject(self?.v) && (isOfList(name) || isChanging(name)))
      return self.v.what !== 'object' || this.history.isBytes(self.v);
    const owner = ownerOf(self, name);
    return (owner === 'Math' && OF_MATH.has(name)) || OWNED.has(`${owner}.${name}`) || ALONE.has(name);
  }
  #callForm(node) {
    const { name, self, given, isSpread } = this.taint.targetOf(node);
    if (isEncoder(name, self)) return { op: 'encode', args: given };
    const isOn =
      isText(self?.v) ||
      typeof self?.v === 'number' ||
      (isObject(self?.v) && (self.v.what !== 'object' || this.history.isBytes(self.v)));
    if (isOn) return { op: 'method', name, args: [self, ...given], isSpread };
    const owner = ownerOf(self, name);
    const isOwned = (owner === 'Math' && OF_MATH.has(name)) || OWNED.has(`${owner}.${name}`);
    return { op: 'function', name: isOwned ? `${owner}.${name}` : name, args: given, isSpread };
  }
  // How an object was made, if that can be done again: { op, args, name }.
  #makerForm(maker) {
    if (maker.op === 'spread') return maker;
    if (maker.op === 'cell') return { op: 'item', args: maker.args };
    if (!maker.callee) return null;
    // Array(3) that the script fills itself is a list like any other. Its length counts only when it is used whole.
    const [first] = this.history.events.get(maker.v.id) ?? [];
    if (maker.name === 'Array' && first && !first.call) return null;
    if (maker.name !== 'new') return this.#isCall(maker) ? this.#callForm(maker) : null;
    const { about: name } = maker.callee.v;
    if (!(name in CLASSES) || maker.args.some((a) => isCode(a.v))) return null;
    return { op: 'new', name, args: maker.args };
  }
  // An object can be done again if everything that happened to it is understood.
  #canStay(v) {
    const maker = this.history.makers.get(v.id);
    if (maker?.callee && !this.#isCall(maker) && maker.name !== 'new' && maker.name !== 'fresh')
      return maker.name === 'map' || (maker.name === 'from' && this.history.sizes.has(v.id));
    const before = (this.history.events.get(v.id) ?? []).filter((e) => e.time < this.until);
    return !before.some((e) => e.isUnknown || (e.call && !this.#isCall(e.call)));
  }
  // The value that was written there is only the right one for the recorded input if an input chose the place.
  #mustStay(node, object, key) {
    if (!isObject(object.v) || !this.#canStay(object.v)) return false;
    return !this.isFixed(key) || this.#isMoved(node);
  }

  // --- Doing it again ---

  #push(line, own) {
    line.id = this.lines.length;
    line.time = this.#now;
    line.step = Math.floor(own ?? this.#now); // The one of V8 in which it happened
    this.lines.push(line);
    return line;
  }
  // The argument that stands for a node: chains are as long as their loop, so this keeps its own stack.
  #line(node) {
    const stack = [node];
    while (stack.length) {
      spend();
      const top = stack.at(-1);
      if (this.#done.has(top)) {
        stack.pop();
        continue;
      }
      const isKnown = top.op === 'const' || (!isObject(top.v) && this.isFixed(top));
      if (isKnown && isValue(top.v)) {
        this.#done.set(top, { c: top.v instanceof Ref ? this.#whole(top) : top.v });
        continue;
      }
      if (isObject(top.v)) {
        this.#done.set(top, { s: this.#object(top.v) });
        continue;
      }
      const form = this.#form(top);
      const open = form.args.filter((a) => !this.#done.has(a) && !isObject(a.v));
      if (open.length) {
        stack.push(...open.reverse());
        continue;
      }
      this.#done.set(top, this.#make(top, form));
    }
    return this.#done.get(node);
  }
  // A long text of which the steps only hold the beginning.
  #whole(node) {
    return node.v.about;
  }
  #argument = (node) => (isObject(node.v) ? { s: this.#object(node.v) } : this.#line(node));
  #make(node, form) {
    if (form.op === 'input') return this.#input(node, form.name);
    if (form.op === 'same') return this.#argument(form.args[0]);
    const args = form.args.map(this.#argument);
    const line = { op: form.op, args, ...(form.name && { name: form.name }), ...(form.isSpread && { isSpread: true }) };
    const v = this.#try(line, node);
    if (!Object.is(v, node.v) && !isSame(v, node.v)) return this.#input(node, null);
    line.v = v;
    return { s: this.#push(line, this.history.time.get(node)) };
  }
  #try(line, node) {
    try {
      const v = evaluate(line, line.args.map(valueOf));
      const isJson = line.name === 'JSON.stringify' && typeof node.v === 'string' && line.args.length === 1;
      if (v === node.v || !isJson) return v;
      if (!this.#complete(line.args[0], parsedJson(node.v))) return OTHER;
      return evaluate(line, line.args.map(valueOf));
    } catch {
      return OTHER;
    }
  }
  // Fields that were written in the code of a literal are not in the steps, but the JSON has them. Not for a field
  // that
  // was seen being written: its value would hide where it came from.
  #complete({ s: line }, is) {
    if (line?.op !== 'list' || line.kind || !is || typeof is !== 'object') return false;
    const written = new Set((this.history.events.get(line.object) ?? []).map((e) => String(e.key?.v)));
    const first = Array.isArray(is) ? [] : {};
    for (const [key, value] of Object.entries(is)) {
      const mine = line.v[key];
      if (mine === undefined && written.has(key)) return false;
      if (mine === undefined) first[key] = value;
      else {
        const inner = line.changes?.get(key);
        if (inner?.s?.op === 'list') this.#complete(inner, value);
        first[key] = mine;
      }
    }
    for (const key of Object.keys(line.v)) delete line.v[key];
    Object.assign(line.v, first);
    line.first = {
      ...(line.first ?? {}),
      ...Object.fromEntries(Object.entries(first).filter(([key]) => !line.changes?.has(key))),
    };
    line.order = Object.keys(first);
    return true;
  }
  #input(node, name) {
    const v = node.v instanceof Ref ? node.v.about : node.v;
    const isCall = node.op === 'call';
    const known = !isCall && this.inputs.find((i) => i.name === name && name && i.v === v);
    if (known) return { s: known };
    const from = [...this.taint.sources(node).keys()];
    const step = Math.floor(this.history.time.get(node) ?? this.#now);
    const line = { op: 'input', args: [], name, v, from, step };
    this.inputs.push(line);
    return { s: line };
  }

  // --- Objects ---

  #object(v) {
    if (this.#objects.has(v.id)) return this.#objects.get(v.id);
    const maker = this.history.makers.get(v.id);
    let line;
    const form = maker && this.#makerForm(maker);
    if (form) {
      line = {
        op: form.op,
        name: form.name,
        args: form.args.map(this.#argument),
        ...(form.isSpread && { isSpread: true }),
      };
      try {
        line.v = evaluate(line, line.args.map(valueOf));
      } catch {
        line = null;
      }
    }
    if (!line) {
      line = {
        op: 'list',
        args: [],
        first: this.#literal(v),
        isList: v.what === 'Array',
        kind: v.what === 'typed' ? v.about : null,
        size: this.history.sizes.get(v.id) ?? 0,
        object: v.id,
        changes: new Map(),
      };
      line.v = freshOf(line);
    }
    const memory = this.history.memory.get(v.id);
    if (memory) line.memory = memory;
    this.#objects.set(v.id, line);
    this.#push(line);
    return line;
  }
  // What an object held before the script wrote into it, as far as it was read.
  #literal(v) {
    const first = {};
    const written = new Set();
    for (const e of this.history.events.get(v.id) ?? []) if (!e.call) written.add(e.key.v);
    for (const [key, node] of this.history.seen.get(v.id) ?? [])
      if (
        key !== 'length' &&
        isValue(node.v) &&
        node.v !== undefined &&
        !isCode(node.v) &&
        this.isFixed(node) &&
        !written.has(key)
      )
        first[key] = node.v;
    return first;
  }
  #happen({ id, key, node, call, isBirth }) {
    if (isBirth) {
      this.#object({ id, ...this.#about(id) });
      return;
    }
    const line = this.#objects.get(id) ?? this.#object({ id, ...this.#about(id) });
    if (call) {
      const { name, given, isSpread } = this.taint.targetOf(call);
      const args = [{ s: line }, ...given.map(this.#argument)];
      const effect = { op: 'method', name, args, effect: true, ...(isSpread && { isSpread }) };
      try {
        effect.v = evaluate(effect, args.map(valueOf));
      } catch {
        return; // What is read from the object afterwards is not what it was, and becomes an input
      }
      this.#push(effect);
      this.#done.set(call, { s: effect });
      return;
    }
    const args = [{ s: line }, this.#argument(key), this.#argument(node)];
    const [object, at, value] = args.map(valueOf);
    if (at === 'length' && object.length === value) return; // push() and pop() write it, and here it follows by itself
    object[at] = value;
    line.changes?.set(String(at), args[2]);
    this.#push({ op: 'store', args, effect: true, v: undefined });
  }
  #about(id) {
    const maker = this.history.makers.get(id);
    return maker ? { what: maker.v.what, about: maker.v.about } : { what: 'Array', about: '' };
  }
}
export const valueOf = (a) => ('c' in a ? a.c : a.s.v);
export function freshOf({ first, isList, kind, size = 0 }) {
  if (kind) {
    const all = Object.entries(first);
    const length = Math.max(size, ...all.map(([k]) => Number(k) + 1));
    spend(length);
    const out = new KINDS[kind](length);
    return Object.assign(out, first);
  }
  return Object.assign(isList ? [] : {}, first);
}

// Does one line with real values.
export function evaluate({ op, name, isSpread }, values) {
  if (isSpread) values = [...values.slice(0, -1), ...values.at(-1)];
  if (op === 'typeof') return typeof values[0];
  if (op === 'String') return String(values[0]);
  if (op === 'item') return values[0][values[1]];
  if (op === 'new') return new CLASSES[name](...values);
  if (op === 'spread') return [...values[0]];
  if (op === 'encode') return new TextEncoder().encode(values[0]);
  if (op in CALC) return CALC[op](...values);
  if (op === 'method') {
    const [self, ...given] = values;
    if (typeof self[name] !== 'function') throw new Error(`No ${name} here`);
    return self[name](...given);
  }
  if (op === 'function') return functionNamed(name)(...values);
  throw new Error(`Nothing is known about ${op}`);
}
const GLOBALS = { Array, JSON, Math, Number, Object, String };
function functionNamed(name) {
  const [owner, own] = name.split('.');
  return own ? GLOBALS[owner][own].bind(GLOBALS[owner]) : globalThis[name];
}

const BEHIND = { part: 0.95 }; // Room for the calculations, also when the trace has filled its own
const MOST_BYTES = 12; // Buffers handed out that are looked at, the ones that were sent first

/** The bytes that a buffer or a view shows, also one of another realm; undefined for everything else. */
export function bytesOf(v) {
  if (ArrayBuffer.isView(v)) return new Uint8Array(v.buffer, v.byteOffset, v.byteLength);
  return Object.prototype.toString.call(v) === '[object ArrayBuffer]' ? new Uint8Array(v) : undefined;
}

// What was handed out as text, or as bytes: { slice, to, text } or { slice, to, bytes }. Bytes that `is` does not
// accept
// are given too, as `nearly`, when they are as many as were `sent`: a part of them came from somewhere else.
// `which` is placeAmong() for a page that sent the same several times. Of equal bytes nobody can tell which they are.
function choose(history, is, sent, which) {
  const last = (list) => [...list].reverse().sort((p, q) => isWayOut(q.to) - isWayOut(p.to));
  const { chosen, isUnsure } = chosenOf(history.found, which);
  const text = chosen ?? last(history.found.filter((h) => h.isMade))[0];
  const cutAt = ({ node, time, ...rest }) => ({ slice: new Slice(history, node, time), ...rest, isUnsure });
  if (text) return cutAt(text);
  let nearly = null;
  const all = new Map(last(history.bytes).map((b) => [`${b.node.v.id} ${b.time}`, b]));
  for (const { to, node, time } of [...all.values()].slice(0, MOST_BYTES)) {
    const slice = new Slice(history, node, time);
    const bytes = bytesOf(slice.result.s?.v);
    if (bytes && is(bytes)) return { slice, to, bytes: Uint8Array.from(bytes), isUnsure };
    if (bytes && sent && bytes.length === sent.length) nearly ??= { slice, to, bytes: sent };
  }
  const [constant] = history.found;
  return constant ? cutAt(constant) : nearly;
}

// Does the calculations again that the core finds, each as soon as it is found: only one that gives what V8 had is a
// line.
// The core knows lines, objects and inputs by the order in which they were made. What it says comes through SAID of
// src/core.js.
class Again {
  isUnsure;
  #is;
  #sent;
  #which;
  #lists = []; // Of each text or buffer that was looked at: { lines, inputs, bytes, all, named, objects }
  #now;
  #open; // The calculation that the core asked for last
  constructor(is, sent, which) {
    [this.#is, this.#sent, this.#which] = [is, sent, which];
  }
  made = (n) => this.#now.all[n];
  begins() {
    this.#now = { lines: [], inputs: [], all: [], named: new Map(), objects: new Map() };
    this.#lists.push(this.#now);
    return 0;
  }
  goesTo(n) {
    return (this.#now = this.#lists[n]);
  }
  chooses(found) {
    const { chosen, isUnsure } = chosenOf(found, this.#which);
    this.isUnsure = isUnsure;
    return found.indexOf(chosen) + 1;
  }
  #push(line, time, own = time) {
    const { lines } = this.#now;
    lines.push(Object.assign(line, { id: lines.length, time, step: Math.floor(own) }));
    return 1;
  }
  #keep(line) {
    this.#now.all.push(line);
    return line;
  }

  line(line, v, time, own) {
    this.#open = { line, v, time, own };
    return this.#tried();
  }
  written(n, keys) {
    this.#now.objects.get(this.made(n)).written = keys;
    return this.#tried();
  }
  #tried() {
    const { line, v, time, own } = this.#open;
    try {
      // With a value that nobody knows, a comparison could still give the right answer by chance.
      if (line.args.some((a) => valueOf(a) === OTHER)) throw new Error('One of the values is not known');
      const isJson = line.name === 'JSON.stringify' && typeof v === 'string' && line.args.length === 1;
      line.v = evaluate(line, line.args.map(valueOf));
      // One object that is complete can already make it right, and the others still have to be.
      if (isJson && (this.#open.isIncomplete || line.v !== v)) {
        this.#open.isIncomplete = true;
        if (!this.#complete(line.args[0], parsedJson(v))) return 0;
        line.v = evaluate(line, line.args.map(valueOf));
      }
    } catch (e) {
      if (e instanceof NotKnown) return e.object + 2;
      // The trace has this for a value that it does not hold, so there is nothing to compare with.
      if (v === OTHER) line.isUnchecked = true;
      line.v = OTHER;
    }
    if (!Object.is(line.v, v) && !isSame(line.v, v)) return 0;
    return this.#push(this.#keep(line), time, own);
  }
  // Fields that were written in the code of a literal are not in the steps, but the JSON has them. Not for a field that
  // was seen being written: its value would hide where it came from.
  #complete({ s: line }, is) {
    if (line?.op !== 'list' || line.kind || !is || typeof is !== 'object') return false;
    const { number, written } = this.#now.objects.get(line);
    if (!written) throw new NotKnown(number);
    const first = Array.isArray(is) ? [] : {};
    for (const [key, value] of Object.entries(is)) {
      const mine = line.v[key];
      if (mine === undefined && written.has(key)) return false;
      if (mine === undefined) first[key] = value;
      else {
        const inner = line.changes?.get(key);
        if (inner?.s?.op === 'list') this.#complete(inner, value);
        first[key] = mine;
      }
    }
    for (const key of Object.keys(line.v)) delete line.v[key];
    Object.assign(line.v, first);
    line.first = {
      ...line.first,
      ...Object.fromEntries(Object.entries(first).filter(([key]) => !line.changes.has(key))),
    };
    line.order = Object.keys(first);
    return true;
  }

  // Gives the number of the input. One that was read before in the same way is the same.
  input(name, v, { from, time }, isCall) {
    const { all, inputs, named } = this.#now;
    if (!named.has(name)) named.set(name, new Map());
    const known = named.get(name);
    const isKnown = known.has(v) && !Number.isNaN(v);
    if (name && !isCall && isKnown) return known.get(v);
    if (!isKnown) known.set(v, all.length);
    inputs.push(this.#keep({ op: 'input', args: [], name, v, from, step: Math.floor(time) }));
    return all.length - 1;
  }

  object(line, memory, time) {
    try {
      line.v = evaluate(line, line.args.map(valueOf));
    } catch {
      return 0;
    }
    return this.#object(line, memory, time);
  }
  list({ first, ...rest }, memory, time) {
    const line = { op: 'list', args: [], first: Object.fromEntries(first), ...rest, changes: new Map() };
    line.v = freshOf(line);
    return this.#object(line, memory, time);
  }
  #object(line, memory, time) {
    const { all, objects } = this.#now;
    objects.set(line, { number: all.length });
    if (memory) line.memory = memory;
    return this.#push(this.#keep(line), time);
  }
  // Gives 2 when the object is changed, and something else came back than what V8 had.
  changes(line, v, time) {
    line.effect = true;
    try {
      line.v = evaluate(line, line.args.map(valueOf));
    } catch {
      return 0;
    }
    this.#push(this.#keep(line), time);
    return v instanceof Ref || Object.is(line.v, v) || isSame(line.v, v) ? 1 : 2;
  }
  stores(args, time) {
    const [object, at, value] = args.map(valueOf);
    if (at === 'length' && object.length === value) return 0; // push() and pop() write it, and here it follows by itself
    object[at] = value;
    args[0].s.changes?.set(String(at), args[2]);
    return this.#push(this.#keep({ op: 'store', args, effect: true, v: undefined }), time);
  }

  // `limit` is what the script compared with, and `end` the count with the `last` answer and not the one `before`.
  ends(line, { op, end, last, before }, isLength, limit) {
    try {
      line.v = evaluate(line, line.args.map(valueOf));
    } catch {
      return 0;
    }
    const isEnd = CALC[op](end, line.v) === last && before !== last && (isLength || line.v === limit);
    if (typeof line.v !== 'number' || !isEnd) return 0;
    this.#keep(line);
    return 1;
  }
  shows(n) {
    const bytes = bytesOf(this.made(n).v);
    if (bytes && this.#is(bytes)) this.#now.bytes = Uint8Array.from(bytes);
    else if (bytes && this.#sent && bytes.length === this.#sent.length) this.#now.bytes = this.#sent;
    else return 0;
    return this.#now.bytes === this.#sent ? 2 : 1;
  }
}
// The core has to say first what was written into this object.
class NotKnown extends Error {
  constructor(object) {
    super();
    this.object = object;
  }
}

// The lines behind the text or the bytes that `is` accepts: { lines, inputs, result, to, text or bytes, pieces }, or
// null when no script handed out such a thing. `sent` are the bytes that are looked for, if they are known. `pieces`
// are those of src/taint.js, for the whole text.
export function sliceOf(records, is, { thread, sent, limits, which } = {}) {
  const size = records.reduce((n, r) => n + (r.kind === 'Steps' ? r.fields.value.length : 0), 0);
  for (const t of thread ? [thread] : threadsOf(records)) {
    let part = sliceInCore(records, t, is, { sent, limits, which });
    if (part === undefined) {
      const history = new History(records, t, is, limits);
      part = withLimit(
        () => 'the calculations behind what was sent',
        () => partOf(history, is, sent, which),
        BEHIND,
      );
    }
    if (part) return { ...part, thread: t, size };
  }
  return null;
}
/** The same for one thread as the core says it, or undefined if it does not. */
export function sliceInCore(records, thread, is, { sent, limits, which } = {}) {
  const again = new Again(is, sent, which);
  const mine = records.filter((r) => `${r.process}:${r.stream}` === thread);
  const part = withLimit(
    () => 'a text that was handed out',
    () => sliceFrom(mine, is, again),
    limits,
  );
  if (!part) return part;
  const { sources, ...rest } = part;
  return { ...rest, lost: lostOf(sources, part.inputs), isUnsure: again.isUnsure };
}
// What the sources say and no input stands for: a sign that something is missing here.
function lostOf(sources, inputs) {
  const names = new Set(inputs.flatMap((i) => [i.name, ...i.from]));
  return sources.filter((name) => !names.has(name));
}
function partOf(history, is, sent, which) {
  const best = choose(history, is, sent, which);
  if (!best) return null;
  const { slice, to, text, pieces, bytes, isUnsure } = best;
  const { lines, inputs, result, limits, decisions } = slice;
  const lost = lostOf([...history.taint.sources(slice.target).keys()], inputs);
  const { odd, steps } = history.taint.shadow;
  for (const d of decisions) d.made_of = [...history.taint.sources(d.node).keys()];
  return {
    lines,
    inputs,
    result,
    limits,
    decisions,
    to,
    text,
    pieces,
    bytes,
    odd,
    steps,
    lost,
    ended: history.ended,
    isUnsure,
  };
}
