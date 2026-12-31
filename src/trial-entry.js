// Where another input can go into a script, and which parts of its decompiled program come from there.
//
// A decompiled program takes the registers and lists as they stood when the VM began, and not what the script was
// called with. So one of the functions that the VM began in is taken, the outermost one that will do, and followed from
// its beginning to the first instruction: a value of the VM is an argument of that function, an entry of a list that
// was an argument, or something else. By where it came from and never by what it is equal to: a constant of the
// interpreter can be the same number as an argument.
import { evaluate, UNKNOWN } from './formula.js';
import { GivenValues } from './given-values.js';
import { interpreterAmong, Selections } from './lift.js';
import { begins, untilLimit } from './limit.js';
import { isStandard } from './standard.js';
import { BY_NAME, PAGE, pageOf } from './trial-page.js';
import { tracedName } from './scope-copies.js';
import { isCode, isFixed, isSame, OTHER, Ref, Shadow, stepsOf } from './shadow.js';

const MOST_NAMED = 8; // Entries that nobody can change, of all that there are
const MOST_FRAMES = 6; // Functions that are looked at
const LITERAL = /^Create(Empty)?(Array|Object)Literal$/;
const ARGUMENTS = /^Create(Mapped|Unmapped)Arguments$/;
const GIVEN = /^Create(Mapped|Unmapped)Arguments$|^CreateRestParameter$/;
const LOADS = /^(Lda|Ldar|Get|Load)/;

const CONSTANT = new Set(['undefined', 'NaN', 'Infinity']); // Variables of the page that nothing can change
const isObject = (v) => v instanceof Ref && v.what !== 'scope';
const isPlain = (v) => !(v instanceof Ref) && typeof v !== 'symbol';
export const placeText = ([first, ...keys]) => {
  const [name, ...rest] = first === PAGE ? keys : [first + 1, ...keys];
  const begin = `${first === PAGE ? 'variable' : 'argument'} ${name}`;
  return [begin, ...rest.map((k) => (/^\d+$/.test(k) ? `entry ${k}` : k))].join(', ');
};
const pathKey = (path) => JSON.stringify(path.map(String));

/**
 * { frame, inputs, lists, untaken, unchanged, start } or { why, detail }.
 *   frame      { code, nth, given }: the function whose arguments are changed, and which of its calls it is
 *   loop       { code, nth }: the function of the interpreter, counted from there
 *   inputs     [{ path, value, params, cells }]: a plain value that came in, and where the program has it
 *   objects    [{ path, id, isList, length, isHeld }]: the lists and objects that came in, and whether the program has
 *              them
 *   others     paths of what came in and can not be written down, such as functions
 *   ofProgram  texts of the paths that belong to the program or the interpreter and are no inputs
 *   unchanged  [{ name, why }]: what the program takes and nobody can change there
 * `made` is what decompile() gives for the first run, `names` the objects that its script builds, see src/peel.js.
 * `isFoundPicked`: what lies in a list that an input found, `tables[n]`, counts as picked by it. Nobody can tell for
 * sure, as a name that was decoded into a cache looks the same. So this is for who has seen a difference without it.
 */
export function entryOf(records, lifted, made, names, isFoundPicked = false) {
  let found;
  begins('trial');
  const why = untilLimit(
    () => 'what ran before the VM began',
    () => (found = entryIn(records, lifted, made, names, isFoundPicked)),
  );
  return found ?? { why };
}
function entryIn(records, lifted, made, names, isFoundPicked) {
  const [run] = lifted.runs;
  const { stack, loop } = stackAt(records, lifted, run);
  if (!stack.some(isFunction)) return { why: 'the VM did not begin in a function that was called with anything' };
  const until = new Map(stack.map(({ code, last }) => [code.number, last?.offset]));
  const about = { loop, run, globals: lifted.globals, until, isFoundPicked };
  const firstOf = (frames) => {
    let first = null;
    for (const frame of frames.slice(0, MOST_FRAMES)) {
      const found = follow(records, made, names, { frame, ...about });
      if (!found.why) return found;
      first ??= found;
    }
    return first;
  };
  const given = firstOf(stack.filter((f) => f.given.length > 1));
  if (given && !given.why && !isAllFromPage(given)) return given;
  // Nothing that a function was given is used by the program, such as how long the interpreter may run at a time. So
  // that is no input, and a function around it that was given nothing finds the same in the page.
  const outside = given && !given.why ? stack.findIndex((f) => f.code === given.frame.code) : stack.length;
  const alone = firstOf(stack.slice(0, outside).filter((f) => isFunction(f) && f.given.length <= 1));
  return alone && !alone.why ? alone : (given ?? alone);
}
// The script itself is the first one, and nothing can be put into it.
// Why nobody can say which input a value is: another input can have put another one there.
const PICKED = 'chosen by a condition before the VM began';
const PICKED_OR_CHANGED = 'chosen or changed before the VM began, by something that came in';
const isFunction = (f) => f.code.start > 0;
const isInPage = (path) => path[0] === PAGE;
const isUsed = ({ params, cells }) => params.length + cells.length > 0;
const NO_USE = { params: [], cells: [] };
function isAllFromPage({ inputs, objects }) {
  const used = [...inputs.filter(isUsed), ...objects.filter((o) => o.isHeld)];
  return used.length > 0 && used.every(({ path }) => isInPage(path));
}

