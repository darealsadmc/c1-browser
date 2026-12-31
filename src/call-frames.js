// What belongs to one call of a program: its registers, and its part of the stack.
//
// An interpreter can keep the registers of all calls in one list, each call behind a base of its own, or have one stack
// for all of them. Then the code of a program speaks of `regs[base + 3]` and `stack[stack.length - 1]`, and every write
// may change every place. Here the functions of the program are worked out with addresses: a place is `where the call
// began + 3`. What always has such an address is a variable of its function, two of them with different numbers are
// different ones, and what the interpreter asks about them is answered.
//
// A list only counts as long as nothing else can reach it and each place in it is known. If one is not, the list stays
// what it is, and all is worked out again without it. Nothing is taken from the recording but what the interpreter
// began with, see `start` of openFrames().
import { fromJson } from './big-int-json.js';
import { endsOf, fold, isNum } from './flow.js';
import { num, text, walk } from './formula.js';
import { takeReturnsOut } from './frame-returns.js';
import {
  ANY,
  at,
  atLeast,
  constant,
  countOf,
  Env,
  inOrder,
  IS_IN,
  isAt,
  isBound,
  isEntry,
  isEqual,
  isList,
  isOfHelper,
  KEY,
  listsIn,
  madeBy,
  mixed,
  Places,
  regionOf,
  roomsIn,
  withNumber,
} from './frame-values.js';
import { CALC, calculate, OTHER, Ref } from './shadow.js';

const str = JSON.stringify;
const ROUNDS = 60;
const MOST_TRIES = 200;
const MOST_BEGINNINGS = 300;
const MOST_VISITS = 40; // Of one block in one round: a place that moves on in each of them has no address
const MOST_PASSED = 64;
// Parameters of a function. One that reads what an earlier call left behind its frame, and calls itself, has no end of
// them.
const MOST_TAKEN = 300;
const MOST_ROUNDS = 100; // Of a loop inside of one instruction that are written one by one
const MOST_WORK = 400_000; // Statements that are gone through for one program
const EXACT_WORK = 20_000; // Then objects of the program are given up together and not one by one, see #tried()
const SAYS_HOW_IT_IS = new Set(['===', '!==', '==', '!=', '!', 'bool', 'typeof']);
const ORDERS = { '<': (a, b) => a < b, '>': (a, b) => a > b, '<=': (a, b) => a <= b, '>=': (a, b) => a >= b };

/** Something here is not to be followed: the program stays as it is. */
class GivenUp extends Error {}
/** A list is not only the interpreter's, or not every place in it is known. */
class IsOpen extends Error {
  constructor(...lists) {
    super(`not followed: ${lists.join(', ')}`);
    this.lists = lists;
  }
}
/** A number that was there when the program began says where something lies in the memory of the interpreter. */
class IsAddress extends Error {
  constructor(places) {
    super(`addresses: ${places.join(', ')}`);
    this.places = places;
  }
}
const isExpected = (e) => e instanceof IsOpen || e instanceof IsAddress || e instanceof GivenUp;

/**
 * `bodies`: Map of the functions of a program, each a list of blocks, `main` begins at `entry`. Blocks of one
 * instruction each, not joined yet. `start`: { variable(name), slot(id, key) } says what the interpreter began with:
 * { list } with the number of an object that only the interpreter has, { value } or nothing. `isShared(name)`: other
 * runs of the interpreter use this variable as well. `helper()` gives a new variable, `nameOf(id)` the name of a
 * function. `work`: { done } counts the statements that it goes through, if somebody wants to know.
 *
 * Gives { bodies, takes: Map function -> its parameters, own: the lists of which only entries with a number are left,
 * begins: Map variable -> the place that it stands for when the program begins, taken: what was taken for granted,
 * addresses: the places among those with a number that finds the memory of the interpreter }, or null if nothing is
 * gained.
 */
export function openFrames(bodies, entry, about) {
  const ready = takeReturnsOut(bodies, about.helper);
  if (!ready) return null;
  const open = new Set();
  const measured = new Set(); // Lists whose length is asked for
  const addresses = new Set(); // Places that hold a number with which the interpreter finds its own memory
  const work = about.work ?? { done: 0 };
  for (let round = 0; round < MOST_TRIES; round++) {
    try {
      const isExact = work.done < EXACT_WORK;
      // Others can have the list that the addresses lead into: a large program is not worth looking on then.
      if (!isExact && [...addresses].some((key) => open.has(listOf(key)))) return null;
      return new Frames(ready, entry, { ...about, work, isExact }, { open, measured, addresses }).opened();
    } catch (e) {
      if (e instanceof IsOpen) for (const list of e.lists.flatMap((l) => withInside(l, about.start))) open.add(list);
      else if (e instanceof IsAddress) for (const place of e.places) addresses.add(place);
      else if (e instanceof GivenUp) return null;
      else throw e;
    }
  }
  return null;
}

const listOf = (key) => (key.startsWith('s ') ? fromJson(key.slice(2))[0] : undefined); // See Places in frame-values.js
// What lies in a list can be found by everybody who has it.
const withInside = (list, start) =>
  list[0] === '#' ? [...start.reachedFrom(list.slice(1))].map((id) => `#${id}`) : [list];

