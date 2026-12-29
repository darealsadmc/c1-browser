// Where another input can go into a script, and which parts of its decompiled program come from there.
//
// A decompiled program takes the registers and lists as they stood when the VM began, and not what the script was
// called with. So one of the functions that the VM began in is taken, the outermost one that will do, and followed from
// its beginning to the first instruction: a value of the VM is an argument of that function, an entry of a list that
// was an argument, or something else. By where it came from and never by what it is equal to: a constant of the
// interpreter can be the same number as an argument.
import { evaluate, UNKNOWN } from './formula.js';
import { GivenValues } from './given-values.js';
import { isCode, isSame, OTHER, Ref, Shadow, stepsOf } from './shadow.js';

const MOST_BEFORE = 2_000_000; // Steps before the VM begins that are followed
const MOST_FRAMES = 6; // Functions that are looked at
const LITERAL = /^Create(Empty)?(Array|Object)Literal$|^CreateArrayFromIterable$/;
const ARGUMENTS = /^Create(Mapped|Unmapped)Arguments$/;
const LOADS = /^(Lda|Ldar|Get|Load)/;

const isObject = (v) => v instanceof Ref && v.what !== 'scope';
const isPlain = (v) => !(v instanceof Ref) && typeof v !== 'symbol';
export const placeText = ([first, ...keys]) =>
  [`argument ${first + 1}`, ...keys.map((k) => (/^\d+$/.test(k) ? `entry ${k}` : k))].join(', ');
const pathKey = (path) => JSON.stringify(path.map(String));

/**
 * { frame, inputs, lists, untaken, unchanged, start } or { why, detail }.
 *   frame      { code, nth, given }: the function whose arguments are changed, and which of its calls it is
 *   loop       { code, nth }: the function of the interpreter, counted from there
 *   inputs     [{ path, value, params, cells }]: a plain value that came in, and where the program has it
 *   objects    [{ path, id, isList, length, isHeld }]: the lists and objects that came in, and whether the program has
 *              them
 *   others     paths of what came in and can not be written down, such as functions
 *   unchanged  [{ name, why }]: what the program takes and nobody can change there
 * `made` is what decompile() gives for the first run, `names` the objects that its script builds, see src/peel.js.
 */
export function entryOf(records, lifted, made, names) {
  const [run] = lifted.runs;
  if (run.from > MOST_BEFORE) return { why: `more than ${MOST_BEFORE} steps ran before the VM began` };
  const { stack, loop } = stackAt(records, lifted, run);
  const outer = stack.filter((f) => f.given.length > 1).slice(0, MOST_FRAMES);
  if (!outer.length) return { why: 'the VM did not begin in a function that was called with anything' };
  let first;
  for (const frame of outer) {
    const found = follow(records, lifted, made, names, { frame, loop, run });
    if (!found.why) return found;
    first ??= found;
  }
  return first;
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
  const isLoop = ({ code }) => [...dispatch.heads].some((h) => h.startsWith(`${code.number}:`));
  const at = Math.max(0, dispatch.heads.size ? shadow.frames.findIndex(isLoop) : shadow.frames.length - 1);
  const stack = shadow.frames.slice(0, at + 1);
  return { stack, loop: stack.at(-1) };
}