// The functions that ran when the first instruction was picked, the outermost first.
function stackAt(records, { dispatch }, run) {
  const calls = new Map();
  const eyes = {
    enter(frame) {
      const n = (calls.get(frame.code.number) ?? 0) + 1;
      calls.set(frame.code.number, n);
      frame.nth = n;
    },
  };
  const shadow = new Shadow(records, eyes);
  shadow.run(stepsOf(records), run.from);
  const at = Math.max(
    0,
    dispatch.heads.size ? interpreterAmong(shadow.frames, dispatch.heads) : shadow.frames.length - 1,
  );
  const stack = shadow.frames.slice(0, at + 1);
  return { stack, loop: stack.at(-1) };
}

function follow(records, made, names, { frame: { code, nth, given }, loop, run, ...about }) {
  const from = new Values(records, { ...about, code: code.number, nth, first: run.from, program: run.program });
  from.to(run.from);
  from.learn(made.initial.cells);
  const inputs = new Map(); // Text of a path -> { path, value, params, cells }
  const unchanged = [];
  const unclear = [];
  const initial = made.initial.at({ program: run.memory });
  const take = (path, value) => {
    const key = pathKey(path);
    if (!inputs.has(key)) inputs.set(key, { path, value, params: [], cells: [] });
    return inputs.get(key);
  };
  addTaken(made, names, { from, initial, run, take, unclear, unchanged });
  const objects = [];
  // What came in and no place of the program holds: whether it matters is asked of the script.
  given.slice(1).forEach((v, n) => isPlain(v) && take([n], v));
  const own = new Set(); // Texts of paths into the page that hold what the script has set for itself
  for (const [path, value, isSet] of from.read()) {
    if (!isPlain(value)) continue;
    take(path, value);
    const isEmpty = path.length === 2 && value === undefined; // `var out;`, which waits for the result
    if (isInPage(path) && (isSet || isEmpty)) own.add(pathKey(path));
  }
  // An instruction can be a list of its own in the program.
  for (const [id, path, isList] of from.objects())
    if (
      id !== run.program &&
      !from.isInside(path, run.program) &&
      !(isInPage(path) && from.isSet(id) && !names.has(id))
    )
      objects.push({ path, id, isList, length: from.lengthOf(id), isHeld: names.has(id) });
  if (unclear.length)
    return {
      why: `the program takes something that does not come straight from an argument`,
      detail: unclear.slice(0, 3).join('; '),
      isPicked: unclear.some((said) => said.endsWith(PICKED) || said.endsWith(PICKED_OR_CHANGED)),
    };
  const program = codeAmong(inputs, from, made, run);
  // `var KEY = 90` and a table of handlers in the page belong to the interpreter. With others it is another one.
  const isOwn = (i) => own.has(pathKey(i.path)) && !isUsed(i);
  const taken = [...inputs.values()].filter((i) => !program.paths.has(pathKey(i.path)));
  const all = taken.filter((i) => !isOwn(i));
  for (const { path } of taken.filter(isOwn).slice(0, MOST_NAMED))
    unchanged.push({ name: placeText(path), why: 'only the interpreter uses it, and nothing came in there' });
  unchanged.push(...program.unchanged);
  const ofProgram = program.paths.union(new Set(taken.filter(isOwn).map(({ path }) => pathKey(path))));
  if (!all.length && !objects.length)
    return { why: 'nothing that the program takes comes from an argument', unchanged };
  return {
    frame: { code, nth, given },
    loop: { code: loop.code, nth: loop.nth - from.before(loop.code.number) },
    inputs: all,
    objects,
    ofProgram,
    unchanged,
    others: from.others(given),
  };
}