class Frames {
  #places = new Places();
  #entries = new Map(); // Function -> { env, isThere }
  #exits = new Map(); // Function -> what holds when it goes back
  #made = new Map(); // New list -> what kind it is, see madeBy()
  #sites = new Map(); // Function -> Map block and statement of a call -> { from, env, syms, lists }
  #uses = new Map(); // Function -> Map list -> what the places in it are counted from there
  #highest = new Map(); // Function -> Map region -> the highest place that it names itself
  #lowest = new Map(); // What addresses are counted from -> the least that it can be
  #toOpen = new Set(); // Objects of the program that others can have, see #tried()
  #asked = new Map(); // Function -> the places in lists of which it wants to know what they held when it began
  #wasAsked = new Map(); // The same when all began again the last time
  #kinds = new Map(); // Function and place -> what is known of it when the function begins, see #entryOf()
  #loops = new Set(); // Blocks in loops of which nobody knows how often they run
  #telling = new Map(); // Function and block -> the place that told two copies of it apart, see #isAlike()
  #holders = new Map(); // Function -> Map of what addresses are counted from -> the place that held it at the beginning
  #lost = new Set(); // Lists that a call left in places which only it had
  #news = false;
  constructor(bodies, entry, about, { open, measured, addresses }) {
    this.bodies = bodies;
    this.entry = entry;
    this.about = about;
    this.open = open;
    this.measured = measured;
    this.addresses = addresses;
    this.roots = new Map(); // List -> a formula that stands for it when the program begins
    this.fixedRoots = new Set(); // Those lists for which this formula never stands for something else
    this.taken = new Map(); // What was taken for granted of the beginning
    this.isKnown = false;
    this.#seeWrites();
  }
  // Variables and entries that no function writes to hold what they held.
  #seeWrites() {
    this.written = new Set();
    for (const s of [...this.bodies.values()].flat().flatMap((b) => b.body)) {
      if (s.wild) throw new GivenUp();
      if (s.to[0] === 'var') this.written.add(s.to[1]);
      if (s.flag) this.written.add(s.flag[1]);
    }
    this.isWritten = this.#listsWritten();
    this.rooms = roomsIn([...this.bodies.values()].flat());
    const formulas = [...this.bodies.values()]
      .flat()
      .flatMap((b) => b.body)
      .flatMap((s) => [...walk(s.f), ...walk(s.to)]);
    const keys = formulas.filter(([op, , key]) => op === 'cell' && key[0] === '+').map((f) => f[2]);
    this.bases = new Set(
      keys.filter(([, a]) => a[0] === 'var' || (a[0] === 'cell' && typeof a[2][1] === 'string')).map(([, a]) => str(a)),
    );
  }

  // The lists of the interpreter that some statement writes to, whatever way leads there.
  #listsWritten() {
    const { start, isShared } = this.about;
    const statements = [...this.bodies.values()]
      .flat()
      .flatMap((b) => b.body)
      .filter((s) => s.fn === undefined);
    const held = new Map(); // Place -> the lists that it can hold
    const listsOf = (f) => {
      const [op, a, b, c] = f;
      if (op === 'object') return [start.object(a)].filter((id) => id !== undefined);
      if (op === '?') return [...listsOf(b), ...listsOf(c)];
      return placesOf(f).flatMap((key) => [...held.get(key)]);
    };
    const holds = (key, found) =>
      held.has(key) || held.set(key, new Set(found?.list === undefined ? [] : [found.list]));
    const placesOf = ([op, a, b]) => {
      if (op === 'var' && !isShared(a)) return holds(`v ${a}`, start.variable(a)) && [`v ${a}`];
      if (op !== 'cell' || b[0] !== 'num') return [];
      return listsOf(a).map((id) => holds(`${id}.${b[1]}`, start.slot(id, b[1])) && `${id}.${b[1]}`);
    };
    const count = () => [...held.values()].reduce((sum, those) => sum + those.size + 1, 0);
    for (let before = -1; before !== count();) {
      before = count();
      for (const { to, f } of statements) {
        const lists = listsOf(f);
        for (const key of placesOf(to)) for (const id of lists) held.get(key).add(id);
      }
    }
    const isMap = (f) => f[0] === 'call' && f[1] === 'set' && Array.isArray(f[2]);
    const written = statements.flatMap(({ to, f }) => [
      ...(to[0] === 'cell' ? listsOf(to[1]) : []),
      ...(isMap(f) ? listsOf(f[2]).filter((id) => start.isMap(id)) : []),
    ]);
    return new Set(written.map((id) => `#${id}`));
  }

  // ---- What the interpreter began with
  // `isAsked`: all callers were asked already what a function finds there.
  #start(place, isMain, isAsked = false) {
    const { isShared } = this.about;
    if (place.name !== undefined) {
      if (isShared(place.name)) return ANY;
      const isSame = !this.written.has(place.name);
      if (!isMain && !isSame) return { op: 'in', place };
      const found = this.#foundAtStart(place);
      if (found?.list !== undefined) return this.#listOf(found, place, ['var', place.name]);
      return found && 'value' in found && !isSame ? this.#taken(place, found) : { op: 'in', place };
    }
    if (place.list.startsWith('@')) return this.#unset(place);
    if (!place.list.startsWith('#')) return { op: 'in', place };
    const found = this.#foundAtStart(place);
    if (!isMain && this.isWritten.has(place.list)) {
      // The function wanted to know and nobody could tell, so this list would have two names.
      if (found?.list !== undefined && isAsked) throw new IsOpen(`#${found.list}`);
      return { op: 'in', place };
    }
    if (found?.list !== undefined) {
      const root = this.roots.get(place.list);
      return this.#listOf(found, place, root && ['cell', root, num(place.k)]);
    }
    // Only of a list that the program writes to: any other can hold what it works with.
    const isState = found && 'value' in found && (found.isSaid || this.isWritten.has(place.list));
    return isState ? this.#taken(place, found) : { op: 'in', place };
  }
  // What a place of a new list, object or map holds that nobody wrote to.
  #unset({ list, k }) {
    const { kind, length } = this.#made.get(list);
    if (kind === 'array' && k === 'length') return constant(length);
    if (kind === 'map' && isEntry({ k })) return constant(undefined);
    // Something may be found in what it inherits from.
    if (!IS_IN[kind] || (typeof k === 'string' && k in IS_IN[kind])) throw new IsOpen(list);
    return constant(undefined);
  }
  // What the recorded run found. `isGiven`: a number that came in, so another run can bring another one. That does not
  // hold for what names a place in the memory of the interpreter: it is taken for granted there.
  #foundAtStart(place) {
    const { start } = this.about;
    if (place.sym) return undefined;
    const found = place.name !== undefined ? start.variable(place.name) : start.slot(place.list.slice(1), place.k);
    return found?.isGiven && !this.addresses.has(place.key) ? undefined : found;
  }
  #taken(place, { value, isSaid, isSure }) {
    if (!isSure) this.taken.set(place, isSaid);
    return constant(value);
  }
  #listOf({ list: id, isTaken }, place, root) {
    const list = `#${id}`;
    if (isTaken && !this.open.has(list)) this.taken.set(place, false);
    // `current = [1, 2]` is another list later: then this one has no name but what it was when the program began.
    const isSame = !place || !this.#isMoving(place);
    if (root && (!this.roots.has(list) || (isSame && !this.fixedRoots.has(list)))) this.roots.set(list, root);
    if (root && isSame && (!place?.list || this.fixedRoots.has(place.list))) this.fixedRoots.add(list);
    return this.open.has(list) ? ANY : { op: 'list', list };
  }
  #look(fn, env, place, isAsked = true) {
    if (env.values.has(place)) return env.values.get(place);
    if (place.list !== undefined && place.k >= (env.beyond.get(regionOf(place)) ?? Infinity)) {
      return this.#lost.size ? { op: 'mixed', lists: [...this.#lost].sort() } : ANY;
    }
    if (isAsked && fn !== 'main' && place.sym !== undefined && !this.#asked.get(fn)?.has(place)) {
      if (!this.#asked.has(fn)) this.#asked.set(fn, new Set());
      this.#asked.get(fn).add(place);
      this.isOther = true;
    }
    return this.#start(place, fn === 'main', this.#wasAsked.get(fn)?.has(place));
  }

  // ---- Formulas
  // The place that a formula names, or null if it is none of ours.
  placeOf(f, fn, env) {
    if (f[0] === 'var') return this.about.isShared(f[1]) ? null : this.#places.variable(f[1]);
    if (f[0] !== 'cell') return null;
    const holder = this.value(f[1], fn, env);
    if (holder.op !== 'list') return null;
    const key = withNumber(this.value(f[2], fn, env));
    if (key.op === 'num' && (typeof key.v === 'string' || Number.isInteger(key.v)) && !isEntry({ k: key.v })) {
      if (typeof key.v === 'number') this.#use(fn, holder.list, '', key.v);
      return this.#places.slot(holder.list, '', key.v);
    }
    if (key.op !== 'at') {
      const places = this.#givenIn(f[2], fn, env);
      throw places.length ? new IsAddress(places) : new IsOpen(holder.list);
    }
    this.#use(fn, holder.list, key.sym, key.k);
    return this.#places.slot(holder.list, key.sym, key.k);
  }
  #givenIn(f, fn, env) {
    const places = [...walk(f)].filter(([op]) => op === 'var' || op === 'cell');
    return places.flatMap((g) => this.#givenAt(this.value(g, fn, env), fn));
  }
  // The places where a value lay when the program began, if it is one that the code of the page put there.
  #givenAt(value, fn, seen = new Set()) {
    if (value.op !== 'in' || seen.has(`${fn} ${value.place.key}`)) return [];
    const { place } = value;
    seen.add(`${fn} ${place.key}`);
    if (fn !== 'main') {
      return [...(this.#found.get(fn)?.values() ?? [])].flatMap((site) => {
        const p = this.#toCaller(place, site);
        return p ? this.#givenAt(this.#look(site.from, site.env, p, false), site.from, seen) : [];
      });
    }
    const { start } = this.about;
    if (place.sym || (place.list && place.list[0] !== '#') || this.addresses.has(place.key)) return [];
    const found = place.name !== undefined ? start.variable(place.name) : start.slot(place.list.slice(1), place.k);
    return found?.isGiven ? [place.key] : [];
  }
  // Places of one list that are counted from different things could be the same one.
  #use(fn, list, sym, k) {
    if (!this.#uses.has(fn)) this.#uses.set(fn, new Map());
    const uses = this.#uses.get(fn);
    if (!uses.has(list)) {
      uses.set(list, sym);
      this.#news = true;
    } else if (uses.get(list) !== sym) {
      if (this.isKnown) throw new IsOpen(list);
      uses.set(list, sym);
      this.#news = true;
    }
    if (k === undefined) return;
    if (!this.#highest.has(fn)) this.#highest.set(fn, new Map());
    const highest = this.#highest.get(fn);
    const region = str([list, sym]);
    if (k <= (highest.get(region) ?? -Infinity)) return;
    highest.set(region, k);
    this.#news = true;
  }
  value(f, fn, env) {
    const [op, a, b] = f;
    if (op === 'num') return constant(a);
    if (op === 'object') {
      const found = this.about.start.object(a);
      return found === undefined ? ANY : this.#listOf({ list: found }, null, f);
    }
    if (op === 'var' || op === 'cell') {
      const value = this.#read(f, fn, env);
      if (value.op === 'mixed') throw new IsOpen(...value.lists);
      return value;
    }
    if (op === '?') {
      const asked = this.#truth(this.value(a, fn, env));
      if (asked !== undefined) return this.value(asked ? b : f[3], fn, env);
      this.#isData(b, fn, env);
      this.#isData(f[3], fn, env);
      return ANY;
    }
    if (op === 'call' && this.#isMap(f, fn, env)) return this.#inMap(f, fn, env);
    const passed = this.#passed(f, fn, env);
    if (passed) return passed.forEach((g) => this.#isData(g, fn, env)) ?? ANY;
    const isPlain = CALC[op] || SAYS_HOW_IT_IS.has(op);
    const values = f.slice(1).map((g) => (Array.isArray(g) ? this.value(g, fn, env) : ANY));
    // A question about a list tells nobody where it is. Anything else can hand it on.
    if (!SAYS_HOW_IT_IS.has(op)) for (const v of values) if (v.op === 'list') throw new IsOpen(v.list);
    return isPlain ? this.#calculated(op, values) : ANY;
  }
  #read(f, fn, env) {
    const place = this.placeOf(f, fn, env);
    if (!place) return ANY;
    if (place.k === 'length' && !this.measured.has(place.list)) {
      this.measured.add(place.list);
      this.#news = true;
    }
    const value = this.#look(fn, env, place);
    if (place.list !== undefined && typeof place.k === 'number') this.#isInside(place, fn, env);
    return value;
  }
  // Behind the end of a list is nothing, whatever was there before.
  #isInside(place, fn, env) {
    if (!this.measured.has(place.list) || !this.isKnown) return;
    const length = this.#look(fn, env, this.#places.slot(place.list, '', 'length'));
    const { sym, k } = isBound(length) ? countOf(length) : {};
    if (sym !== place.sym || !(place.k < k)) throw new IsOpen(place.list);
  }
  // `f.apply(self, list)` with a list of the interpreter only passes on what is in it: [f, self, ...entries] or null.
  #passed([op, name, callee, self, list, ...more], fn, env) {
    if (op !== 'call' || name !== 'apply' || !list || more.length || !['var', 'cell'].includes(list[0])) return null;
    const { op: kind, list: id } = this.value(list, fn, env);
    if (kind !== 'list') return null;
    const length = this.#look(fn, env, this.#places.slot(id, '', 'length'));
    if (length.op !== 'num' || !(length.v <= MOST_PASSED)) return null;
    return [callee, self, ...Array.from({ length: length.v }, (_, n) => ['cell', list, num(n)])];
  }
  // Whether this only asks a map of the interpreter, `closures.get(f)`, or puts something into it.
  #isMap([, name, map, ...args], fn, env) {
    if (!(name === 'get' && args.length === 1) && !(name === 'set' && args.length === 2)) return false;
    if (map[0] !== 'var' && map[0] !== 'cell' && map[0] !== 'object') return false;
    const { op, list } = this.value(map, fn, env);
    return (
      op === 'list' && (list[0] === '#' ? this.about.start.isMap(list.slice(1)) : this.#made.get(list)?.kind === 'map')
    );
  }
  #entryOfMap(map, key, fn, env) {
    const value = this.value(key, fn, env);
    return value.op === 'list' ? this.#places.slot(this.value(map, fn, env).list, '', KEY + value.list) : null;
  }
  #inMap([, name, map, key, f], fn, env) {
    const holder = this.value(map, fn, env);
    const place = this.#entryOfMap(map, key, fn, env);
    if (name === 'set') {
      const value = this.value(f, fn, env);
      // Somebody can find it with what is not followed.
      if (!place && value.op === 'list') throw new IsOpen(value.list);
      if (!place) throw new IsOpen(holder.list);
      return holder;
    }
    if (place) return this.#look(fn, env, place);
    // Every entry was put there with a function or a list that never went anywhere else, so this is none of them.
    return constant(undefined);
  }
  #calculated(op, [a, b]) {
    if (a.op === 'num' && (!b || b.op === 'num')) {
      const isSimple = [a, b].every((x) => !x || !(x.v instanceof Ref));
      const v = isSimple && CALC[op] ? calculate(op, a.v, b?.v) : OTHER;
      return v === OTHER ? ANY : constant(v);
    }
    if (a.op === 'list' || b?.op === 'list') return this.#aboutLists(op, a, b);
    if (!b) {
      const truth = this.#truth(a);
      if (op === '!' && truth !== undefined) return constant(!truth);
      if (op === 'bool' && truth !== undefined) return constant(truth);
      return op === 'number' && a.op === 'at' ? a : ANY;
    }
    if (isBound(a) && isBound(b) && a.op !== b.op && (a.op === 'least' || b.op === 'least'))
      return this.#aboutLength(op, a, b);
    if (!isAt(a) || !isAt(b)) return ANY;
    const [x, y] = [countOf(a), countOf(b)];
    if (op === '+' && (!x.sym || !y.sym)) return at(x.sym || y.sym, x.k + y.k);
    if (op === '-' && !y.sym) return at(x.sym, x.k - y.k);
    if (op === '-' && x.sym === y.sym) return constant(x.k - y.k);
    const order = /^!?==?=?$/.test(op) ? null : ORDERS[op];
    const isAsked = order || /^[!=]==?$/.test(op);
    if (!isAsked) return ANY;
    if (x.sym === y.sym) return constant(order ? order(x.k, y.k) : (x.k === y.k) === (op[0] === '='));
    if (y.sym && x.sym) return ANY;
    // One is an address: it is at least so much.
    const least = this.#leastOf(x.sym ? x : y);
    const other = x.sym ? y.k : x.k;
    if (!(least > other)) return ANY;
    return constant(order ? order(x.sym ? 1 : 0, x.sym ? 0 : 1) : op[0] === '!');
  }
  #aboutLength(op, a, b) {
    const isFirst = a.op === 'least';
    const [least, other] = (isFirst ? [a, b] : [b, a]).map(countOf);
    if (op === '+' && !other.sym) return atLeast({ sym: least.sym, k: least.k + other.k });
    if (!ORDERS[op] || least.sym !== other.sym) return ANY;
    const isMore = isFirst ? op[0] === '>' : op[0] === '<';
    const isTold =
      op.length === 1 && isMore
        ? least.k > other.k
        : op.length === 1 || isMore
          ? least.k >= other.k
          : least.k > other.k;
    return isTold ? constant(isMore) : ANY;
  }
  #aboutLists(op, a, b) {
    if (op === 'typeof')
      return a.list[0] === '@' ? constant(this.#made.get(a.list).kind === 'function' ? 'function' : 'object') : ANY;
    if (op === '!' || op === 'bool') return constant(op === 'bool');
    if (!b || !/^[!=]==?$/.test(op)) return ANY;
    const isNo = op[0] === '!';
    if (a.op === 'list' && b.op === 'list') {
      if (a.list === b.list) return constant(!isNo);
      return a.list[0] !== '^' && b.list[0] !== '^' ? constant(isNo) : ANY;
    }
    const other = a.op === 'list' ? b : a;
    const isPlain =
      other.op === 'num' && (other.v === null || typeof other.v !== 'object') && typeof other.v !== 'string';
    return isPlain ? constant(isNo) : ANY;
  }
  #leastOf({ sym, k }) {
    return (this.#lowest.get(sym) ?? -Infinity) + k;
  }
  #truth(value) {
    if (value.op === 'list') return true;
    if (value.op === 'num') return !!value.v;
    return value.op === 'at' && this.#leastOf(value) > 0 ? true : undefined;
  }
  // Something is handed on that may not be one of our lists.
  #isData(f, fn, env) {
    const value = this.value(f, fn, env);
    if (value.op === 'list') throw new IsOpen(value.list);
    return value;
  }

  // ---- Statements
  // What holds after a statement, in `env` itself. False if it never comes back.
  // An object that the program made itself and that others can have does not end the round: all of them are looked for
  // first, and then it begins again without them. What follows until then may be less than what could be known.
  #tried(s, fn, env, where) {
    if (++this.about.work.done > MOST_WORK) throw new GivenUp();
    try {
      return this.#through(s, fn, env, where);
    } catch (e) {
      const isTogether = !this.about.isExact && e instanceof IsOpen && e.lists.every((list) => list[0] === '@');
      if (!isTogether) throw e;
      for (const list of e.lists) this.#toOpen.add(list);
      if (s.to[0] === 'var') env.values.set(this.#places.variable(s.to[1]), ANY);
      return true;
    }
  }
  #through(s, fn, env, { body, n, id }) {
    if (s.fn !== undefined) return this.#calls(s, fn, env, `${fn} ${id} ${n}`);
    const made = madeBy(s.f);
    let value = made ? this.#makes(`@${fn} ${id} ${n}`, made, env) : this.value(s.f, fn, env);
    if (value.op === 'any') this.#seeAddresses(s.f, fn, env);
    if (s.f[0] === 'call' && s.f[1] === 'set' && value.op === 'list') {
      const [, , map, key, f] = s.f;
      env.values.set(this.#entryOfMap(map, key, fn, env), this.value(f, fn, env));
    }
    if (s.flag) {
      if (value.op === 'list') throw new IsOpen(value.list);
      env.values.set(this.#places.variable(s.flag[1]), ANY);
      value = ANY;
    }
    if (s.to[0] === 'unused') return true;
    const place = this.placeOf(s.to, fn, env);
    if (!place) {
      if (value.op === 'list') throw new IsOpen(value.list);
      if (s.to[0] === 'cell') s.to.slice(1).forEach((f) => this.value(f, fn, env));
      return true;
    }
    if (place.list !== undefined) this.#seeWrite(place, value, fn, env, { body, n });
    env.values.set(place, value);
    return true;
  }
  #seeWrite(place, value, fn, env, { body, n }) {
    const { list } = place;
    if (!this.isWritten.has(list)) {
      this.isWritten.add(list);
      this.#news = true;
    }
    if (place.k === 'length') {
      const { sym, k } = countOf(value);
      const was = this.#look(fn, env, place);
      // One more than it was, however many that are.
      if (value.op === 'least' && was.op === 'least' && was.sym === sym && was.k < k) return;
      if (!isAt(value)) throw new IsOpen(list);
      this.#shortens(place, value, fn, env);
      return;
    }
    if (typeof place.k !== 'number' || !this.measured.has(list) || !this.isKnown) return;
    const length = this.#look(fn, env, this.#places.slot(list, '', 'length'));
    const { sym, k } = isBound(length) ? countOf(length) : {};
    if (sym === place.sym && place.k < k) return;
    // Behind the end: the list is longer from now on, and a statement behind this one has to say so.
    if (sym !== place.sym || !this.#saysLength(list, body, n, fn, env)) throw new IsOpen(list);
  }
  #saysLength(list, body, from, fn, env) {
    const isIt = (f) =>
      f[0] === 'cell' && f[2][0] === 'num' && f[2][1] === 'length' && this.value(f[1], fn, env).list === list;
    for (const s of body.slice(from + 1)) {
      if (isIt(s.to)) return true;
      if (s.fn !== undefined || [...walk(s.f)].some(isIt)) return false;
    }
    return false;
  }
  #shortens(place, value, fn, env) {
    const { sym, k } = countOf(value);
    for (const p of env.values.keys())
      if (p.list === place.list && p.sym === sym && typeof p.k === 'number' && p.k >= k) this.#drops(p, env);
    const region = str([place.list, sym]);
    env.beyond.set(region, Math.min(k, env.beyond.get(region) ?? Infinity));
  }
  // A new list in each round of a loop: the one before may still be somewhere.
  #makes(list, made, env) {
    if (this.open.has(list)) return ANY;
    this.#made.set(list, made);
    for (const [p, v] of env.values) if (v.list === list) env.values.set(p, mixed(v));
    for (const p of env.values.keys()) if (p.list === list) env.values.delete(p);
    return { op: 'list', list };
  }
  // Which way a block goes on, if that is known. A list gets as long as it has to be without going round for each
  // entry: behind its end is nothing, and that is what is put there.
  #goesYes(end, fn, env) {
    return this.#roomOf(end, fn, env) ? false : this.#truth(this.value(end.test, fn, env));
  }
  #roomOf(end, fn, env) {
    const room = this.rooms.get(end);
    if (!room) return null;
    const [length, limit] = [this.value(room, fn, env), this.value(end.test[2], fn, env)];
    return isAt(limit) && this.value(room[1], fn, env).op === 'list'
      ? { place: this.placeOf(room, fn, env), length, limit }
      : null;
  }
  #makesRoom(end, fn, env) {
    const { place, length, limit } = this.#roomOf(end, fn, env) ?? {};
    if (!place) return;
    const [x, y] = [isBound(length) ? countOf(length) : {}, countOf(limit)];
    const isLong = x.sym === y.sym && x.k >= y.k;
    if (!isLong) env.values.set(place, isAt(length) && x.sym === y.sym ? limit : atLeast(y));
  }
  #ending(end, fn, env, goes) {
    if (end.test) {
      const asked = this.#goesYes(end, fn, env);
      this.#makesRoom(end, fn, env);
      if (asked === undefined) this.#seeAddresses(end.test, fn, env);
      if (asked !== false) this.#ending(end.yes, fn, env, goes);
      if (asked !== true) this.#ending(end.no, fn, env, goes);
    } else if (end.go !== undefined) goes.push([end.go, env]);
    else if (end.back) this.#exits.set(fn, this.#joined(this.#exits.get(fn), env, fn));
    else if (end.returns) {
      if (fn !== 'main') throw new GivenUp(); // It ends the program in the middle of its functions
      this.#isData(end.returns, fn, env);
    }
  }
  // What is added to the base of a frame says where something lies as well, such as the size of the frame.
  #seeAddresses(test, fn, env) {
    for (const [op, a, b] of walk(test)) {
      if (op !== '+') continue;
      for (const [base, by] of [
        [a, b],
        [b, a],
      ]) {
        const places = this.bases.has(str(base)) ? this.#givenIn(by, fn, env) : [];
        if (places.length) throw new IsAddress(places);
      }
    }
  }
  #joined(a, b, fn) {
    if (!a) return b.copy();
    const out = new Env();
    for (const region of new Set([...a.beyond.keys(), ...b.beyond.keys()]))
      out.beyond.set(region, Math.min(a.beyond.get(region) ?? Infinity, b.beyond.get(region) ?? Infinity));
    for (const place of new Set([...a.values.keys(), ...b.values.keys()])) {
      const [x, y] = [a, b].map((env) => this.#look(fn, env, place, false));
      if (x === y || (x.op !== 'mixed' && isEqual(x, y))) out.values.set(place, x);
      else {
        out.values.set(place, isList(x) || isList(y) ? mixed(x, y) : place.k === 'length' ? this.#shorter(x, y) : ANY);
      }
    }
    return out;
  }

  // `known` is what was there in the round before: a length that gets less in each round has no end.
  #shorter(known, now) {
    if (!isBound(known) || !isBound(now)) return ANY;
    const [x, y] = [countOf(known), countOf(now)];
    if (x.sym !== y.sym || (known.op === 'least' && y.k < x.k)) return ANY;
    return atLeast({ sym: x.sym, k: Math.min(x.k, y.k) });
  }

  // ---- Functions
  #calls(s, fn, env, key) {
    const all = this.#sites.get(s.fn) ?? new Map();
    this.#sites.set(s.fn, all);
    const site = { ...this.#found.get(s.fn)?.get(key), from: fn, env: env.copy() };
    all.set(key, site);
    // Nobody could get here in the round before, so what comes behind this call is not looked at yet.
    if (!site.syms) this.#news = true;
    const exit = this.#left.get(s.fn);
    if (!exit || !site.syms) return false;
    this.#leaves(site, exit, s.fn, env);
    return true;
  }
  #found = new Map(); // The sites of the round before
  #left = new Map(); // What held in it when functions went back
  // What the caller finds when a function is over.
  #leaves(site, exit, fn, env) {
    const highest = this.#highest.get(site.from);
    const isFar = (p) => p.k > (highest?.get(regionOf(p)) ?? -Infinity);
    const before = env.copy();
    const over = new Map(); // From where on it wrote over what the caller had
    const writesFrom = (p) => {
      const region = regionOf(p);
      for (const those of [over, env.beyond]) those.set(region, Math.min(p.k, those.get(region) ?? Infinity));
    };
    for (const [region, k] of exit.beyond) {
      const [list, sym] = fromJson(region);
      const p = this.#toCaller(this.#places.slot(list, sym, k), site);
      if (p) writesFrom(p);
    }
    for (const [place, value] of exit.values) {
      const p = this.#toCaller(place, site);
      // What the function found there and left alone is what it is.
      if (!p || (value.op === 'mixed' && value === exit.from.values.get(place))) continue;
      if (typeof p.k === 'number' && isFar(p)) {
        for (const list of listsIn(value)) this.#loses(list);
        this.#drops(p, env);
        writesFrom(p);
      } else env.values.set(p, this.#valueToCaller(value, site, before));
    }
    // What lies behind `beyond` and was written before the call was written over, unless the function says otherwise.
    for (const p of [...env.values.keys()]) {
      if (typeof p.k !== 'number' || p.k < (over.get(regionOf(p)) ?? Infinity)) continue;
      const inside = this.#toCallee(p, site, fn);
      if (!inside || !exit.values.has(inside)) this.#drops(p, env);
    }
  }
  #drops(place, env) {
    for (const list of listsIn(env.values.get(place) ?? ANY)) this.#loses(list);
    env.values.delete(place);
  }
  #loses(list) {
    if (this.#lost.has(list)) return;
    this.#lost.add(list);
    this.isOther = true;
  }
  #valueToCaller(value, site, before) {
    if (value.op === 'at' || (value.op === 'least' && value.sym)) {
      const from = site.syms.get(value.sym);
      if (!from) return ANY;
      return value.op === 'at' ? at(from.sym, from.k + value.k) : atLeast({ sym: from.sym, k: from.k + value.k });
    }
    if (value.op === 'list') {
      const list = this.#listToCaller(value.list, site);
      return list ? { op: 'list', list } : mixed(value);
    }
    if (value.op !== 'in') return value;
    const p = this.#toCaller(value.place, site);
    return p ? this.#look(site.from, before, p) : ANY;
  }
  #listToCaller(list, site) {
    if (list[0] === '#') return list;
    return list[0] === '^' ? site.lists.get(list) : undefined;
  }
  // The same place, as the caller calls it. Null for one that only the function has.
  #toCaller(place, site) {
    if (place.name !== undefined) return isOfHelper(place) ? null : place;
    const list = this.#listToCaller(place.list, site);
    if (!list) return null;
    if (isEntry(place)) {
      const key = this.#listToCaller(place.k.slice(KEY.length), site);
      return key ? this.#places.slot(list, '', KEY + key) : null;
    }
    if (typeof place.k !== 'number' || !place.sym) return this.#places.slot(list, '', place.k);
    const from = site.syms.get(place.sym);
    return from ? this.#places.slot(list, from.sym, from.k + place.k) : null;
  }
  #toCallee(place, site, fn) {
    if (place.name !== undefined) return isOfHelper(place) ? null : place;
    const list = [...site.lists].find(([, l]) => l === place.list)?.[0] ?? (place.list[0] === '#' ? place.list : null);
    if (!list) return null;
    if (isEntry(place)) {
      const key = [...site.lists].find(([, l]) => KEY + l === place.k)?.[0];
      return key ? this.#places.slot(list, '', KEY + key) : null;
    }
    if (typeof place.k !== 'number') return this.#places.slot(list, '', place.k);
    const sym = this.#uses.get(fn)?.get(list);
    if (sym === undefined) return null;
    if (!sym) return place.sym ? null : this.#places.slot(list, '', place.k);
    const from = site.syms.get(sym);
    return from && from.sym === place.sym ? this.#places.slot(list, sym, place.k - from.k) : null;
  }
  // What a function finds when it begins, from all places that call it.
  #entryOf(fn, sites) {
    const env = new Env();
    const syms = []; // { sym, all: where each caller has it, place }
    const lists = new Map(); // List -> what each caller calls it
    const seen = new Set();
    const todo = [];
    const valuesOf = (those) => sites.map((s, n) => (those[n] ? this.#look(s.from, s.env, those[n]) : ANY));
    const add = (place, those) => {
      if (seen.has(place)) return;
      seen.add(place);
      const values = valuesOf(those);
      const value = this.#common(fn, place, values, { syms, lists, todo });
      if (value.op !== 'in' || value.place !== place) env.values.set(place, value);
    };
    // Always in the same order, since the first one of several that move alike gives them its name.
    for (const name of this.written) {
      const p = this.#places.variable(name);
      if (!this.about.isShared(name) && !isOfHelper(p))
        add(
          p,
          sites.map(() => p),
        );
    }
    const all = sites
      .flatMap((s) => [...s.env.values.keys()])
      .concat([...(this.#asked.get(fn) ?? [])])
      .filter((p) => p.list?.[0] === '#' && typeof p.k !== 'number' && !isEntry(p));
    for (const p of inOrder(new Set(all)))
      add(
        p,
        sites.map(() => p),
      );
    // What lies in lists that the callers handed over.
    while (todo.length) {
      const list = todo.pop();
      const theirs = lists.get(list);
      const keys = sites.flatMap((s, n) =>
        [...s.env.values.keys()].filter((p) => p.list === theirs[n] && !p.sym && !isEntry(p)),
      );
      for (const k of new Set(keys.map((p) => p.k)))
        add(this.#places.slot(list, '', k), theirs.map((l) => this.#places.slot(l, '', k))); // prettier-ignore
      // What maps have for it.
      const maps = sites.flatMap((s, n) =>
        [...s.env.values.keys()].filter((p) => p.k === KEY + theirs[n] && p.list[0] === '#'),
      );
      for (const map of new Set(maps.map((p) => p.list)))
        add(this.#places.slot(map, '', KEY + list), theirs.map((l) => this.#places.slot(map, '', KEY + l))); // prettier-ignore
    }
    const mine = sites.map((_, n) => ({
      syms: new Map(syms.map(({ sym, all }) => [sym, all[n]])),
      lists: new Map([...lists].map(([list, theirs]) => [list, theirs[n]])),
    }));
    for (const [list, sym] of this.#uses.get(fn) ?? []) {
      const theirs = sites.map((s, n) => ({ list: this.#listToCaller(list, mine[n]), from: mine[n].syms.get(sym) }));
      if (sym && theirs.some(({ from }) => !from)) continue;
      // No caller knows a list that the function makes itself.
      const mineOf = (n, k) =>
        theirs[n].list &&
        this.#places.slot(theirs[n].list, sym ? theirs[n].from.sym : '', k + (sym ? theirs[n].from.k : 0));
      sites.forEach(
        (s, n) => theirs[n].list && s.from && this.#use(s.from, theirs[n].list, sym ? theirs[n].from.sym : ''),
      );
      const asked = [...(this.#asked.get(fn) ?? [])].filter(
        (p) => p.list === list && p.sym === sym && typeof p.k === 'number',
      );
      for (const p of asked.sort((a, b) => a.k - b.k))
        add(
          p,
          sites.map((_, n) => mineOf(n, p.k)),
        );
    }
    sites.forEach((s, n) =>
      Object.assign(s, { syms: new Map(syms.map((x) => [x.sym, x.all[n]])), lists: mine[n].lists }),
    );
    for (const { sym, all } of syms) {
      // A caller of which nothing is known yet says nothing: it is looked at again in the next round.
      const least = Math.min(...all.map((from) => (from.sym ? (this.#lowest.get(from.sym) ?? Infinity) : 0) + from.k));
      if (least === (this.#lowest.get(sym) ?? Infinity)) continue;
      this.#news = true;
      // In a function that calls itself from further down it gets less each time.
      this.#lowest.set(sym, this.round > ROUNDS / 2 ? -Infinity : least);
    }
    this.#holders.set(fn, new Map(syms.map((x) => [x.sym, x.place])));
    return env;
  }
  // What a place holds when a function begins, from what all callers have there.
  //
  // At first only one place is known that calls it, and then everything has one value. When another one says otherwise,
  // all that was worked out with the first value is wrong. So what was learned is kept, and all begins again with it: a
  // number is the same each time, or moves as another one does, or is anything.
  #common(fn, place, values, { syms, lists, todo }) {
    const key = `${fn} ${place.key}`;
    const known = this.#kinds.get(key) ?? { kind: 'same', apart: new Set() };
    const learn = (kind, leader) => {
      this.#kinds.set(key, { ...known, kind, leader });
      this.isOther = true;
    };
    if (known.kind === 'mixed') return mixed(...values, { op: 'mixed', lists: known.lists });
    const mix = () => {
      const value = mixed(...values);
      this.#kinds.set(key, { ...known, kind: 'mixed', lists: value.lists });
      this.isOther = true;
      return value;
    };
    if (values.some(isList)) {
      const [first] = values.filter((v) => v.op === 'list');
      if (values.some((v) => v.op !== 'list')) return mix();
      const isSame = first.list[0] === '#' && values.every((v) => v.list === first.list);
      if (known.kind === 'same' && isSame) return first;
      if (known.kind !== 'handed') learn('handed');
      const theirs = values.map((v) => v.list);
      const other = [...lists].find(([, all]) => all.every((l, n) => l === theirs[n]));
      if (other) return { op: 'list', list: other[0] };
      // Two names for what is one list for one of the callers.
      if ([...lists.values()].some((all) => all.some((l, n) => l === theirs[n]))) return mix();
      const list = `^${key}`;
      if (list.length > 2000) throw new GivenUp();
      if (this.open.has(list)) throw new IsOpen(theirs.find((l) => !this.open.has(l)) ?? list);
      lists.set(list, theirs);
      todo.push(list);
      return { op: 'list', list };
    }
    const anything = { op: 'in', place };
    if (known.kind === 'any') return anything;
    if (known.kind === 'least' || (values.some((v) => v.op === 'least') && values.every(isBound))) {
      if (known.kind !== 'least') learn('least');
      const all = values.map(countOf);
      const from = [...syms, { sym: '', all: values.map(() => ({ sym: '', k: 0 })) }].find((s) =>
        all.every((x, n) => x.sym === s.all[n].sym),
      );
      if (values.every(isBound) && from)
        return atLeast({ sym: from.sym, k: Math.min(...all.map((x, n) => x.k - from.all[n].k)) });
      learn('any');
      return anything;
    }
    if (!values.every(isAt)) {
      const [v] = values;
      if (known.kind === 'same' && v.op === 'num' && values.every((x) => isEqual(x, v))) return v;
      // Also what nobody wrote yet: the same as before.
      if (known.kind !== 'same' || values.some((x) => x.op === 'num' || x.op === 'at')) learn('any');
      return anything;
    }
    const all = values.map(countOf);
    if (known.kind === 'same') {
      if (all.every(({ sym, k }) => !sym && Object.is(k, all[0].k))) return values[0];
      learn('moves');
    }
    // One that is always as far from another one is counted from that.
    const { leader, apart } = known;
    for (const s of syms) {
      if ((leader && s.sym !== leader) || apart.has(s.sym)) continue;
      const by = all[0].k - s.all[0].k;
      if (all.every((x, n) => x.sym === s.all[n].sym && Object.is(s.all[n].k + by, x.k))) {
        if (!leader) learn('moves', s.sym);
        return at(s.sym, by);
      }
      apart.add(s.sym);
    }
    if (leader !== key) learn('moves', key);
    syms.push({ sym: key, all, place });
    return at(key, 0);
  }

  // ---- All together
  #flow(fn) {
    const blocks = new Map(this.bodies.get(fn).map((b) => [b.id, b]));
    const from = fn === 'main' ? this.entry : fn;
    const before = new Map([[from, this.#entries.get(fn) ?? new Env()]]);
    const visits = new Map();
    const left = [from];
    before.goes = new Map(); // Block -> where it went on -> the copy of the block there
    while (left.length) {
      const id = left.shift();
      const b = blocks.get(id.split('~')[0]);
      if (!b) throw new GivenUp();
      const count = (visits.get(id) ?? 0) + 1;
      visits.set(id, count);
      if (count > MOST_VISITS) throw new GivenUp();
      const env = before.get(id).copy();
      if (!b.body.every((s, n) => this.#tried(s, fn, env, { body: b.body, n, id }))) continue;
      const goes = [];
      this.#ending(b.end, fn, env, goes);
      before.goes.set(id, new Map());
      for (const [to, now] of goes) {
        const go = this.#copyOf(to, now, fn, before);
        before.goes.get(id).set(to, go);
        const known = before.get(go);
        const both = this.#joined(known, now, fn);
        if (known && this.#isSame(known, both, fn)) continue;
        before.set(go, both);
        if (!left.includes(go)) left.push(go);
      }
    }
    return before;
  }
  // A loop inside of one instruction, such as one that makes room for a frame, runs as often as its numbers say. So
  // each round of it is a block of its own, as long as something else is known in each of them.
  #copyOf(id, now, fn, before) {
    const key = `${fn} ${id}`;
    if (!id.includes('@') || this.#loops.has(key)) return id;
    for (let n = 0; n < MOST_ROUNDS; n++) {
      const copy = n ? `${id}~${n}` : id;
      if (!before.has(copy) || this.#isAlike(before.get(copy), now, fn, key)) return copy;
    }
    this.#loops.add(key);
    this.isOther = true;
    return id;
  }
  // `block`: which one these are copies of. What told two of them apart, such as a counter, mostly tells the next two
  // apart as well, so it is looked at first.
  #isAlike(a, b, fn, block) {
    const isApart = (p) => {
      const [x, y] = [a, b].map((env) => this.#look(fn, env, p, false));
      return !isEqual(x, y) && (isAt(x) || isAt(y));
    };
    const last = this.#telling.get(block);
    if (last && isApart(last)) return false;
    for (const { values } of [a, b]) {
      for (const p of values.keys()) {
        if (!isApart(p)) continue;
        this.#telling.set(block, p);
        return false;
      }
    }
    return true;
  }
  #isSame(a, b, fn) {
    if (!a || !b) return a === b;
    if (a.beyond.size !== b.beyond.size || [...a.beyond].some(([r, k]) => b.beyond.get(r) !== k)) return false;
    return [...new Set([...a.values.keys(), ...b.values.keys()])].every((p) =>
      isEqual(this.#look(fn, a, p, false), this.#look(fn, b, p, false)),
    );
  }
  #settle() {
    for (let n = 0; n < MOST_BEGINNINGS; n++) {
      for (const those of [
        this.#entries,
        this.#exits,
        this.#sites,
        this.#uses,
        this.#highest,
        this.#lowest,
        this.#holders,
      ])
        those.clear();
      this.isKnown = false;
      this.#wasAsked = new Map([...this.#asked].map(([fn, places]) => [fn, new Set(places)]));
      if (this.#settled()) return;
    }
    throw new GivenUp();
  }
  // False if something was learned that nothing was worked out with so far.
  #settled() {
    for (this.round = 0; this.round < ROUNDS; this.round++) {
      this.#news = false;
      this.isOther = false;
      [this.#found, this.#left] = [this.#sites, this.#exits];
      [this.#sites, this.#exits, this.flows] = [new Map(), new Map(), new Map()];
      const todo = ['main'];
      try {
        for (const fn of todo) {
          this.flows.set(fn, this.#flow(fn));
          if (this.#exits.has(fn)) this.#exits.get(fn).from = this.#entries.get(fn);
          for (const next of this.#sites.keys()) if (!todo.includes(next) && this.#entries.has(next)) todo.push(next);
        }
      } catch (e) {
        if (!this.#toOpen.size || !isExpected(e)) throw e; // It can come from what is not known since then
      }
      if (this.#toOpen.size) throw new IsOpen(...this.#toOpen);
      let isMore = false;
      for (const [fn, sites] of this.#sites) {
        const env = this.#entryOf(fn, [...sites.values()]);
        if (!this.#entries.has(fn) || !this.#isSame(this.#entries.get(fn), env, fn)) isMore = true;
        this.#entries.set(fn, env);
      }
      if (this.isOther) return false;
      for (const fn of todo) if (!this.#isSame(this.#left.get(fn), this.#exits.get(fn), fn)) isMore = true;
      if (isMore || this.#news) continue;
      if (this.isKnown) return true;
      this.isKnown = true;
    }
    throw new GivenUp();
  }

  // ---- The code
  opened() {
    this.#settle();
    this.own = new Set();
    this.begins = new Map();
    const made = new Map([...this.flows].map(([fn, before]) => [fn, this.#rewrite(fn, before)]));
    if (!this.gained) return null;
    const about = this.#interfaces(made);
    const bodies = new Map();
    for (const [fn, blocks] of made)
      bodies.set(
        fn,
        blocks.map((b) => this.#written(b, fn, about)),
      );
    const takes = new Map(
      [...about]
        .filter(([fn]) => fn !== 'main')
        .map(([fn, { takes }]) => [fn, [...takes].map((p) => this.#local(p, fn))]),
    );
    return {
      bodies,
      takes,
      own: this.own,
      begins: this.begins,
      taken: [...new Set([...this.taken].map(([p, isSaid]) => this.#says(p, isSaid)))],
      addresses: [...this.taken.keys()].filter((p) => this.addresses.has(p.key)),
    };
  }
  #says(place, isSaid) {
    if (isSaid && place.list)
      return `${text(this.roots.get(place.list) ?? ['var', 'a list'])} holding what the code put there`;
    const f = this.#local(place, 'main');
    const { op, v } = this.#start(place, true);
    return `${text(this.begins.get(f[1]) ?? f)} being ${op === 'num' ? v : 'the same list'} when it begins`;
  }
  // How a function calls a place.
  #local(place, fn) {
    const isMain = fn === 'main' || !this.#isMoving(place);
    if (place.name !== undefined) return ['var', isMain || isOfHelper(place) ? place.name : `${fn} ${place.name}`];
    const root = isMain && !place.sym && place.list[0] === '#' ? this.roots.get(place.list) : null;
    if (!root) return ['var', `${fn} ${place.key}`];
    const cell = ['cell', root, num(place.k)];
    if (typeof place.k === 'number' && this.fixedRoots.has(place.list)) {
      this.own.add(str(root));
      return cell;
    }
    this.begins.set(`main ${place.key}`, cell);
    return ['var', `main ${place.key}`];
  }
  #isMoving(place) {
    if (place.name !== undefined) return this.written.has(place.name);
    return place.list[0] !== '#' || this.isWritten.has(place.list);
  }
  // Blocks whose formulas name places: { id, pc, body: [{ s, f, to, site }], end }.
  #rewrite(fn, before) {
    const out = [];
    const blocks = new Map(this.bodies.get(fn).map((b) => [b.id, b]));
    const todo = new Set([fn === 'main' ? this.entry : fn]);
    for (const id of todo) {
      const b = blocks.get(id.split('~')[0]);
      const env = before.get(id).copy();
      const body = [];
      let isOver = false;
      for (const [n, s] of b.body.entries()) {
        const f = s.fn === undefined ? this.#formula(s.f, fn, env) : null;
        const value = s.fn === undefined && s.f[0] !== 'fresh' ? this.value(s.f, fn, env) : ANY;
        const target = s.to[0] === 'unused' || s.fn !== undefined ? null : this.placeOf(s.to, fn, env);
        const to = target ? ['place', target] : this.#target(s.to, fn, env);
        const list = `@${fn} ${id} ${n}`;
        const isKeptBack = madeBy(s.f) && !this.open.has(list);
        const put = value.op === 'list' && s.f[0] === 'call' && s.f[1] === 'set' ? this.#putInMap(s, fn, env) : null;
        if (!this.#through(s, fn, env, { body: b.body, n, id })) {
          body.push({ s, call: this.#sites.get(s.fn).get(`${fn} ${id} ${n}`), to: null, f: null });
          isOver = true;
          break;
        }
        if (s.fn !== undefined)
          body.push({ s, call: this.#sites.get(s.fn).get(`${fn} ${id} ${n}`), after: env.copy(), to: null, f: null });
        else if (isKeptBack) body.push({ s, made: list, to: null, f: null });
        else if (put) body.push(put);
        // Where a list lies is known, so nothing has to be put anywhere.
        else if (value.op !== 'list') body.push({ s, f, to });
      }
      const longer = isOver ? null : this.#longerIn(b, fn, env);
      if (longer) body.push(longer);
      const end = isOver ? { stop: 'the function never came back' } : this.#end(b.end, fn, env, before.goes.get(id));
      for (const { go } of endsOf(end)) if (go !== undefined) todo.add(go);
      out.push({ id, pc: b.pc, body, end });
    }
    return out;
  }
  // `map.set(frame, 5)`: the entry is a variable.
  #putInMap(s, fn, env) {
    const [, , map, key, f] = s.f;
    if (this.value(f, fn, env).op === 'list') return null;
    const place = this.#entryOfMap(map, key, fn, env);
    return { s: { ...s, kept: false }, f: this.#formula(f, fn, env), to: ['place', place] };
  }
  // A loop that made a list longer is not there any more, so its length is set in its place. Mostly nobody asks for it.
  #longerIn({ pc, end }, fn, env) {
    const { place } = this.#roomOf(end, fn, env) ?? {};
    if (!place) return null;
    const isShort = this.#truth(this.value(end.test, fn, env));
    if (isShort === false) return null;
    const limit = this.#formula(end.test[2], fn, env);
    const f = isShort ? limit : ['?', this.#formula(end.test, fn, env), limit, ['place', place]];
    return { s: { pc, pcs: end.pcs ?? [pc] }, f, to: ['place', place] };
  }
  #end(end, fn, env, goes) {
    if (end.test) {
      const asked = this.#goesYes(end, fn, env);
      if (asked !== undefined) return this.#end(asked ? end.yes : end.no, fn, env, goes);
      return {
        ...end,
        test: this.#formula(end.test, fn, env),
        yes: this.#end(end.yes, fn, env, goes),
        no: this.#end(end.no, fn, env, goes),
      };
    }
    if (end.go !== undefined) return { ...end, go: goes.get(end.go) };
    return end.returns ? { ...end, returns: this.#formula(end.returns, fn, env) } : end;
  }
  #target(to, fn, env) {
    return to[0] === 'cell' ? [to[0], ...to.slice(1).map((f) => this.#formula(f, fn, env))] : to;
  }
  #formula(f, fn, env) {
    if (!Array.isArray(f) || f[0] === 'num' || f[0] === 'object') return f;
    const isPlace = f[0] === 'var' || f[0] === 'cell';
    if (isPlace || CALC[f[0]] || SAYS_HOW_IT_IS.has(f[0])) {
      const value = this.value(f, fn, env);
      if (value.op === 'num') return num(value.v);
      // Without an answer it would ask a variable for a list that is not put there any more.
      const asked = isPlace ? [] : f.slice(1).map((a) => this.value(a, fn, env)).filter(({ op }) => op === 'list'); // prettier-ignore
      if (asked.length) throw new IsOpen(...asked.map(({ list }) => list));
    }
    if (f[0] === 'call' && f[1] === 'get' && this.#isMap(f, fn, env)) {
      const value = this.value(f, fn, env);
      const place = this.#entryOfMap(f[2], f[3], fn, env);
      return value.op === 'num' || !place ? num(value.v) : ['place', place];
    }
    const passed = this.#passed(f, fn, env);
    if (passed) return ['invoke', ...passed.map((g) => this.#formula(g, fn, env))];
    const place = isPlace ? this.placeOf(f, fn, env) : null;
    if (place) {
      if (place.sym) this.gained = true;
      else if (f[0] === 'cell' && !isNum(f[2]) && f[2][0] !== 'num') this.gained = true;
      return ['place', place];
    }
    return [f[0], ...f.slice(1).map((a) => (Array.isArray(a) ? this.#formula(a, fn, env) : a))];
  }
  // Which places a function takes and gives: Map function -> { takes, gives }.
  #interfaces(made) {
    const about = new Map(
      [...made.keys()].map((fn) => [fn, { takes: new Set(), gives: new Set(), wanted: new Set() }]),
    );
    const sizeOf = () => [...about.values()].reduce((sum, a) => sum + a.takes.size + a.gives.size + a.wanted.size, 0);
    for (let before = -1; before !== sizeOf();) {
      before = sizeOf();
      for (const [fn, blocks] of made) {
        this.#live(fn, blocks, about);
        if (fn !== 'main' && about.get(fn).takes.size > MOST_TAKEN) throw new GivenUp();
      }
    }
    return about;
  }
  #live(fn, blocks, about) {
    const live = new Map(blocks.map((b) => [b.id, new Set()]));
    const reading = (f, out) => {
      for (const p of placesIn(f)) if (this.#isMoving(p) || fn === 'main') out.add(p);
    };
    const mine = about.get(fn);
    const after = (end) => {
      const out = new Set();
      if (end.test) {
        for (const p of [...after(end.yes), ...after(end.no)]) out.add(p);
        reading(end.test, out);
      } else if (end.back) for (const p of mine.gives) out.add(p);
      else if (end.go !== undefined) for (const p of live.get(end.go) ?? []) out.add(p);
      if (end.returns) reading(end.returns, out);
      return out;
    };
    for (let isOther = true; isOther;) {
      isOther = false;
      for (const b of [...blocks].reverse()) {
        const out = after(b.end);
        for (const x of [...b.body].reverse()) {
          if (x.call) this.#liveCall(x, about, out);
          else if (x.made) {
            // Its entries are variables, and in the next round of a loop they still hold what the last one left.
            x.unset = [...out].filter((p) => p.list === x.made);
            for (const p of x.unset) out.delete(p);
          } else {
            // What only leads to something that nobody reads is not read either, such as the height of a stack.
            x.isUseless = x.to[0] === 'place' && !out.has(x.to[1]) && !x.s.kept && !x.s.flag;
            if (x.isUseless) continue;
            if (x.to[0] === 'place') out.delete(x.to[1]);
            else reading(x.to, out);
            if (x.s.flag) out.delete(this.#places.variable(x.s.flag[1]));
            reading(x.f, out);
          }
        }
        if (out.size === live.get(b.id).size) continue;
        live.set(b.id, out);
        isOther = true;
      }
    }
    for (const p of live.get(fn === 'main' ? this.entry : fn)) mine.takes.add(p);
  }
  // Before a call: what is read after it and what the function does not change, and what it takes.
  #liveCall(x, about, out) {
    const { call: site, s } = x;
    const callee = about.get(s.fn);
    const exit = this.#exits.get(s.fn);
    x.gets = [];
    if (exit) {
      const before = [...out];
      out.clear();
      for (const p of before) {
        const inside = this.#toCallee(p, site, s.fn);
        const given = inside ? this.#look(s.fn, exit, inside) : null;
        if (!inside || !this.#mayWrite(s.fn, inside)) out.add(p);
        else if (given.op === 'in' && given.place === inside) out.add(p);
        else if (given.op === 'in' && this.#toCaller(given.place, site)) {
          const from = this.#toCaller(given.place, site);
          x.gets.push({ to: p, from });
          out.add(from);
        } else if (given.op === 'num') x.gets.push({ to: p, number: given.v });
        else if (given.op === 'at') {
          const { place } = this.#holderOf(given.sym, s.fn);
          const from = this.#toCaller(place, site);
          x.gets.push({ to: p, from, by: given.k });
          out.add(from);
        } else {
          x.gets.push({ to: p, result: inside });
          callee.gives.add(inside);
        }
      }
    }
    for (const p of callee.takes) {
      const from = this.#toCaller(p, site);
      if (!from) throw new GivenUp();
      out.add(from);
    }
  }
  #holderOf(sym, fn) {
    const place = this.#holders.get(fn)?.get(sym);
    if (!place) throw new GivenUp();
    return { place };
  }
  // Whether something else can be in a place when a function, with all that it calls, is over.
  #mayWrite(fn, place) {
    const exit = this.#exits.get(fn);
    if (!exit.values.has(place))
      return place.list !== undefined && place.k >= (exit.beyond.get(regionOf(place)) ?? Infinity);
    const [before, after] = [exit.from.values.get(place), exit.values.get(place)];
    return before !== after && (after.op === 'mixed' || !isEqual(before ?? { op: 'in', place }, after));
  }

  // Statements again: a call says what it hands over and what it gets.
  #written({ id, pc, body, end }, fn, about) {
    const show = (f) => fold(withNames(f, (p) => this.#local(p, fn)));
    const { gives } = about.get(fn);
    const ending = (e) => {
      if (e.test) return { ...e, test: show(e.test), yes: ending(e.yes), no: ending(e.no) };
      if (e.back && gives.size === 1) return { returns: this.#local([...gives][0], fn), pcs: [pc] };
      if (e.back && gives.size) return { returns: ['list', ...[...gives].map((p) => this.#local(p, fn))], pcs: [pc] };
      if (e.back) return { returns: num(undefined), pcs: [pc], isNothing: true };
      return e.returns ? { ...e, returns: show(e.returns) } : e;
    };
    const statements = body.flatMap((x) => {
      if (x.isUseless) return [];
      if (x.made)
        return x.unset.map((p) => ({ ...x.s, to: this.#local(p, fn), f: num(this.#unset(p).v), kept: false }));
      if (!x.call) return [{ ...x.s, f: show(x.f), to: show(x.to) }];
      return this.#callOf(x, fn, about.get(x.s.fn));
    });
    return { id, pc, body: statements, end: ending(end) };
  }
  #callOf({ s, call: site, gets = [] }, fn, { takes, gives }) {
    const mine = (p) => this.#local(p, fn);
    const { helper, nameOf } = this.about;
    const { fn: callee, ...plain } = s;
    const args = [...takes].map((p) => mine(this.#toCaller(p, site)));
    const f = ['invoke', ['guest', nameOf(callee)], num(undefined), ...args];
    // What a place gets that is known without the function is kept aside before it runs.
    const known = gets.filter((g) => !g.result).map((g) => ({ ...g, name: helper() }));
    const before = known.map(({ from, by, number, name }) => {
      const value = from ? (by ? ['+', mine(from), num(by)] : mine(from)) : num(number);
      return { ...plain, to: name, f: value, kept: false };
    });
    const after = known.map(({ to, name }) => ({ ...plain, to: mine(to), f: name, kept: false }));
    const all = [...gives];
    const results = gets.filter((g) => g.result);
    if (all.length === 1) {
      const to = results.length ? mine(results[0].to) : ['unused'];
      return [...before, { ...plain, to, f, kept: true }, ...after];
    }
    if (!results.length) return [...before, { ...plain, to: ['unused'], f, kept: true }, ...after];
    const list = helper();
    const parts = results.map(({ to, result }) => ({
      ...plain,
      to: mine(to),
      f: ['cell', list, num(all.indexOf(result))],
      kept: false,
    }));
    return [...before, { ...plain, to: list, f, kept: true }, ...parts, ...after];
  }
}
const placesIn = (f) => {
  if (f[0] === 'place') return [f[1]];
  return f.slice(1).flatMap((a) => (Array.isArray(a) ? placesIn(a) : []));
};
// Names for places, everywhere in a formula.
function withNames(f, make) {
  if (f[0] === 'place') return make(f[1]);
  return [f[0], ...f.slice(1).map((a) => (Array.isArray(a) ? withNames(a, make) : a))];
}
