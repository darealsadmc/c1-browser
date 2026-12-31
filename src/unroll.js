// Loops inside a handler that only the program decides, such as one that reads a text byte by byte: at one address
// they always run the same way, so their steps are done here and what is left is what the instruction does.
//
// Others depend on what the program holds as well, such as a search for a variable from scope to scope. Of these there
// is one way for each path that was recorded, with the questions it answered on the path as its conditions.
import { Buffers } from './buffers.js';
import { fold, isNum, num } from './flow.js';
import { change, sizeOf, UNKNOWN, walk } from './formula.js';
import { isEntry } from './operands.js';
import { Ref } from './shadow.js';

const str = JSON.stringify;
const MOST = 20000;
const PATHS = 8; // Recorded at one address
const ROUNDS = 32; // Of a loop that depends on what the program holds
const LARGEST = 50_000; // Parts of a formula. Each round can double it, and nobody reads one of this size
export const SAME_PLACE = 'asks if two places are the same';
const LOOKS = new Set(['in', 'hasOwn', 'hasOwnProperty']);
class CannotUnroll extends Error {}

// { ways } of the instruction at one address without its loops, and { ways, known } if some stay, see firstRounds().
// null if nothing can be done.
// `key`: text of the places of a key that moves on at each read -> what they held before the instruction.
// `blocks`: beginning of a loop -> its ways. `lasting`: variables that outlive an instruction. `paths`: the lists of
// ways that were recorded here, one behind the other.
const isMaking = (f) => f?.[0] === 'new' || f?.[0] === 'fresh' || (f?.[0] === 'call' && f[1] === 'Array');
const COUNTS = new Set(['-', '*', '%', '&', '|', '^', '<<', '>>', '>>>', 'neg', '~']);
const isCount = (f) =>
  (f[0] === 'num' && typeof f[1] === 'number') ||
  (f[0] === 'cell' && f[2][1] === 'length') ||
  (f[0] === '+' ? isCount(f[1]) && isCount(f[2]) : COUNTS.has(f[0]));
// `new Array(3)`: with one number it says how long the list is, with anything else what is in it. Of `[1, 2]` the
// entries are written one by one.
function lengthMade(f) {
  if (f[0] === 'fresh' && f[1] === 'array') return 0;
  const isList = f[0] === 'new' && f[1][0] === 'global' && f[1][1] === 'Array';
  const [length, ...others] = isList ? f.slice(2) : [];
  return length?.[0] === 'num' && !others.length && length[1] >>> 0 === length[1] ? length[1] : null;
}
// Whether a key can be no name of a function that every list has, such as 'push'. With a number behind it, it is a
// number or a text that ends with one.
const isEntryKey = (f) =>
  (f[0] === 'num' && typeof f[1] === 'number') || (f[0] === '+' && f[2][0] === 'num' && typeof f[2][1] === 'number');
