// What an instruction carries with it. Protections mask each program byte with a key that changes at every read, so
// an operand is not a
// byte but a calculation. Whatever is made only of program bytes, addresses and such a key is one operand here, with
// one value at each
// address, and the key itself is no part of the program.
import { fromJson } from './big-int-json.js';
import { walk } from './formula.js';
import { isPureName } from './shadow.js';

const NO_OPERANDS = new Set([
  'cell',
  'char',
  'object',
  'result',
  'given',
  'invoke',
  'threw',
  'new',
  'fresh',
  'closure',
  'global',
]);
const READ = new Set(['op', 'next', 'at', 'opcode']); // What was read from the program
const FROM_PROGRAM = new Set(['op', 'next', 'to', 'pc', 'here', 'at', 'opcode', 'num']);

// Interpreters that keep all they have in one list keep the key there as well, at an address that is always the same.
const keyOf = (e) => (e.target ? JSON.stringify(['cell', ...e.target]) : e.place);
// Its text, or null for a place whose address is calculated: that one is no key, and its text can be very long.
const fixedCell = ([, holder, at]) =>
  (holder[0] === 'var' || holder[0] === 'object') && at[0] === 'num' ? JSON.stringify(['cell', holder, at]) : null;
const isFixedCell = (key) => /^\["cell",\["(var|object)","[^"]*"\],\["num",[^[\]]*\]\]$/.test(key);

// Some programs hold each instruction as a list of its own. `f` is an entry of such a list, or of one inside it.
export const isEntry = (f) => f[0] === 'cell' && f[2][0] === 'num' && (READ.has(f[1][0]) || isEntry(f[1]));

export class Operands {
  #asked = { size: -1, answers: null }; // Keys are only dropped, or get a second name, so their number tells a change
  // `shapes` are all ways of all opcodes. `varied`: places in memory that an instruction found by a calculated address.
  // The last one is the lift: `steps` show what was in a key each time.
  constructor(shapes, lasting, varied = new Set(), { steps, runs } = { steps: [], runs: [] }) {
    const written = new Map(); // Variable, or place in memory with a fixed address -> the formulas it gets
    const lost = new Set();
    for (const s of shapes) {
      for (const e of s.effects) {
        const key = keyOf(e);
        if (varied.has(e.place)) lost.add(key);
        written.set(key, [...(written.get(key) ?? []), e.f]);
      }
    }
    const changing = listsThatChange(shapes);
    // As long as no instruction writes into such a list or hands it to somebody.
    this.hasEntries = shapes.every(leavesInstructions);
    this.fixed = (name) => !written.has(name) && !changing.has(name);
    // Lists that hold something else for another input
    this.unsaid = new Set(runs.flatMap((run) => [...(run.unsaid ?? [])]));
    // Numbers that the script itself put into variables before, `var MUL = 77`, and that no instruction changes.
    this.constants = new Set([...constantsOf(runs)].filter(this.fixed));
    this.keys = new Set(
      [...written.keys()].filter((name) => lasting.has(name) || (isFixedCell(name) && !lost.has(name))),
    );
    this.#keepKeys(written, shapes);
    const varying = keysThatVary(this.keys, steps, runs);
    for (const name of varying) this.keys.delete(name);
    if (varying.size) this.#keepKeys(written, shapes);
  }
  // Drops what is no key, until nothing is left that depends on something else.
  #keepKeys(written, shapes) {
    for (let changed = true; changed;) {
      changed = false;
      for (const name of this.keys) {
        const formulas = written.get(name);
        if (formulas.every((f) => this.is(f)) && this.#onlyDecodes(name, shapes, formulas)) continue;
        this.keys.delete(name);
        changed = true;
      }
    }
  }
  // A key is only used to decode what was read from the program. The height of a stack is calculated from the program
  // too, but it is an address of its own.
  // It is made of what was read, or moves on by itself, `key * 77 + 41`: then something has to be decoded with it.
  #onlyDecodes(name, shapes, formulas) {
    const isIt = (g) => (g[0] === 'var' ? g[1] === name : g[0] === 'cell' && fixedCell(g) === name);
    // Formulas share their parts, so each part is asked once.
    const once = (ask) => {
      const known = new Map();
      return (f) => {
        if (!known.has(f)) known.set(f, ask(f));
        return known.get(f);
      };
    };
    const parts = (f) => f.slice(1).filter(Array.isArray);
    const hasKey = once((f) => isIt(f) || parts(f).some(hasKey));
    const isRead = once((f) => READ.has(f[0]) || parts(f).some(isRead));
    const isOperand = once((f) => this.is(f));
    const decodes = once((f) => !hasKey(f) || (isOperand(f) ? isRead(f) : parts(f).every(decodes)));
    let isUsed = formulas.some((f) => [...walk(f)].some(([op]) => op === 'op' || op === 'next'));
    const isDecoding = shapes.every((s) => {
      const others = s.effects.filter((e) => keyOf(e) !== name).flatMap((e) => [e.f, ...(e.target ?? [])]);
      const rest = [...s.conditions.map(([f]) => f), ...s.calls.map((c) => c.f), s.next, s.ends?.returns];
      const all = [...others, ...rest].filter(Boolean);
      isUsed ||= all.some(hasKey);
      return all.every(decodes);
    });
    return isUsed && isDecoding;
  }
  // Whether an effect only moves the key on.
  isKey(e) {
    return this.keys.has(keyOf(e));
  }
  // The places of the key, and of the constants that it can need, as formulas. `spell` gives objects their names.
  nameKeys(spell) {
    const places = [...this.keys].map((key) => (key.startsWith('[') ? fromJson(key) : ['var', key])).map(spell);
    for (const f of places) this.keys.add(f[0] === 'var' ? f[1] : JSON.stringify(f));
    return [...places, ...[...this.constants].map((name) => ['var', name])];
  }
  // Whether a formula depends on nothing but the instruction and the key. Formulas share their parts, and one that
  // carries a key through many reads is deep, so each part is asked once for as long as the keys stay.
  is(f) {
    if (this.#asked.size !== this.keys.size) this.#asked = { size: this.keys.size, answers: new WeakMap() };
    const { answers } = this.#asked;
    if (!answers.has(f)) answers.set(f, this.#isOne(f));
    return answers.get(f);
  }
  #isOne(f) {
    if (FROM_PROGRAM.has(f[0])) return true;
    if (f[0] === 'var') return this.keys.has(f[1]) || this.constants.has(f[1]);
    if (f[0] === 'cell' && this.keys.has(fixedCell(f))) return true;
    if (this.hasEntries && isEntry(f)) return true;
    if (NO_OPERANDS.has(f[0])) return false;
    // A look into a list that never changes, such as "does a new key begin here".
    if (f[0] === 'call' && f[2]?.[0] === 'var')
      return this.fixed(f[2][1]) && !this.unsaid.has(f[2][1]) && f.slice(3).every((a) => this.is(a));
    if (f[0] === 'call' && !isPureName(f[1])) return false;
    return f.slice(1).every((a) => !Array.isArray(a) || this.is(a) || (a[0] === 'num' && a[1] === undefined));
  }
  // Calls `make` for the largest parts of a formula that are operands.
  replace(f, make) {
    if (this.is(f)) return f[0] === 'num' || this.#isConstant(f) ? f : make(f);
    return [f[0], ...f.slice(1).map((a) => (Array.isArray(a) ? this.replace(a, make) : a))];
  }
  // Constants alone keep their names. An address is none, `here + 3`: it is another number for each instruction.
  #isConstant(f) {
    return [...walk(f)].every(
      ([op, name]) => !READ.has(op) && !FROM_PROGRAM.has(op) && (op !== 'var' || this.constants.has(name)),
    );
  }
  // The largest parts of a formula that are operands, each once.
  *in(f) {
    const left = [f];
    const seen = new Set();
    while (left.length) {
      const g = left.pop();
      if (seen.has(g)) continue;
      seen.add(g);
      if (this.is(g)) {
        if (g[0] !== 'num' && !this.#isConstant(g)) yield g;
      } else for (let n = g.length - 1; n > 0; n--) if (Array.isArray(g[n])) left.push(g[n]);
    }
  }
}

const constantsOf = (runs) => {
  const [first, ...others] = runs.map(({ constants }) => constants ?? new Set());
  return [...(first ?? [])].filter((name) => others.every((names) => names.has(name)));
};

// The program is the same each time an address is reached, so its key is as well, over whichever way it came. A place
// that ever held something else there is a value that the program calculates, also when it does that with nothing but
// its own numbers: `m = 5` on one way and `m = 9` on the other. If each address always had the same, that holds for all
// ways that can be put together from the recorded ones.
function keysThatVary(keys, steps, runs) {
  const varying = new Set();
  if (!keys.size) return varying;
  const writesIn = ({ stretches }) => stretches.flatMap((s) => s.effects.filter((e) => keys.has(keyOf(e))));
  const inRuns = new Map(); // Run -> Map key -> { place, v }: where it lies, and what it holds
  const inRun = (run) => {
    if (!inRuns.has(run)) inRuns.set(run, new Map([...keys].map((name) => [name, { place: name, v: UNSEEN }])));
    return inRuns.get(run);
  };
  for (const step of steps) for (const e of writesIn(step)) inRun(step.run).get(keyOf(e)).place = e.place;
  const before = new Map(); // Program, address, opcode and key -> what it held there
  for (const step of steps) {
    const { run, pc, kind, stretches } = step;
    const { reads } = stretches[0];
    for (const [name, held] of inRun(run)) {
      // Before anything wrote it, only a read shows what is in there.
      if (reads.has(held.place)) held.v = reads.get(held.place);
      const at = `${runs[run].program} ${pc} ${kind} ${name}`;
      if (!before.has(at)) before.set(at, held.v);
      else if (!Object.is(before.get(at), held.v)) varying.add(name);
    }
    for (const e of writesIn(step)) inRun(run).get(keyOf(e)).v = e.v;
  }
  return varying;
}
const UNSEEN = Symbol('nothing wrote or read it yet');

const leavesInstructions = ({ effects, calls }) =>
  effects.every(({ target }) => !target || !(READ.has(target[0][0]) || isEntry(target[0]))) &&
  calls.every(({ f }) => f.slice(1).every((a) => !Array.isArray(a) || !READ.has(a[0]) || a[0] === 'opcode'));

// Variables whose list or object an instruction writes into, or hands to something that could.
function listsThatChange(shapes) {
  const names = new Set();
  for (const s of shapes) {
    for (const { target } of s.effects) if (target?.[0][0] === 'var') names.add(target[0][1]);
    for (const { f } of s.calls) for (const [op, name] of walk(f)) if (op === 'var') names.add(name);
  }
  return names;
}

function ask(asked, f, answer) {
  const key = JSON.stringify(f);
  if (!asked.has(key)) asked.set(key, { f, answers: new Set() });
  asked.get(key).answers.add(answer);
}
// What an operand decides between ways that look the same otherwise, such as "add or multiply".
function chosenBy(way, all) {
  const look = (w) => JSON.stringify([w.at, w.conditions]);
  const others = all.filter((w) => w !== way && look(w) === look(way));
  const parts = (key, answer) => (other) => {
    const { answers } = other.asked.get(key) ?? {};
    return !answers || (answers.size === 1 && !answers.has(answer));
  };
  return [...way.asked]
    .filter(([key, { answers }]) => answers.size === 1 && others.some(parts(key, [...answers][0])))
    .map(([, { f, answers }]) => [f, ...answers]);
}

// 9 is an opcode, "9'1" the same number after its handler was replaced.
export const byOpcode = (a, b) =>
  Number.parseFloat(a.opcode) - Number.parseFloat(b.opcode) || String(a.opcode).localeCompare(String(b.opcode));

// The opcodes as a person wants to see them: operands are called a, b, c, the key is gone, and ways that only differ
// in how they decode
// are one. Gives [{ opcode, count, explained, operands, ways: [{ at, count, conditions, effects, calls, next, ends,
// proven, open, assumes, chosen }], letters }]. `letters` says which formula is called a, b, c, and `chosen` which
// operands lead to this way.
export function opcodeTable({ opcodes, operands }) {
  const table = [];
  for (const o of opcodes.values()) {
    const names = new Map();
    const named = (f) =>
      operands.replace(f, (g) => {
        if (g[0] === 'pc') return g;
        const key = JSON.stringify(g);
        if (!names.has(key)) names.set(key, ['operand', String.fromCharCode(97 + (names.size % 26))]);
        return names.get(key);
      });
    const inside = (f) => [f[0], ...f.slice(1).map((a) => (Array.isArray(a) ? named(a) : a))];
    const ways = new Map();
    for (const [at, list] of o.blocks) {
      for (const w of list) {
        const conditions = w.conditions.filter(([f]) => !operands.is(f)).map(([f, answer]) => [named(f), answer]);
        const effects = w.effects
          .filter((e) => !operands.isKey(e))
          .map((e) => ({ ...e, target: e.target?.map(named) ?? null, f: named(e.f) }));
        const calls = w.calls.map((c) => ({ ...c, f: named(c.f) }));
        const ends = w.ends?.returns ? { returns: named(w.ends.returns) } : w.ends;
        const assumes = w.assumes.map(([f, answer]) => [named(f), answer]);
        const shown = { at, assumes, conditions, effects, calls, next: w.next && named(w.next), ends };
        const key = JSON.stringify([
          at,
          conditions,
          assumes,
          w.proven,
          effects.map((e) => [e.target ?? e.place, e.f]),
          calls.map((c) => c.f),
          shown.next,
          ends,
        ]);
        if (!ways.has(key)) ways.set(key, { ...shown, count: 0, proven: w.proven, open: 0, asked: new Map() });
        const known = ways.get(key);
        known.count += w.count;
        known.open += w.open;
        for (const [f, answer] of w.conditions) if (operands.is(f)) ask(known.asked, f, answer);
      }
    }
    for (const w of ways.values()) w.chosen = chosenBy(w, [...ways.values()]).map(([f, answer]) => [inside(f), answer]);
    table.push({
      opcode: o.opcode,
      count: o.count,
      explained: o.explained,
      operands: names.size,
      letters: new Map([...names].map(([key, [, letter]]) => [key, letter])),
      ways: [...ways.values()],
    });
  }
  return table.sort(byOpcode);
}