// What the program takes: its variables, and what is in the lists and objects that its script builds.
function addTaken(made, names, { from, initial, run, take, unclear, unchanged }) {
  for (const { name, value, f } of made.params) {
    if (names.has(value?.id)) continue; // What is in it is looked at below.
    if (value === undefined && !f) continue;
    const found = from.of(placeOf(f, initial, run), value);
    if (found.path && isPlain(value)) take(found.path, value).params.push(name);
    else if (found.why) unclear.push(`${name} is ${found.why}`);
    else if (found.isBefore) unchanged.push({ name, why: 'it was there before that function was called' });
  }
  let others = 0;
  for (const [place, value] of made.initial.cells) {
    const [, id, key] = /^(\d+)\.(.*)$/s.exec(place) ?? [];
    if (id === undefined || !names.has(Number(id))) continue;
    if (key === 'length' && from.pathOf(Number(id))) continue;
    if (value instanceof Ref && names.has(value.id)) continue;
    const found = from.of(`${tracedName(id)}.${key}`, value);
    if (found.path && isPlain(value)) take(found.path, value).cells.push([Number(id), key]);
    else if (found.why) unclear.push(`entry ${key} of ${names.get(Number(id))} is ${found.why}`);
    else if (found.isBefore && ++others <= MOST_NAMED)
      unchanged.push({
        name: `entry ${key} of ${names.get(Number(id))}`,
        why: 'it was there before that function was called',
      });
  }
}

// What the VM reads as code is the program and no input: with another one it is another program, and what the script
// gives then says nothing. That is the list or text of the program, the address where it begins, and what the first
// opcode was made of, such as a key. The first one only: before it no handler has run, and behind it an input can have
// decided where the program goes, which has to be right.
// { paths: texts of them, unchanged: [{ name, why, isInput }] }. What is also used as data is an input that nobody
// tried.
function codeAmong(inputs, from, made, run) {
  const unchanged = [];
  const paths = new Set();
  const add = (one, why) => {
    const key = pathKey(one.path);
    if (paths.has(key)) return;
    paths.add(key);
    const isInput = isUsed(one);
    unchanged.push({ name: placeText(one.path), why: isInput ? `${why}, and it is used as data too` : why, isInput });
  };
  const take = (path, why) => path && inputs.has(pathKey(path)) && add(inputs.get(pathKey(path)), why);
  const inProgram = ({ path, value }) =>
    from.isInside(path, run.program) || (typeof run.program === 'string' && value === run.program);
  for (const one of inputs.values())
    if (inProgram(one)) {
      if (isUsed(one)) add(one, 'it is a part of the program');
      paths.add(pathKey(one.path)); // Not named one by one
    }
  for (const { name, value } of made.params)
    if (value instanceof Ref && value.id === run.program && from.pathOf(run.program))
      unchanged.push({ name, why: 'it is the program, and it is used as data too', isInput: true });
  // `o19[6]` is no variable, but an entry of a list.
  const position = run.pc?.endsWith(']') ? run.home : run.pc && variable(run.pc, run);
  take(from.startOf(position), 'it is the address where the program begins');
  // One that the program works with as well stays an input.
  for (const { name, list, k } of made.addresses ?? [])
    for (const path of from.pathsOf(name !== undefined ? variable(name, run) : `${tracedName(list.slice(1))}.${k}`))
      if (!isUsed(inputs.get(pathKey(path)) ?? NO_USE)) take(path, 'only the interpreter finds its memory with it');
  const before = made.initial.at({ program: run.memory });
  const keys = (made.keys ?? []).flatMap((f) => from.pathsOf(placeOf(f, before, run)));
  for (const path of from.ofFirstOpcode()) take(path, 'the first opcode is made of it');
  for (const path of keys) {
    const one = inputs.get(pathKey(path));
    if (!one || paths.has(pathKey(path))) continue;
    paths.add(pathKey(path));
    unchanged.push({ name: placeText(path), why: 'it was taken for a key of the program', isInput: true });
  }
  return { paths, unchanged };
}

