// The helpers of src/lift.js for test/core-walk.js: what they say to everything that a walk hears, as
// core/src/walk/helped.rs asks those of the core. Which object is the program and what was never written, numbers
// decide here.
import { BeforeRun } from '../src/before-run.js';
import { CodeLiterals } from '../src/code-literals.js';
import { countedFrom } from '../src/counted-from.js';
import { CopiedLists } from '../src/copied-lists.js';
import { FromInput } from '../src/from-input.js';
import { KeptFormulas } from '../src/kept-formulas.js';
import { Names, placeName, Rewritten, unitOf } from '../src/lift.js';
import { ListChanges } from '../src/list-changes.js';
import { LOST } from '../src/vm-states.js';
import { ViewsOfBytes } from '../src/link-bytes.js';
import { ListEnds } from '../src/list-ends.js';
import { MadeFunctions } from '../src/made-functions.js';
import { changerOf } from '../src/moved-handlers.js';
import { PossibleFlows } from '../src/possible-flows.js';
import { ScopeCopies } from '../src/scope-copies.js';
import { Ref } from '../src/shadow.js';
import { UnprovenNumbers } from '../src/unproven-numbers.js';

const OUTSIDE = 2; // Functions in one another until the VM would run
const isProgram = (object) =>
  typeof object === 'string'
    ? object.length % 5 === 1
    : object instanceof Ref && isOfTrace(object.id) && object.id % 7 === 3;
// One number for a text
const ofUnits = (text) =>
  [...Array(text.length).keys()].reduce((h, n) => (Math.imul(h, 31) + text.charCodeAt(n)) >>> 0, 7);
// Objects that only the formulas have get other numbers in Rust.
const isOfTrace = (id) => Number.isInteger(id) && id < 2 ** 30;
const isUnwritten = (_, key) => typeof key === 'number' && key % 3 === 1;

const isScope = (v) => v instanceof Ref && v.what === 'scope';

// What src/code-literals.js looks through
const stretch = () => ({ conditions: [], writes: [], meetings: [], calls: [], aside: [] });