const mentions = (f, g) => [...walk(f)].some((x) => str(x) === str(g));
// Whether a call gets an object itself, and not only something that lies in it.
function isGiven(f, object) {
  if (str(f) === str(object)) return true;
  return f.some((g, n) => Array.isArray(g) && !(f[0] === 'cell' && n === 1) && isGiven(g, object));
}
/** Of a write that another one follows: a call between them saw it only if it has the object from elsewhere. */
export const PERHAPS = 'perhaps';
// A read that failed, `null[x]`, is a step and looks at nothing.
const runsNothing = ({ f, isTried }) => !!isTried && /^(cell|global)$/.test(f[0]);
/** Whether one of these calls can look into a list: it was given it, or not only the interpreter has it. */
export function isLookedAt(list, calls, tables) {
  // What makes a list reads another one only if it is given it, `[...list]`.
  if (calls.some(({ f }) => isGiven(f, list) || (f[0] === 'cell' && str(f[1]) === str(list)))) return true;
  return calls.some((c) => !isMaking(c.f) && !runsNothing(c)) && !tables.isKept(list);
}
const YES_OR_NO = new Set(['===', '!==', '==', '!=', '<', '<=', '>', '>=', '!']);
const isYesOrNo = (f) => YES_OR_NO.has(f[0]) || (f[0] === 'num' && typeof f[1] === 'boolean');
const isName = (f) => f[0] === 'num' && typeof f[1] === 'string';
const offsetOf = (f) => (f[0] === '+' && f[2][0] === 'num' ? [str(f[1]), f[2][1]] : [str(f), 0]);
// Whether a key names an entry that is found from the end of its list, `list[list.length - 1]`.
const isBeforeEnd = (key, length) => {
  const [base, k] = offsetOf(key);
  return base === str(length) && k < 0;
};
// The length of a list, by what is known of it, behind a write to an entry of it.
function longerBy(length, key) {
  if (isYesOrNo(key)) throw new CannotUnroll(); // `list[true]` is a name and no entry
  const from = (f) => (isNum(f) ? ['', f[1]] : offsetOf(f));
  const ends = length[0] === 'call' && length[1] === 'max' ? length.slice(3) : [length];
  const after = fold(['+', key, num(1)]);
  const [base, at] = from(after);
  const same = ends.findIndex((f) => from(f)[0] === base); // Each round of a loop can write there
  if (same < 0) ends.push(after);
  else if (at > from(ends[same])[1]) ends[same] = after;
  else return length;
  return ends.length > 1 ? ['call', 'max', num(undefined), ...ends] : ends[0];
}
// Whether two keys of one object never name the same place.
function isOtherKey(a, b) {
  if (a[0] === 'num' && b[0] === 'num') return String(a[1]) !== String(b[1]);
  if ((isName(a) && isCount(b)) || (isName(b) && isCount(a))) return true;
  const [[base, x], [other, y]] = [offsetOf(a), offsetOf(b)];
  return base === other && x !== y && isCount(a) && isCount(b);
}

// Two names that the code spells out differ in every object. The length of a list follows from its entries.
const areOtherNames = (a, b) => isName(a) && isName(b) && a[1] !== b[1] && a[1] !== 'length' && b[1] !== 'length';

export function unroll(n, blocks, lasting, tables) {
  if (!n.ways.some((w) => typeof w.ends === 'string')) return null;
  if (n.ways.some((w) => !w.proven)) return null;
  const ways = orNull(() => decided(n, blocks, lasting, tables));
  if (ways) return { ways };
  const first = orNull(() => firstRounds(n, blocks, tables));
  // A loop that stays is good for every input, the paths of a recording only for the rounds that it had.
  if (first?.isWhole) return first;
  // How often one goes round that asks what a call gave, such as next(), is for the input to say.
  if (asksCalls(n, blocks)) return first;
  const paths = orNull(() => recorded(n, lasting, tables));
  return paths ? { ways: paths } : first;
}
// Whether a round of a loop asks for something that a call in it gave.
function asksCalls(n, blocks) {
  const left = n.ways.map((w) => w.ends);
  const seen = new Set();
  while (left.length) {
    const at = left.pop();
    if (typeof at !== 'string' || seen.has(at)) continue;
    seen.add(at);
    const ways = blocks.get(at) ?? [];
    if (ways.some((w) => w.conditions.some(([f]) => [...walk(f)].some(([op]) => op === 'result')))) return true;
    left.push(...ways.map((w) => w.ends));
  }
  return false;
}
function orNull(make) {
  try {
    return make();
  } catch (e) {
    if (e instanceof CannotUnroll) return null;
    throw e;
  }
}
// The program alone decides.
function decided(n, blocks, lasting, tables) {
  const out = [];

  for (const way of n.ways) {
    const run = new Run(n, tables);
    if (!run.goes(way)) continue;
    let now = way;
    run.does(now);
    for (let n = 0; typeof now.ends === 'string'; n++) {
      if (n > MOST) throw new CannotUnroll();
      // Two of them fit if one depends on more than the program and both answers were recorded.
      const fits = (blocks.get(now.ends) ?? []).filter((w) => run.goes(w));
      if (fits.length !== 1 || !fits[0].proven) throw new CannotUnroll();
      [now] = fits;
      run.does(now);
    }
    out.push(run.result(way, now, lasting));
  }
  return out;
}
// The rounds that the program alone decides are done here, such as reading the operands of a call. The loops behind
// them stay: { ways, known: Map block -> Map formula -> number }, which says what each of them finds at this address
// however it is reached: where in the program it goes on reading, and the variables that nothing changes.
function firstRounds(n, blocks, tables) {
  const known = new Map();
  const left = [];
  let isShorter = false;
  const reach = (at, now) => {
    const before = known.get(at);
    const kept = new Map([...(before ?? now)].filter(([f, v]) => now.has(f) && Object.is(now.get(f), v)));
    if (before?.size === kept.size) return;
    known.set(at, kept);
    left.push(at);
  };
  const ways = n.ways.flatMap((way) => {
    const run = new Run(n, tables);
    if (!run.goes(way)) return [];
    let now = way;
    run.does(now);
    for (let k = 0; typeof now.ends === 'string'; k++) {
      if (k > MOST) throw new CannotUnroll();
      const next = (blocks.get(now.ends) ?? []).filter((w) => run.goes(w));
      if (next.length !== 1 || !next[0].proven) break;
      [now] = next;
      run.does(now);
      isShorter = true;
    }
    if (typeof now.ends === 'string') reach(now.ends, run.numbers());
    return [run.result(way, now, { has: () => true })];
  });
  while (left.length) {
    const at = left.pop();
    for (const way of blocks.get(at) ?? [])
      if (typeof way.ends === 'string') reach(way.ends, after(way, known.get(at)));
  }
  const isKnown = ([at, now]) =>
    blocks.get(at)?.every((w) => w.proven && (now.has(HERE) || !formulasOf(w).some(isPositioned)));
  return { ways, known: known, isWhole: isShorter && [...known].every(isKnown) };
}
/** Fills in what a block of a loop finds at one address. */
export const withKnown = (f, { known, bytes }) =>
  change(f, (g) => {
    if (g[0] === 'var') return known.has(str(g)) ? num(known.get(str(g))) : g;
    if ((g[0] !== 'here' && g[0] !== 'at') || !known.has(HERE)) return g;
    const address = known.get(HERE) + g[1];
    if (g[0] === 'here') return num(address);
    const v = bytes.get(address);
    return v === undefined || v === UNKNOWN || v instanceof Ref ? g : num(v);
  });