const variable = (name, run) => {
  const scope = run.scopes.get(name);
  return scope === undefined ? name : `${scope}${name.slice(name.lastIndexOf('.'))}`;
};
// A place of the trace: `f12.r3`, `12.3` or `c4.2`, or null.
function placeOf(f, at, run) {
  if (f?.[0] === 'var') return variable(f[1], run);
  if (f?.[0] !== 'cell') return null;
  const [object, key] = [evaluate(f[1], at), evaluate(f[2], at)];
  return object instanceof Ref && key !== UNKNOWN ? `${tracedName(object.id)}.${String(key)}` : null;
}

// Both are told of everything.
function together(a, b) {
  const all = { ...a };
  for (const [name, tell] of Object.entries(b))
    all[name] = (...about) => {
      a[name]?.(...about);
      tell(...about);
    };
  return all;
}

// Every value since a function was called, by where it came from.
class Values {
  #shadow;
  #given = new GivenValues();
  #records;
  #frame = null;
  #newest = 0; // The newest object there was at that call
  #calls = new Map(); // Function -> how often it was called until then
  #isIn = false;
  #cells = new Map(); // Place -> { node, v, isPicked }, what was written since then
  #within = new Map(); // Number of an object -> what was written into it since then
  #paths = new Map(); // Number of an object -> its path, for those that came in
  #read = new Map(); // Text of a path -> [path, value]
  #births = []; // [number of the newest object, bytecode that ran, its node]
  #set = new Map(); // Place that got a value before that call -> whether the script says which one
  #written = new WeakMap(); // Value -> whether it is made of what stands in the script
  #literals = []; // [from, to]: numbers of the objects that literals of the script made before that call
  #before = { newest: 0, name: '' }; // The bytecode before this one, until that call
  #asked = new Set(); // Numbers of the objects that this is asked of just now
  #made = new Map(); // Number of an object -> the call that gave it
  #plain = new WeakSet(); // Values without any object in them, and nothing of them came in
  #rewritten = new WeakSet(); // Reads of what was written there since that call: `from` is what was written
  #last = null;
  #first; // The step at which the first instruction is picked
  #selected = null; // The first opcode
  #puts = new Set(); // Registers that got a value since then, as `frame.name`
  #refs = new Map(); // The same objects by their numbers
  #unclear = new Map(); // Number of an object that lay in another one -> why nobody can say where it came from
  #kept = new Set(); // Objects that were there before, and that the VM was the first to read
  #changed = new Map(); // Number of an object -> the built-in that may have changed it, by a value that came in
  #globals; // Number of an object -> its name in the page
  #page; // Number of the page
  #program; // Number of the list that the VM reads its program from, or the text
  #isFoundPicked; // See entryOf()
  constructor(records, { code, nth, first, globals, until, program, isFoundPicked }) {
    this.#program = program;
    this.#isFoundPicked = isFoundPicked;
    this.#given.until = until;
    this.#globals = globals;
    this.#page = pageOf(globals);
    this.#first = first;
    this.#records = records;
    const isWanted = () => !this.#selected && this.#isIn && this.#shadow.steps >= this.#first;
    const picking = new Selections((_, node) => {
      this.#selected ??= node;
    }, isWanted);
    const eyes = {
      enter: (frame, caller, passed) => {
        const { number } = frame.code;
        if (!this.#isIn) this.#calls.set(number, (this.#calls.get(number) ?? 0) + 1);
        if (!this.#isIn && number === code && this.#calls.get(number) === nth) this.#frame = frame;
        if (this.#isIn) this.#given.enter(frame, caller, []);
        void passed;
      },
      leave: (frame, caller) => this.#isIn && this.#given.leave(frame, caller),
      at: (steps, frame, instruction) => {
        if (!this.#isIn) this.#prepared(instruction);
        if (this.#frame && !this.#isIn) this.#begin(frame);
        if (!this.#isIn) return;
        this.#born();
        this.#last = { frame, instruction };
        this.#given.at(steps, frame, instruction);
      },
      branch: (node, outcome, frame, i) => this.#isIn && this.#branch(node, frame, i),
      pick: (node, frame, i) => this.#isIn && this.#branch(node, frame, i),
      put: (frame, name) => {
        if (!this.#isIn) return;
        this.#given.put(frame, name);
        this.#puts.add(`${frame.id}.${name}`);
      },
      write: (cell, node, object) => {
        if (cell && this.#isIn) this.#write(this.#nameOf(cell), node, object);
        else if (cell) this.#set.set(this.#nameOf(cell), this.#isWritten(node) || this.isSet(node.v?.id));
      },
      load: (node, object, key) => this.#isIn && this.#load(node, object, key),
      call: (node) => this.#isIn && this.#call(node),
    };
    this.#shadow = new Shadow(records, together(eyes, picking.eyes()));
    this.#given.watch(this.#shadow);
  }
  to(step) {
    this.#shadow.run(stepsOf(this.#records), step, this.#shadow.next);
    this.#born();
  }
  // What lies in an object that came in came in too, also if the VM was the first to read it. `cells`: what it found.
  learn(cells) {
    for (let more = true; more;) {
      more = false;
      for (const [place, v] of cells) {
        const [, id, key] = /^(\d+)\.(.*)$/s.exec(place) ?? [];
        if (id === undefined || !isObject(v) || isCode(v) || this.#cells.has(place)) continue;
        if (Number(id) === this.#page && !this.#paths.has(v.id) && this.#isOfPage({ id: this.#page }, v, key)) {
          this.#refs.set(v.id, v);
          this.#paths.set(v.id, [PAGE, key]);
          more = true;
          continue;
        }
        if (v.id <= this.#newest || this.#paths.has(v.id) || this.#kept.has(v.id) || this.#birthOf(v.id)) continue;
        const { path, isBefore } = this.#inside(Number(id), key);
        this.#refs.set(v.id, v);
        if (path) this.#paths.set(v.id, path);
        else if (isBefore) this.#kept.add(v.id);
        more ||= !!path || !!isBefore;
      }
    }
  }
  // A variable of the page has two names in the trace, `input` and `window.input`. Here it has one.
  #nameOf(place) {
    const page = `${this.#page}.`;
    return place.startsWith(page) ? `${BY_NAME}.${place.slice(page.length)}` : place;
  }
  #isPage({ id, about }) {
    return id === this.#page || about === BY_NAME;
  }
  // What the page has by itself, such as Math, is no input, nor is the page in itself, `window.window`.
  #isOfPage(object, v, name) {
    const isOwn = v instanceof Ref && (v.id === this.#page || isStandard(this.#globals.get(v.id)));
    return this.#isPage(object) && !isCode(v) && !isOwn && !CONSTANT.has(name);
  }
  #objectOf(id) {
    return this.#shadow.object(id) ?? this.#refs.get(id);
  }
  #birthOf(id) {
    return this.#births.find((b) => b.newest >= id);
  }
  before(code) {
    // The loop can be in the function itself: its call is the first one then.
    return (this.#calls.get(code) ?? 0) - (code === this.#frame.code.number ? 1 : 0);
  }
  // What the script made ready for itself before that call.
  #prepared({ name }) {
    const { newest } = this.#shadow;
    if (newest > this.#before.newest && LITERAL.test(this.#before.name))
      this.#literals.push([this.#before.newest + 1, newest]);
    this.#before = { newest, name };
  }
  // The same as isFixed(), for a text that a loop put together: it has thousands of levels, and each one is asked.
  #isWritten(whole) {
    const [todo, seen] = [[whole], new Set()];
    while (todo.length) {
      const node = todo.pop();
      if (node.op === 'const' || seen.has(node) || this.#written.get(node)) continue;
      seen.add(node);
      const isMade = !/^(given|reg|call|cell)$/.test(node.op) && node.args.length > 0;
      if (
        this.#written.get(node) === false ||
        (node.op !== 'cell' && !isMade) ||
        (node.op === 'cell' && !isFixed(node))
      ) {
        this.#written.set(whole, false);
        return false;
      }
      if (isMade) todo.push(...node.args);
    }
    for (const node of seen) this.#written.set(node, true);
    return true;
  }
  /** Whether a literal of the script made this object. */
  isSet(id) {
    return this.#literals.some(([from, to]) => id >= from && id <= to);
  }
  #begin(frame) {
    this.#isIn = true;
    this.#newest = this.#shadow.newest;
    // From here on, what was calculated before counts as what was there.
    this.#shadow.cut();
    frame.given.slice(1).forEach((v, n) => {
      if (isObject(v) && !isCode(v) && v.id !== this.#page) this.#paths.set(v.id, [n]);
    });
  }
  // Only a question about something that came in can be answered another way.
  #branch(node, frame, instruction) {
    if (!this.#isTouched(node)) return;
    this.#plain = null; // From here on a value can be picked by what came in
    this.#given.branch({ ...node, op: 'given' }, true, frame, instruction);
  }
  #born() {
    const { newest } = this.#shadow;
    const last = this.#births.at(-1)?.newest ?? this.#newest;
    if (this.#last && newest > last) this.#births.push({ newest, ...this.#last });
  }
  #write(cell, node, { v: object }) {
    const isPicked = this.#given.isPicked(node) || (isObject(object) && this.#given.isChosen(object.id));
    this.#cells.set(cell, { node, isPicked });
    if (!isObject(object)) return;
    if (!this.#within.has(object.id)) this.#within.set(object.id, []);
    this.#within.get(object.id).push(node);
  }
  #load(node, { v: object }, name) {
    const { v: key } = name;
    if (!(object instanceof Ref)) return;
    if (this.#isFoundPicked && (this.#given.chosen.has(object.id) || this.#isInput(name))) this.#given.finds(node.v);
    const place = this.#nameOf(`${object.id}.${String(key)}`);
    const held = this.#cells.get(place);
    // Also a variable that a function inside reads: that lies in a scope.
    if (held && node.op === 'cell' && node.from) this.#rewritten.add(node);
    const isOfPage = this.#isOfPage(object, node.v, key);
    if (!isObject(object) && !isOfPage) return;
    if (held && !isSame(held.node.v, node.v)) this.#cells.set(place, { isPicked: true, node });
    const path = isOfPage ? [PAGE] : this.#paths.get(object.id);
    if (!held && !isOfPage && isObject(node.v) && node.v.id > this.#newest && !this.#birthOf(node.v.id)) {
      const { why } = this.#inside(object.id, String(key));
      if (why) this.#unclear.set(node.v.id, why);
    }
    if (!path || held || typeof key === 'symbol' || key instanceof Ref) return;
    const mine = [...path, String(key)];
    if (isObject(node.v) && !isCode(node.v) && !this.#paths.has(node.v.id)) this.#paths.set(node.v.id, mine);
    if (key !== 'length' && node.v !== OTHER)
      this.#read.set(pathKey(mine), [mine, node.v, this.#set.get(place) ?? this.isSet(object.id)]);
  }
  #call(node) {
    if (node.v instanceof Ref) this.#made.set(node.v.id, node);
    const all = [node.receiver, ...node.args].filter(Boolean);
    if (node.pure || !all.some((a) => this.#isTouched(a))) return;
    for (const { v } of all) if (isObject(v) && !isCode(v)) this.#changed.set(v.id, node.name);
  }
  // Whether something that came in is a part of it.
  #isTouched(whole) {
    const [left, seen] = [[whole], new Set()]; // A text that a loop put together has thousands of levels
    let isPlainAll = true;
    while (left.length) {
      const node = left.pop();
      if (!node || seen.has(node) || this.#plain?.has(node)) continue;
      seen.add(node);
      isPlainAll &&= !isObject(node.v) && !this.#rewritten.has(node);
      if (this.#given.isPicked(node) || this.#pathOf(node)) return true;
      if (isObject(node.v)) {
        if (this.#cameIn(node.v.id)) return true;
        left.push(...(this.#within.get(node.v.id) ?? []));
      }
      left.push(...this.#madeOf(node));
    }
    if (isPlainAll) for (const node of seen) this.#plain?.add(node);
    return false;
  }
  // `n > 1 ? [4, 8] : [1, 2]`: with another input the script goes on with another object.
  #isFound(id) {
    return this.#isFoundPicked && this.#given.chosen.has(id) && !this.#paths.has(id);
  }
  // Not one that is read from the program, `boxes[code[p]]`: with another number there it is another program.
  #isInput(node) {
    if (this.#given.isPicked(node)) return true;
    const isOutside = (path) => !this.isInside(path, this.#program);
    return this.#isTouched(node) && [...this.#partsOf(node).values()].some(isOutside);
  }
  #cameIn(id) {
    if (this.#paths.has(id) || this.#changed.has(id)) return true;
    const birth = id > this.#newest && this.#birthOf(id);
    return !!birth && birth.frame === this.#frame && GIVEN.test(birth.instruction.name);
  }
  #madeOf(node) {
    if (this.#rewritten.has(node)) return [node.from, node.args[1]];
    return [node.receiver, node.callee, ...node.args];
  }
  #pathOf(node) {
    if (this.#rewritten.has(node)) return null;
    if (node.op === 'reg') {
      const [, n] = /^a(\d+)$/.exec(node.name) ?? [];
      return n !== undefined && node.frame === this.#frame.id ? [Number(n)] : null;
    }
    if (node.op !== 'cell') return null;
    const [{ v: object }, { v: key }] = node.args;
    if (key instanceof Ref || typeof key === 'symbol') return null;
    if (this.#isPage(object)) return this.#isOfPage(object, node.v, key) ? [PAGE, String(key)] : null;
    if (!isObject(object)) return null;
    return this.#inside(object.id, String(key)).path ?? null;
  }
  // An entry that nobody wrote since: it goes by where its object came from.
  #inside(id, key) {
    if (this.#changed.has(id)) return { why: `changed by \`${this.#changed.get(id)}\` with something that came in` };
    const path = this.#paths.get(id);
    if (path) return { path: [...path, key] };
    if (this.#isFound(id)) return { why: PICKED };
    if (this.#unclear.has(id)) return { why: this.#unclear.get(id) };
    if (id <= this.#newest || this.#kept.has(id)) return { isBefore: true };
    const birth = this.#birthOf(id);
    const { name } = birth?.instruction ?? {};
    if (!name) return { why: 'in an object that nobody saw being made' };
    if (LITERAL.test(name) || LOADS.test(name)) return { isBefore: true };
    if (birth.frame === this.#frame && /^\d+$/.test(key)) {
      if (ARGUMENTS.test(name)) return { path: [Number(key)] };
      if (name === 'CreateRestParameter') return { path: [Number(key) + this.#frame.code.params] };
    }
    const call = this.#made.get(id);
    if (call && !this.#asked.has(id)) {
      // `list.fill(0)` gives the list itself, so the question can come back to where it began.
      this.#asked.add(id);
      const isTouched = [call.receiver, ...call.args].some((a) => this.#isTouched(a));
      this.#asked.delete(id);
      if (!isTouched) return { isBefore: true };
    }
    const copied = call && this.#copied(call, key);
    if (copied) return copied;
    return { why: `made by ${call ? `\`${call.name}\`` : 'a function'} before the VM began` };
  }
  // `[].slice.call(arguments)`: each entry is one of the list that was copied.
  #copied({ name, receiver, args }, key) {
    if (name !== 'slice' || !/^\d+$/.test(key)) return null;
    const [list, from] = receiver ? [receiver, args[0]] : args;
    const first = from?.v ?? 0;
    if (!isObject(list?.v) || !Number.isInteger(first) || first < 0 || (from && this.#isTouched(from))) return null;
    const at = String(Number(key) + first);
    const held = this.#cells.get(`${list.v.id}.${at}`);
    return held ? (held.isPicked ? null : this.#ofNode(held.node)) : this.#inside(list.v.id, at);
  }
  #ofNode(node) {
    if (this.#given.isPicked(node)) return { why: PICKED };
    if (node.op === 'const') return { isConstant: true };
    if (this.#rewritten.has(node) && !this.#isTouched(node.args[1])) return this.#ofNode(node.from);
    if (node.op === 'cell' && this.#isPage(node.args[0].v) && !this.#isTouched(node.args[1])) {
      const path = this.#pathOf(node);
      return path ? { path } : { isBefore: true };
    }
    if (node.op === 'cell' && isObject(node.args[0].v)) {
      const [{ v: object }, key] = node.args;
      if (!this.#isTouched(key) || this.#paths.has(object.id)) return this.#inside(object.id, String(key.v));
    }
    const path = this.#pathOf(node);
    if (path) return { path };
    if (node.op === 'given') return { why: `from a function that the recording does not show (${node.what})` };
    if (this.#isTouched(node)) return { why: 'worked out from an argument before the VM began' };
    return { isBefore: true };
  }
  // The argument that an address is, also if the VM has moved on from it by constants. Null if it is anything else.
  startOf(place) {
    if (!place) return null;
    const first = this.#nodeAt(place);
    if (!first) return this.of(place, undefined).path ?? null;
    const paths = new Map();
    const isMoved = (node) => {
      if (this.#given.isPicked(node)) return false;
      const path = this.#pathOf(node);
      if (path) return !!paths.set(pathKey(path), path);
      if (!this.#isTouched(node)) return true;
      return this.#rewritten.has(node)
        ? isMoved(node.from)
        : /^(\+|-|num|\+\+|--)$/.test(node.op) && node.args.every(isMoved);
    };
    return isMoved(first) && paths.size === 1 ? [...paths.values()][0] : null;
  }
  #nodeAt(place) {
    const [, code, name] = /^f(\d+)\.(.*)$/.exec(place) ?? [];
    if (code === undefined) return this.#cells.get(this.#nameOf(place))?.node;
    return this.#shadow.frames.findLast((f) => f.code.number === Number(code))?.regs.get(name)?.node;
  }
  // The arguments that a value is made of.
  #partsOf(node, out = new Map(), seen = new Set()) {
    if (!node || seen.has(node)) return out;
    seen.add(node);
    const path = this.#pathOf(node);
    if (path) out.set(pathKey(path), path);
    else for (const a of this.#madeOf(node)) this.#partsOf(a, out, seen);
    return out;
  }
  pathsOf(place) {
    const node = place && this.#nodeAt(place);
    return node ? [...this.#partsOf(node).values()] : [];
  }
  // Goes on to where the first instruction is picked, so nothing else can be asked afterwards.
  ofFirstOpcode() {
    this.to(this.#first + 2);
    return [...this.#partsOf(this.#selected).values()];
  }
  /** { path }, { isConstant }, { isBefore } or { why } of what is in a place when the VM begins. */
  of(at, value) {
    const place = at && this.#nameOf(at);
    if (!place) return { why: 'in a place that nobody can name' };
    const [, code, name] = /^f(\d+)\.(.*)$/.exec(place) ?? [];
    if (code !== undefined) {
      const frame = this.#shadow.frames.findLast((f) => f.code.number === Number(code));
      const node = frame?.regs.get(name)?.node;
      if (!node) return { isBefore: true };
      if (!this.#puts.has(`${frame.id}.${name}`)) {
        // Still what it was at the call, also if nobody has read it since.
        const [, n] = /^a(\d+)$/.exec(name) ?? [];
        if (!this.#agrees(node, value)) return { why: 'another value than the trace has there' };
        return n !== undefined && frame === this.#frame ? { path: [Number(n)] } : { isBefore: true };
      }
      return this.#agrees(node, value) ? this.#ofNode(node) : { why: 'another value than the trace has there' };
    }
    const held = this.#cells.get(place);
    if (held?.isPicked) return { why: PICKED_OR_CHANGED };
    const [, id, key] = /^(\d+)\.(.*)$/s.exec(place) ?? [];
    if (id !== undefined && this.#isFound(Number(id))) return { why: PICKED };
    if (held) return this.#agrees(held.node, value) ? this.#ofNode(held.node) : { why: 'written without being seen' };
    if (place.startsWith(`${BY_NAME}.`)) {
      const name = place.slice(BY_NAME.length + 1);
      return this.#isOfPage({ id: this.#page }, value, name) ? { path: [PAGE, name] } : { isBefore: true };
    }
    return id === undefined ? { isBefore: true } : this.#inside(Number(id), key);
  }
  #agrees({ v }, value) {
    if (value === undefined || v === OTHER) return true;
    return v instanceof Ref && value instanceof Ref ? v.id === value.id : isSame(v, value);
  }
  pathOf(id) {
    return this.#paths.get(id);
  }
  read() {
    return this.#read.values();
  }
  objects() {
    const kindOf = (id) => this.#objectOf(id)?.what;
    const all = [...this.#paths].filter(([id]) => /^(Array|object)$/.test(kindOf(id)));
    return all.map(([id, path]) => [id, path, kindOf(id) === 'Array']);
  }
  lengthOf(id) {
    return Number(this.#objectOf(id)?.about) || 0;
  }
  // Whether a path leads through an object.
  isInside(path, id) {
    const outer = this.#paths.get(id);
    return !!outer && outer.every((k, n) => String(k) === String(path[n]));
  }
  // Arguments that are neither plain values nor lists or objects, such as functions.
  others(given) {
    return given.slice(1).flatMap((v, n) => (isPlain(v) || /^(Array|object)$/.test(v.what) ? [] : [[n]]));
  }
}