function follow(records, lifted, made, names, { frame: { code, nth, given }, loop, run }) {
  const from = new Values(records, code.number, nth);
  from.to(run.from);
  const inputs = new Map(); // Text of a path -> { path, value, params, cells }
  const unchanged = [];
  const unclear = [];
  const initial = made.initial.at({ program: run.memory });
  const take = (path, value) => {
    const key = pathKey(path);
    if (!inputs.has(key)) inputs.set(key, { path, value, params: [], cells: [] });
    return inputs.get(key);
  };
  for (const { name, value, f } of made.params) {
    if (names.has(value?.id)) continue; // What is in it is looked at below.
    if (value === undefined && !f) continue;
    const found = from.of(placeOf(f, initial, run), value);
    if (found.path && isPlain(value)) take(found.path, value).params.push(name);
    else if (found.why) unclear.push(`${name} is ${found.why}`);
    else if (found.isBefore) unchanged.push({ name, why: 'it was there before that function was called' });
  }
  const objects = [];
  for (const [place, value] of made.initial.cells) {
    const [, id, key] = /^(\d+)\.(.*)$/s.exec(place) ?? [];
    if (id === undefined || !names.has(Number(id))) continue;
    if (key === 'length' && from.pathOf(Number(id))) continue;
    if (value instanceof Ref && names.has(value.id)) continue;
    const found = from.of(place, value);
    if (found.path && isPlain(value)) take(found.path, value).cells.push([Number(id), key]);
    else if (found.why) unclear.push(`entry ${key} of ${names.get(Number(id))} is ${found.why}`);
  }
  // What came in and no place of the program holds: whether it matters is asked of the script.
  given.slice(1).forEach((v, n) => isPlain(v) && take([n], v));
  for (const [path, value] of from.read()) if (isPlain(value)) take(path, value);
  for (const [id, path, isList] of from.objects())
    if (id !== run.program) objects.push({ path, id, isList, length: from.lengthOf(id), isHeld: names.has(id) });
  if (unclear.length)
    return {
      why: `the program takes something that does not come straight from an argument`,
      detail: unclear.slice(0, 3).join('; '),
    };
  // The address of the first instruction and the program itself are no inputs.
  const start = from.of(run.pc && variable(run.pc, run), undefined);
  if (start.path) inputs.delete(pathKey(start.path));
  const isProgram = ({ path }) => from.isInside(path, run.program);
  const all = [...inputs.values()].filter((i) => !isProgram(i));
  if (!all.length && !objects.length)
    return { why: 'nothing that the program takes comes from an argument', unchanged };
  return {
    frame: { code, nth, given },
    loop: { code: loop.code, nth: loop.nth - from.before(loop.code.number) },
    inputs: all,
    objects,
    unchanged,
    others: from.others(given),
  };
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
  return object instanceof Ref && key !== UNKNOWN ? `${object.id}.${String(key)}` : null;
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
  #paths = new Map(); // Number of an object -> its path, for those that came in
  #read = new Map(); // Text of a path -> [path, value]
  #births = []; // [number of the newest object, bytecode that ran, its node]
  #made = new Map(); // Number of an object -> the call that gave it
  #last = null;
  #changed = new Map(); // Number of an object -> the built-in that may have changed it, by a value that came in
  constructor(records, code, nth) {
    this.#records = records;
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
        if (this.#frame && !this.#isIn) this.#begin(frame);
        if (!this.#isIn) return;
        this.#born();
        this.#last = { frame, instruction };
        this.#given.at(steps, frame, instruction);
      },
      branch: (node, outcome, frame, i) => this.#isIn && this.#branch(node, frame, i),
      pick: (node, frame, i) => this.#isIn && this.#branch(node, frame, i),
      put: (frame, name) => this.#isIn && this.#given.put(frame, name),
      write: (cell, node, object) => this.#isIn && cell && this.#write(cell, node, object),
      load: (node, object, key) => this.#isIn && this.#load(node, object, key),
      call: (node) => this.#isIn && this.#call(node),
    };
    this.#shadow = new Shadow(records, eyes);
    this.#given.watch(this.#shadow);
  }
  to(step) {
    this.#shadow.run(stepsOf(this.#records), step);
    this.#born();
  }
  before(code) {
    // The loop can be in the function itself: its call is the first one then.
    return (this.#calls.get(code) ?? 0) - (code === this.#frame.code.number ? 1 : 0);
  }
  #begin(frame) {
    this.#isIn = true;
    this.#newest = this.#shadow.newest;
    // From here on, what was calculated before counts as what was there.
    this.#shadow.cut();
    frame.given.slice(1).forEach((v, n) => {
      if (isObject(v) && !isCode(v)) this.#paths.set(v.id, [n]);
    });
  }
  // Only a question about something that came in can be answered another way.
  #branch(node, frame, instruction) {
    if (this.#isTouched(node)) this.#given.branch({ ...node, op: 'given' }, true, frame, instruction);
  }
  #born() {
    const { newest } = this.#shadow;
    const last = this.#births.at(-1)?.newest ?? this.#newest;
    if (this.#last && newest > last) this.#births.push({ newest, ...this.#last });
  }
  #write(cell, node, { v: object }) {
    const isPicked = this.#given.isPicked(node) || (isObject(object) && this.#given.isChosen(object.id));
    this.#cells.set(cell, { node, isPicked });
  }
  #load(node, { v: object }, { v: key }) {
    if (!isObject(object)) return;
    const place = `${object.id}.${String(key)}`;
    const held = this.#cells.get(place);
    if (held && !isSame(held.node.v, node.v)) this.#cells.set(place, { isPicked: true, node });
    const path = this.#paths.get(object.id);
    if (!path || held || typeof key === 'symbol' || key instanceof Ref) return;
    const mine = [...path, String(key)];
    if (isObject(node.v) && !isCode(node.v) && !this.#paths.has(node.v.id)) this.#paths.set(node.v.id, mine);
    if (key !== 'length' && node.v !== OTHER) this.#read.set(pathKey(mine), [mine, node.v]);
  }
  #call(node) {
    if (node.v instanceof Ref) this.#made.set(node.v.id, node);
    const all = [node.receiver, ...node.args].filter(Boolean);
    if (node.pure || !all.some((a) => this.#isTouched(a))) return;
    for (const { v } of all) if (isObject(v) && !isCode(v)) this.#changed.set(v.id, node.name);
  }
  // Whether something that came in is a part of it.
  #isTouched(node, seen = new Set()) {
    if (!node || seen.has(node)) return false;
    seen.add(node);
    if (this.#given.isPicked(node) || this.#pathOf(node)) return true;
    if (isObject(node.v) && (this.#paths.has(node.v.id) || this.#changed.has(node.v.id))) return true;
    return [node.receiver, node.callee, ...node.args].some((a) => this.#isTouched(a, seen));
  }
  #pathOf(node) {
    if (node.op === 'reg') {
      const [, n] = /^a(\d+)$/.exec(node.name) ?? [];
      return n !== undefined && node.frame === this.#frame.id ? [Number(n)] : null;
    }
    if (node.op !== 'cell') return null;
    const [{ v: object }, { v: key }] = node.args;
    if (!isObject(object) || key instanceof Ref || typeof key === 'symbol') return null;
    return this.#inside(object.id, String(key)).path ?? null;
  }
  // An entry that nobody wrote since: it goes by where its object came from.
  #inside(id, key) {
    if (this.#changed.has(id)) return { why: `changed by \`${this.#changed.get(id)}\` with something that came in` };
    const path = this.#paths.get(id);
    if (path) return { path: [...path, key] };
    if (id <= this.#newest) return { isBefore: true };
    const birth = this.#births.find((b) => b.newest >= id);
    const { name } = birth?.instruction ?? {};
    if (!name) return { why: 'in an object that nobody saw being made' };
    if (LITERAL.test(name) || LOADS.test(name)) return { isBefore: true };
    if (birth.frame === this.#frame && /^\d+$/.test(key)) {
      if (ARGUMENTS.test(name)) return { path: [Number(key)] };
      if (name === 'CreateRestParameter') return { path: [Number(key) + this.#frame.code.params] };
    }
    const call = this.#made.get(id);
    if (call && ![call.receiver, ...call.args].some((a) => this.#isTouched(a))) return { isBefore: true };
    return { why: `made by ${call ? `\`${call.name}\`` : 'a function'} before the VM began` };
  }
  #ofNode(node) {
    if (this.#given.isPicked(node)) return { why: 'chosen by a condition before the VM began' };
    if (node.op === 'const') return { isConstant: true };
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
  /** { path }, { isConstant }, { isBefore } or { why } of what is in a place when the VM begins. */
  of(place, value) {
    if (!place) return { why: 'in a place that nobody can name' };
    const [, code, name] = /^f(\d+)\.(.*)$/.exec(place) ?? [];
    if (code !== undefined) {
      const frame = this.#shadow.frames.findLast((f) => f.code.number === Number(code));
      const node = frame?.regs.get(name)?.node;
      if (!node) return { isBefore: true };
      return this.#agrees(node, value) ? this.#ofNode(node) : { why: 'another value than the trace has there' };
    }
    const held = this.#cells.get(place);
    if (held?.isPicked) return { why: 'chosen or changed before the VM began, by something that came in' };
    if (held) return this.#agrees(held.node, value) ? this.#ofNode(held.node) : { why: 'written without being seen' };
    const [, id, key] = /^(\d+)\.(.*)$/s.exec(place) ?? [];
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
    const kindOf = (id) => this.#shadow.object(id)?.what;
    const all = [...this.#paths].filter(([id]) => /^(Array|object)$/.test(kindOf(id)));
    return all.map(([id, path]) => [id, path, kindOf(id) === 'Array']);
  }
  lengthOf(id) {
    return Number(this.#shadow.object(id)?.about) || 0;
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