const HERE = 'here';
// What is known when a block is through, by what was known before.
function after(way, before) {
  const now = new Map(before);
  now.delete(HERE);
  if (way.here?.[0] === 'here' && before.has(HERE)) now.set(HERE, before.get(HERE) + way.here[1]);
  for (const { target, place, f } of way.effects) {
    if (target) continue;
    const key = str(['var', place]);
    const [op, v] = fold(change(f, (g) => (g[0] === 'var' && before.has(str(g)) ? num(before.get(str(g))) : g)));
    if (op === 'num') now.set(key, v);
    else now.delete(key);
  }
  return now;
}
const formulasOf = (w) => [
  ...w.conditions.map(([f]) => f),
  ...w.effects.flatMap((e) => [e.f, ...(e.target ?? [])]),
  ...w.calls.map((c) => c.f),
  ...[w.next, w.ends?.returns].filter(Boolean),
];
const isPositioned = (f) => [...walk(f)].some(([op]) => op === 'here' || op === 'at');
function recorded(n, lasting, tables) {
  const paths = [...(n.paths?.values() ?? [])];
  if (!paths.length || paths.length > PATHS) return null;
  return paths.map((path) => {
    if (path.length > ROUNDS || path.some((w) => !w?.proven)) throw new CannotUnroll();
    const run = new Run(n, tables);
    run.asks = true;
    for (const way of path) {
      if (!run.goes(way)) throw new CannotUnroll();
      run.does(way);
    }
    return { ...run.result(path[0], path.at(-1), lasting), wasRecorded: true };
  });
}