/** Each answer is { nodes, values, numbers }. `shadow`: the walk that is heard. */
export class Helped {
  #unproven = new UnprovenNumbers(isProgram);
  #input = new FromInput(isProgram);
  #flows = [true, false].map((isCount) => new PossibleFlows(isProgram, { isCount, isUnwritten }));
  // These two begin anew with each round of a loop, as they do with each stretch in the lift.
  #ends = new ListEnds();
  #calls = [];
  #copied = new CopiedLists();
  #views = new ViewsOfBytes();
  #rules;
  #changes;
  #lengths = new Map(); // Number of a list -> how long it was when somebody asked last
  #literals = new CodeLiterals();
  #done = stretch(); // Since the last round of a loop
  #before;
  #loads = 0; // The program begins with one of them
  #copies = new ScopeCopies();
  // Whom those are asked about at the end, in the order in which they were met
  #met = { scopes: [], made: [] };
  #functions;
  #shadow;
  /** `records`: those of the recording that is walked through */
  constructor(shadow, records) {
    this.#shadow = shadow;
    this.#functions = new MadeFunctions(records);
    this.#functions.watch(shadow.codes);
    this.#before = new BeforeRun(this.#input, () => shadow.frames);
    this.#rules = new Rules(shadow);
    this.#changes = new ListChanges(shadow);
  }
  #isOutside(more = 0) {
    return this.#shadow.frames.length <= OUTSIDE + more;
  }
  #about(node) {
    // A place that was never put is proven to be a number, or not: nothing else says it.
    const isProven = !this.#unproven.isOpen(node);
    const source = this.#input.sourceOf(node);
    const isRef = source instanceof Ref;
    const has = (this.#input.has(node) ? 1 : 0) + (this.#input.passed.has(node) ? 2 : 0);
    return {
      nodes: [],
      values: isRef ? [source] : [],
      numbers: [isProven ? 1 : 0, ...(isRef ? [] : [source ? 1 : 0]), has],
    };
  }
  load(node, object, key) {
    this.#unproven.read(node);
    const said = this.#about(node);
    for (const isHere of [false, true]) {
      const counted = countedFrom(key, { isHere });
      said.nodes.push(counted.node);
      said.numbers.push(counted.by);
    }
    this.#rules.load(node, object, key, said);
    if (++this.#loads === SET_UP) this.#before.end();
    said.numbers.push(this.#ofSetup(node, object));
    this.#ofMade(node, object, said);
    if (this.#literals.isTable(object)) {
      const [, , ...entries] = this.#literals.pick(object, null);
      said.numbers.push(entries.length / 2);
      said.values.push(...entries.map(([, v]) => v));
    }
    this.#changes.saw(object, key, node.v);
    if (object.v instanceof Ref && key.v === 'length') this.#lengths.set(object.v.id, node.v);
    if (!(object.v instanceof Ref)) return said;
    if (key.v === 'length') said.numbers.push(this.#ends.isFixed(object.v, node.v, this.#calls) ? 1 : 0);
    else {
      const length = this.#ends.cutTo(object.v, key);
      if (length) said.nodes.push(length);
    }
    const site = this.#copied.siteOf(object.v.id);
    said.numbers.push(site === undefined ? 0 : ofUnits(site));
    return said;
  }
  // All that is known of a place and of its object from before the program began
  #ofSetup({ cell }, { v }) {
    const before = this.#before;
    const all = ['isOwn', 'isOfCode', 'isSaid', 'isChosen', 'isFixed'].map((asks) => before[asks](cell));
    if (v instanceof Ref) {
      const passed = before.isPassed(v);
      all.push(before.isMade(v), before.isEmptyMap(v.id), before.isSetUpWith(v), before.isPicked(v, PICKED));
      all.push(passed === true, passed === 'early');
    }
    return all.reduceRight((sum, is) => sum * 2 + (is ? 1 : 0), 0);
  }
  branch(node, f, i) {
    this.#before.branch(node, f, i, this.#loads >= SET_UP);
  }
  write(cell, node, object, key) {
    this.#unproven.write(cell, node, object, key, this.#isOutside());
    this.#input.write(cell, node, object, this.#isOutside());
    for (const flow of this.#flows) flow.write(node, object, key);
    const said = this.#about(node);
    this.#copied.write(object, key, node, this.#shadow.frames.at(-1)?.last?.name);
    this.#rules.write(cell, node, object, key);
    this.#done.writes.push(['1.1', { node, target: [object, key] }]);
    if (cell && this.#loads < SET_UP) this.#before.write(cell, node, object.v, key.v);
    if (cell) this.#wrote(node, object, key);
    if (cell && this.#isFirst && isScope(object.v)) this.#functions.wrote(cell, node);
    if (!cell || object.v.what !== 'Array') return said;
    if (typeof key.v === 'number') this.#ends.put(object.v, cell, key, this.#shadow.lengthOf(object.v));
    else if (key.v === 'length') said.places = this.#ends.cut(object.v, node, this.#calls);
    return said;
  }
  head() {
    this.#literals.look(this.#done, []);
    this.#done = stretch();
    this.#ends = new ListEnds();
    this.#calls = [];
  }
  numbered(was, v) {
    this.#ends.numbered(was, v);
  }
  // Who shows the same bytes now, and of whom nothing is certain any more
  #beside(v, lost) {
    return { values: [...this.#views.others(v), ...lost], numbers: [lost.length] };
  }
  view(v, buffer, start, about) {
    return this.#beside(v, this.#views.made(v, buffer, start, about));
  }
  bufferOf(view, buffer) {
    return this.#beside(buffer, this.#views.behind(view, buffer));
  }
  part(from, first, v) {
    return this.#beside(v, this.#views.part(from, first, v));
  }
  put(f, name, node) {
    this.#unproven.put(f, name, node);
    this.#input.put(f, name, node);
    if (this.#loads < SET_UP) this.#before.put(f, name, node);
    for (const flow of this.#flows) flow.put(f, name, node);
    const said = this.#about(node);
    this.#rules.put(node, said);
    this.#done.writes.push(['f1.r1', { node }]);
    return said;
  }
  folded(node, a, b) {
    this.#input.folded(node, a, b);
    return this.#about(node);
  }
  get #run() {
    return Math.floor(this.#loads / SCOPED);
  }
  callsFrom(site, code) {
    this.#copies.calledFrom(site, code);
  }
  usesScope({ code, from }, level, scope) {
    this.#copies.found(this.#run, code, from, level, scope);
    this.#met.scopes.push([code, level, scope.id]);
  }
  usesOwnScope({ code }, level, scope) {
    if (code.number % 2 === 1) this.#copies.isOfLoop(this.#run, level, scope);
  }
  get #isFirst() {
    return this.#loads < FIRST_WALK;
  }
  findsScope(f, level, scope) {
    if (this.#isFirst) this.#functions.found(f, level, scope);
  }
  // One read is the end of the first walk through the program, and the rest is the second one.
  #ofMade(node, object, said) {
    const [functions, { frames }] = [this.#functions, this.#shadow];
    if (this.#isFirst) {
      if (isScope(object.v)) functions.reads(frames.at(-1), node);
      if (this.#loads % 64 === 63) for (const { within } of frames) functions.refuse(within);
      const number = functions.codeOf(node.v)?.number;
      if (number % 6 === 5) functions.refuse(number);
    } else if (this.#loads === FIRST_WALK) functions.settle(({ start }) => start % 7 === 3);
    said.numbers.push((frames.at(-1)?.within ?? -1) + 1);
    if (!this.#isFirst) said.numbers.push(...this.#ofFunction(node.v));
  }
  #ofFunction(v) {
    if (v?.what !== 'function') return [];
    const functions = this.#functions;
    const takes = functions.takesOf(v) ?? [];
    const ofTake = ({ level, slot, isFixed, isWritten, scope, name }) => {
      return [level, slot, isFixed ? 1 : 0, isWritten ? 1 : 0, scope ?? -1, ofUnits(name)];
    };
    return [functions.callsStay(v) ? 1 : 0, functions.isWritten(v) ? 1 : 0, ...takes.flatMap(ofTake)];
  }
  #ofAllMade() {
    if (this.#isFirst) this.#functions.settle(({ start }) => start % 7 === 3);
    const placeOf = ([place]) => place.slice('maker:'.length);
    const texts = [...this.#functions.texts()].sort((a, b) => (placeOf(a) < placeOf(b) ? -1 : 1));
    return [...this.#met.made.flatMap((v) => this.#ofFunction(v)), ...texts.map(([, text]) => ofUnits(text))];
  }
  makes(v, f) {
    this.#copies.makes(this.#run, v);
    this.#functions.makes(v, f);
    this.#met.made.push(v);
  }
  // Which functions run the interpreter again and which are busy, their numbers decide.
  #enters({ code }, caller) {
    if (!caller) return;
    if (caller.code.number % 2 === 0) this.#copies.isBusy(caller.code);
    if (code.number % 5 === 3) this.#copies.isGuest(code);
  }
  #ofCopies() {
    const copies = this.#copies;
    copies.settle();
    const all = [
      copies.isAny,
      ...this.#met.scopes.flatMap(([code, level, id]) => [copies.isSeveral(code, level), copies.has(id)]),
      ...[...this.#shadow.codes.values()].flatMap(({ script, start, number }) => {
        return [copies.isCopied(`${script}:${start}`), copies.accessors.has(number)];
      }),
      ...this.#met.made.map((v) => copies.isOneOfMany(v)),
    ];
    return all.map((is) => (is ? 1 : 0));
  }
  enter(f, caller, passed) {
    this.#enters(f, caller);
    if (this.#isFirst) this.#functions.enter(f, caller);
    else this.#functions.marks(f, caller);
    this.#unproven.enter(f, passed, this.#isOutside(1));
    this.#input.enter(f, caller, passed, this.#isOutside(1));
    if (this.#loads < SET_UP) this.#before.enter(f, caller, passed);
    for (const flow of this.#flows) flow.enter(f, passed, this.#isOutside(1));
  }
  call(node, f) {
    this.#unproven.call(node, () => []);
    this.#copied.call(node, f);
    if (this.#loads < SET_UP) this.#before.call(node);
    if (f?.last) this.#literals.made(node, f);
    this.#done.calls.push(node);
    const { name, kind, args, v, length, pure } = node;
    if (name === 'fresh' && kind === 'array' && !args.length && v instanceof Ref) this.#ends.made(v, length);
    if (!pure) this.#calls.push(node);
    const changer = changerOf(node, { has: (id) => isOfTrace(id) && id % 3 === 1 });
    const { values = [], numbers = [] } = this.#changed(node);
    return { values, numbers: [ofUnits(changer ?? ''), ...numbers] };
  }
  // What the call wrote and what was there before, as far as anybody knows.
  #changed(node) {
    const change = this.#changes.of(node);
    if (!change) return {};
    const { id, name, before, after } = change;
    const all = [...before, ...(after ?? [])];
    return {
      values: all.flatMap(([key, v]) => (v === LOST ? [key] : [key, v])),
      numbers: [
        id,
        ofUnits(name),
        before.length,
        after ? after.length : -1,
        ...all.map(([, v]) => (v === LOST ? 1 : 0)),
      ],
    };
  }
  #wrote(node, object, key) {
    this.#changes.saw(object, key, node.v);
    if (key.v !== 'length' || !(object.v instanceof Ref)) return;
    const was = this.#lengths.get(object.v.id);
    this.#lengths.set(object.v.id, node.v);
    if (typeof node.v === 'number' && node.v < was) this.#changes.shortened(object.v, node.v, was);
  }
  surprise(object, key) {
    this.#unproven.spoil(object.v, key.v);
    this.#literals.look({ ...stretch(), aside: [['', object.v]] }, []);
    this.#ends.lose(object.v);
  }
  lost() {
    this.#unproven.forget();
  }
  /** `site`: the function and the place in it */
  asks(site, node) {
    for (const flow of this.#flows) flow.asks(site.join(), [node]);
    this.#done.conditions.push({ node });
  }
  /** At the end: the places in the code that something from outside could reach, and all names */
  ends() {
    const sites = this.#flows.flatMap((flow) => [...flow.reached(), '0,0']);
    return {
      numbers: [
        ...sites.flatMap((site) => site.split(',').map(Number)),
        ...this.#rules.ends(),
        ...this.#ofCopies(),
        ...this.#ofAllMade(),
      ],
    };
  }
}

const SET_UP = 40; // Reads until the program begins
const PICKED = new Set([2, 9, 17, 23]);
const SCOPED = 16; // Reads until the next run, for the copies of scopes
const FIRST_WALK = 150; // Reads until what it found of functions is asked for
const EACH = 4; // Reads of an entry until the next instruction begins
const RUN = 32; // Reads until the next run
const SETTLED = 50; // Reads until the names are given once more
const PIECES = 1e9; // As in src/lift.js: numbers of programs in pieces
// What decides which formulas an instruction keeps. Every fourth read of an entry begins one here.
class Rules {
  #names = new Names();
  #seen = new Set(); // All objects and scopes that have a name, in the order in which they were met
  #pieces = new Map();
  #rewritten = new Rewritten();
  #asWritten = new Map(); // Place -> [scope, name] of a variable that holds a text of the code
  #programs = [];
  #kept;
  #now = null;
  #made = null;
  #reads = 0;
  #puts = 0;
  #last;
  #shadow;
  constructor(shadow) {
    this.#shadow = shadow;
    const nameOf = (node) => placeName(node, this.#names);
    this.nameOf = nameOf;
    this.#kept = new KeptFormulas({ nameOf, unitAt: (node) => unitOf(node, this.#pieces), rewritten: this.#rewritten });
  }
  // Something is asked of a value that was read or put somewhere.
  #ask(node, cell, said) {
    if (this.#now) said.numbers.push(this.#now.keeps(node, cell) ? 1 : 0);
    if (this.#made) said.numbers.push(this.#made(node) ? 1 : 0);
  }
  #see(v) {
    const f = this.#shadow.frames.at(-1);
    if (!f || !(v instanceof Ref)) return;
    const { code, last } = f;
    this.#seen.add(v);
    const within = code.number % 3 === 1 ? code.number : undefined;
    const isInside = this.#reads % 3 !== 0;
    this.#names.see(v, { code, within }, { offset: last?.offset ?? 0 }, Math.floor(this.#reads / RUN), isInside);
  }
  load(node, object, key, said) {
    this.#see(object.v);
    const isCell = node.op === 'cell';
    if (isCell) this.#ask(node, node.cell, said);
    if (!isCell || !/^(number|string)$/.test(typeof node.v) || !(typeof key.v === 'number' && key.v >= 0)) return;
    const now = ++this.#reads;
    const { program, address } = unitOf(node, this.#pieces);
    said.nodes.push(address);
    if (typeof program === 'number' && program >= PIECES && program < 2 * PIECES) said.numbers.push(program - PIECES);
    if (now % SETTLED === 0) this.#names.settle((number) => number % 2 === 1);
    if (now % EACH !== 0) return;
    const from = countedFrom(address);
    const pc = this.nameOf(from.node) ?? undefined;
    const run = {
      program,
      pc,
      by: from.by,
      asWritten: new Set([...this.#asWritten.values()].map(([v, name]) => `${this.#names.of(v)}.${name}`)),
    };
    if (typeof address.v === 'number') this.#rewritten.begins(program, address.v);
    this.#programs.push(program);
    const origin = now % (3 * EACH) !== 0 ? from : null;
    this.#made = this.#kept.ofProgram(run, origin);
    const about = { run, value: node, read: node, key: address, origin, position: this.#last, now };
    this.#now = this.#kept.ofInstruction(about);
  }
  write(cell, node, object, key) {
    this.#see(object.v);
    if (object.v instanceof Ref && object.v.what === 'scope') {
      const place = `${object.v.id}.${key.v}`;
      if (node.op === 'const') this.#asWritten.set(place, [object.v, key.v]);
      else this.#asWritten.delete(place);
    }
    // What was put there before any instruction began is the program itself.
    const isOver = cell && object.v instanceof Ref && this.#programs.includes(object.v.id);
    if (isOver && typeof key.v === 'number') this.#rewritten.put(object.v.id, key.v);
  }
  put(node, said) {
    this.#puts++;
    this.#ask(node, null, said);
    if (this.#puts % 3 === 0) this.#kept.wasPut(node, this.#reads);
    if (this.#puts % 5 === 0) this.#last = node;
  }
  ends() {
    this.#names.settle((number) => number % 2 === 1);
    const named = [...this.#seen].flatMap((v) => [ofUnits(this.#names.of(v)), this.#names.runsOf(v).size]);
    return [...named, ...this.#programs.map((program) => (this.#rewritten.has(program) ? 1 : 0))];
  }
}