class Run {
  #writes = new Map(); // Text of a place -> { place, target, f }, the last write last
  #lengths = new Map(); // Text of a list whose length was written -> how long it is now
  #seen = []; // Writes that a call can have seen, and that were written over behind it
  #calls = [];
  #going = []; // The calls of the round that is worked out now
  #ahead = []; // What it writes
  #cuts = []; // Writes of the length of a list, each one
  #buffers = new Buffers();
  #turn = 0; // Of the next write
  #unsaid = []; // Places in lists of its own that were read, and only the list itself says what was there
  #isDoing = false;
  #conditions = [];
  #apart = new Map(); // Two keys that were not the same -> the question that asks for it
  #end = null;
  constructor({ pc, opcode, bytes, key, operands, isCaught }, tables) {
    this.at = { pc, opcode, bytes, key, operands, tables };
    this.here = undefined;
    this.kept = null; // The formula for it, if it lay in memory
    this.isCaught = isCaught;
  }
  #byte(address) {
    const v = this.at.bytes.get(address);
    return v === undefined || v === UNKNOWN || v instanceof Ref ? null : num(v);
  }
  #entry(f) {
    const v = this.at.operands.get(str(f));
    return v === undefined || v === UNKNOWN || v instanceof Ref ? null : num(v);
  }
  #key(place) {
    const v = this.at.key?.get(place);
    return v === undefined || v === UNKNOWN ? null : num(v);
  }
  #fill(f, calls = this.#calls.length) {
    const { pc, opcode } = this.at;
    const filled = fold(
      change(f, (g) => {
        const [op, a] = g;
        if (op === 'pc') return num(pc + a);
        if (op === 'opcode') return num(opcode);
        if (op === 'op') return this.#byte(pc + a) ?? g;
        if (op === 'here' || op === 'at') {
          if (this.kept && op === 'here') return a ? ['+', this.kept, num(a)] : this.kept;
          if (this.here === undefined) throw new CannotUnroll();
          return op === 'here' ? num(this.here + a) : (this.#byte(this.here + a) ?? g);
        }
        if (op === 'result' || op === 'threw') return [op, a + calls];
        if (op === 'var') return this.#writes.get(str(g))?.f ?? this.#key(str(g)) ?? g;
        if (LOOKS.has(op) || (op === 'call' && LOOKS.has(a))) this.#isUntouched(g);
        if (op !== 'cell') return g;
        if (isEntry(g)) return this.#entry(g) ?? g;
        return this.#read(['cell', fold(g[1]), fold(g[2])]);
      }),
    );
    if (sizeOf(filled) > LARGEST) throw new CannotUnroll();
    return filled;
  }
  // Whether something else can have come by an object that this instruction made.
  #isHandedOn(made) {
    return [...this.#calls, ...this.#writes.values()].some(({ f, target }) => target !== null && mentions(f, made));
  }
  #callOf(n) {
    return this.#calls[n] ?? this.#going[n - this.#calls.length];
  }
  // How long an array is after entries were written that can lie behind its end, or null if there are none. Two of
  // `list[list.length] = 5` in one instruction are two entries.
  #lengthAfter(g) {
    const keys = [...this.#writes.values()]
      .filter(({ target }) => target && str(target[0]) === str(g[1]) && !isName(target[1]))
      .map(({ target }) => target[1])
      .filter((key) => !isBeforeEnd(key, g));
    if (!keys.length) return null;
    if (!this.at.tables.isArray(g[1])) throw new CannotUnroll();
    return keys.reduce(longerBy, g);
  }
  // The same for a list of which this instruction has set the length before, such as one that it took an entry from.
  #grow(e) {
    const { target } = e;
    if (!target || isName(target[1])) return;
    const list = str(target[0]);
    const length = this.#lengths.get(list);
    if (!length) return;
    const longer = longerBy(length, target[1]);
    this.#lengths.set(list, longer);
    // What stands right behind the end takes the place of an entry that was taken off. With a gap in between, or a
    // call that saw the shorter list, that length is written first, and the entry makes the list longer again.
    const write = this.#writes.get(str(['cell', target[0], num('length')]));
    const isBehind = write && str(write.f) === str(length) && str(fold(target[1])) === str(length);
    if (isBehind && !this.#isLookedAt(write, e)) write.f = longer;
  }
  // An entry of a list that was made shorter can be gone, if it is not found from the end.
  // The shortest that the list was since counts, also if other entries made it longer again.
  #isStillThere([, list, key], own) {
    if (isName(key)) return;
    const shortest = new Map(); // What a length counts from -> [the length, how far from there]
    for (const { target, f, turn } of this.#cuts) {
      if (own && turn < own.turn) continue;
      if (str(target[0]) !== str(list)) {
        if (!this.#isApart(target[0], list)) throw new CannotUnroll();
        continue;
      }
      if (isBeforeEnd(key, f)) continue;
      const [base, at] = isNum(f) ? ['', f[1]] : offsetOf(f);
      if (!shortest.has(base) || at < shortest.get(base)[1]) shortest.set(base, [f, at]);
    }
    for (const [f] of shortest.values()) {
      const asked = fold(['<', key, f]);
      if (asked[0] === 'num' && !asked[1]) throw new CannotUnroll();
      if (asked[0] !== 'num') this.#apart.set(str(asked), [asked, true]);
    }
  }
  // Two names can hold one list, and then what is written by one of them changes the length of the other one.
  #isLengthKnown(list) {
    for (const { target } of this.#writes.values()) {
      if (!target || str(target[0]) === str(list)) continue;
      if (isName(target[1]) && target[1][1] !== 'length') continue;
      if (!this.#isApart(target[0], list)) throw new CannotUnroll();
    }
  }
  #isMade([op, n]) {
    return op === 'result' && isMaking(this.#callOf(n)?.f);
  }
  // What a list holds that this instruction made itself, as long as nobody else had it: its length, and nothing in an
  // entry that was not written.
  #inMade([, made, key]) {
    if (!this.#isMade(made)) return null;
    const length = lengthMade(this.#callOf(made[1]).f);
    if (length === null || !this.#isAlone(made)) return null;
    if (key[1] !== 'length') return isEntryKey(key) ? num(undefined) : null;
    // One that gets an entry behind its end is longer. If the way that asks for it makes the list as well, nothing says
    // what came first.
    const isEntryOf = ([op, at]) => op === 'num' && Number.isInteger(at) && at >= 0;
    const n = made[1] - this.#calls.length;
    const ahead = this.#ahead.filter(({ target }) => target?.[0][0] === 'result' && target[0][1] === n);
    if (!ahead.every(({ target }) => isEntryOf(target[1]) && target[1][1] < length)) return null;
    const into = [...this.#writes.values()].filter(({ target }) => target && str(target[0]) === str(made));
    if (!into.every(({ target }) => isEntryOf(target[1]))) return null;
    return num(Math.max(length, ...into.map(({ target }) => target[1][1] + 1)));
  }
  // Whether nothing can have changed an object since it was made but what is written here: no call was given it, and if
  // it lies anywhere, nothing was called that could look there. The calls of this round have numbers that begin with 0.
  #isAlone([, n]) {
    const before = this.#calls.length;
    const others = [
      ...this.#calls.slice(n + 1).map(({ f }) => [f, n]),
      ...this.#going.slice(Math.max(n + 1 - before, 0)).map(({ f }) => [f, n - before]),
    ].filter(([f]) => !isMaking(f) || f.length > 2);
    if (others.some(([f, own]) => mentions(f, ['result', own]))) return false;
    const isStored = [...this.#writes.values()].some(({ f, target }) => target && mentions(f, ['result', n]));
    return !isStored || others.every(([f]) => isMaking(f));
  }
  // What a way asks. An object that this instruction made itself is there: `{} && 5`.
  #question(f, calls) {
    const g = this.#fill(f, calls);
    return this.#isMade(g) ? num(true) : g;
  }
  // Whether two formulas stand for different objects. A list made by this instruction is none that was there before,
  // and what is still a place in memory here was read there before the instruction.
  #isApart(a, b) {
    const isNew = (f) => this.#isMade(f);
    const { tables } = this.at;
    if (isNew(a) && isNew(b)) return a[1] !== b[1];
    if (isNew(a) || isNew(b)) {
      const [made, other] = isNew(a) ? [a, b] : [b, a];
      if (other[0] === 'call') return !this.#isHandedOn(made) && !mentions(other, made);
      return ['cell', 'var', 'object'].includes(other[0]);
    }
    if (a[0] === 'cell' && tables.isKept(b)) return true;
    if (b[0] === 'cell' && tables.isKept(a)) return true;
    return tables.isApart(a, b);
  }
  // A question about an object is asked before the instruction, so nothing may have written into it since.
  #isUntouched(f) {
    const asked = f[1] === 'hasOwn' ? f[3] : f[2];
    const isOther = ({ target }) => !target || this.#isApart(target[0], asked);
    if (![...this.#writes.values()].every(isOther)) throw new CannotUnroll();
  }
  // A place in memory, with what this instruction has already written there.
  #read(g) {
    const isLength = g[2][1] === 'length';
    const written = this.#writes.get(str(g));
    if (isLength) this.#isLengthKnown(g[1]);
    else this.#isStillThere(g, written);
    if (isLength && this.#lengths.has(str(g[1]))) return this.#lengths.get(str(g[1]));
    if (written) this.#isLast(g, written);
    if (written) return written.f;
    const key = this.#key(str(g));
    if (key) return key;
    const byte = this.#buffers.read(g.slice(1));
    if (byte) return byte;
    if (isLength) {
      const longer = this.#inMade(g) ?? this.#lengthAfter(g);
      if (longer) return longer;
    }
    this.#isLast(g);
    const own = this.#inMade(g);
    if (!own && this.#isDoing && this.#isMade(g[1])) this.#unsaid.push(g);
    return own ?? g;
  }
  // A list that is made here was not there before the instruction, so a formula cannot ask for what it held then. It
  // asks for what it holds now, and that must not change any more.
  #isLeftAlone([object, to]) {
    const isChanged = ([, list, key]) => {
      if (str(object) !== str(list)) return !areOtherNames(to, key) && !this.#isApart(object, list);
      if (key[1] === 'length') return !isName(to) || to[1] === 'length';
      return to[1] === 'length' ? !isName(key) : !isOtherKey(to, key);
    };
    if (this.#unsaid.some(isChanged)) throw new CannotUnroll();
  }
  // Nothing that was written since `own`, or since the instruction began, can have been written to the same place.
  #isLast([, list, key], own) {
    let isSince = !own;
    for (const [place, write] of this.#writes) {
      const { target } = write;
      const isBefore = !isSince;
      isSince ||= write === own;
      if (isBefore || !target || this.at.key?.has(place)) continue;
      const [object, to] = target;
      const isInOne = str(object) === str(list);
      const isOther = isInOne ? isOtherKey(to, key) : areOtherNames(to, key) || this.#isApart(object, list);
      if (isOther) continue;
      // Two places of one list, such as in the registers of the caller and of what it calls.
      if (!this.asks || !isInOne) throw new CannotUnroll();
      this.#apart.set(str([to, key]), [['===', to, key], false, SAME_PLACE]);
    }
  }
  /** Map text of a variable -> the constant that it holds now, and where in the program it goes on reading. */
  numbers() {
    const held = [...this.#writes].filter(([, { target, f }]) => !target && f[0] === 'num');
    return new Map([
      ...held.map(([key, { f }]) => [key, f[1]]),
      ...(this.here === undefined ? [] : [[HERE, this.here]]),
    ]);
  }
  // Whether it can go this way. What depends on more than the program, such as a check of the interpreter itself, is
  // kept as a condition of the whole instruction.
  goes(way) {
    [this.#going, this.#ahead] = [way.calls, way.effects];
    for (const [f, answer] of way.conditions) {
      if (f[0] === 'threw' && !this.isCaught) return false; // It did not do so here
      const g = this.#question(f);
      if (g[0] === 'num' && !!g[1] !== answer) return false;
    }
    return true;
  }
  does(way) {
    // What was read behind such a call has another value than the same place had before.
    if (way.calls.some((c) => c.moves)) throw new CannotUnroll();
    const before = this.#calls.length;
    [this.#going, this.#ahead, this.#isDoing] = [way.calls, way.effects, true];
    const conditions = way.conditions.map(([f, ...rest]) => [this.#question(f, before), ...rest]);
    this.#conditions.push(...conditions.filter(([f]) => f[0] !== 'num'));
    const calls = way.calls.map((c, n) => {
      const f = this.#fill(c.f, before);
      this.#buffers.call(before + n, f);
      return { ...c, f };
    });
    const effects = way.effects.map((e) => {
      const target = e.target?.map((t) => this.#fill(t, before)) ?? null;
      return { ...e, target, f: this.#fill(e.f, before), since: e.since + before, turn: this.#turn++ };
    });
    const next = way.next && this.#fill(way.next, before);
    const returns = way.ends?.returns && this.#fill(way.ends.returns, before);
    const here = way.here ? this.#fill(way.here, before) : num(UNKNOWN);
    this.#calls.push(...calls);
    [this.#going, this.#ahead, this.#isDoing] = [[], [], false];
    for (const e of effects) {
      const place = str(e.target ? ['cell', ...e.target] : ['var', e.place]);
      if (e.target) this.#isLeftAlone(e.target);
      const earlier = this.#writes.get(place);
      if (earlier && this.#isSeen(earlier, e)) this.#seen.push({ ...earlier, isSeen: true });
      this.#writes.delete(place);
      this.#writes.set(place, e);
      if (e.target?.[1][1] === 'length') {
        this.#lengths.set(str(e.target[0]), e.f);
        this.#cuts.push(e);
      }
      this.#grow(e);
      if (e.target) this.#buffers.write(e.target, e.f);
    }
    this.here = here[0] === 'num' && typeof here[1] === 'number' ? here[1] : undefined;
    this.kept = here[0] === 'cell' ? here : null;
    this.#end = { next, ends: returns ? { returns } : way.ends };
  }
  // Whether a write matters that another one to the same place follows: a call between them can have looked there, or
  // it made a list shorter that an entry made longer again since, with nothing in between.
  #isSeen(write, next) {
    const { target, f } = write;
    if (!target) return false;
    if (target[1][1] === 'length' && str(this.#lengths.get(str(target[0]))) !== str(f)) return true;
    return this.#isLookedAt(write, next);
  }
  #isLookedAt({ target, since }, next) {
    return isLookedAt(target[0], this.#calls.slice(since, next.since), this.at.tables);
  }
  result(first, last, lasting) {
    const inTurn = [...this.#seen, ...this.#writes.values()].sort((a, b) => a.turn - b.turn);
    const all = inTurn.filter((e) => e.target || lasting.has(e.place));
    const { effects, calls, renumber } = this.#withoutBuffers(all);
    return {
      ...last,
      first,
      path: first.path,
      conditions: [...this.#conditions, ...this.#apart.values()].map(([f, ...rest]) => [renumber(f), ...rest]),
      effects,
      calls,
      next: this.#end.next && renumber(this.#end.next),
      ends: this.#end.ends?.returns ? { returns: renumber(this.#end.ends.returns) } : this.#end.ends,
    };
  }
  // Buffers that nothing is left of but the number they gave are gone, with all that was written into them.
  #withoutBuffers(effects) {
    const madeIn = (f) => f?.[0] === 'result' && this.#buffers.has(f[1]);
    const used = new Set();
    const use = (f) => {
      for (const g of f ? walk(f) : []) {
        if (g[0] !== 'result' || used.has(g[1])) continue;
        used.add(g[1]);
        use(this.#calls[g[1]].f);
      }
    };
    this.#calls.forEach(({ f }, n) => !this.#buffers.has(n) && use(f));
    for (const [f] of [...this.#conditions, ...this.#apart.values()]) use(f);
    use(this.#end.next);
    use(this.#end.ends?.returns);
    for (const e of effects) if (!madeIn(e.target?.[0])) [e.f, ...(e.target ?? [])].forEach(use);
    // A view that is used takes the writes into all others with it: they may share their bytes.
    const isGone = (n) => this.#buffers.has(n) && ![...used].some((u) => this.#buffers.has(u));
    const numbers = new Map();
    this.#calls.forEach((_, n) => !isGone(n) && numbers.set(n, numbers.size));
    const renumber = (f) => change(f, (g) => (g[0] === 'result' || g[0] === 'threw' ? [g[0], numbers.get(g[1])] : g));
    return {
      renumber,
      calls: this.#calls.filter((_, n) => !isGone(n)).map((c) => ({ ...c, f: renumber(c.f) })),
      effects: effects
        .filter((e) => !madeIn(e.target?.[0]) || !isGone(e.target[0][1]))
        .map((e) => ({
          ...e,
          target: e.target?.map(renumber) ?? null,
          f: renumber(e.f),
          since: this.#calls.slice(0, e.since).filter((_, n) => !isGone(n)).length,
        })),
    };
  }
}
