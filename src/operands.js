// What an instruction carries with it. Protections mask each program byte with a key that changes at every read, so
// an operand is not a
// byte but a calculation. Whatever is made only of program bytes, addresses and such a key is one operand here, with
// one value at each
// address, and the key itself is no part of the program.
import { walk } from './formula.js';
import { isPureName } from './shadow.js';

const NO_OPERANDS = new Set(['cell', 'char', 'object', 'result', 'given', 'invoke', 'threw', 'new', 'fresh', 'global']);
const FROM_PROGRAM = new Set(['op', 'next', 'to', 'pc', 'here', 'at', 'opcode', 'num']);

export class Operands {
  // `shapes` are all ways of all opcodes.
  constructor(shapes, lasting) {
    const written = new Map(); // Variable -> the formulas it gets
    for (const s of shapes) {
      for (const e of s.effects) if (!e.target) written.set(e.place, [...(written.get(e.place) ?? []), e.f]);
    }
    const changing = listsThatChange(shapes);
    this.fixed = (name) => !written.has(name) && !changing.has(name);
    this.keys = new Set([...written.keys()].filter((name) => lasting.has(name)));
    for (let changed = true; changed;) {
      changed = false;
      for (const name of this.keys) {
        const formulas = written.get(name);
        const readsProgram = formulas.some((f) => [...walk(f)].some(([op]) => op === 'op' || op === 'next'));
        if (readsProgram && formulas.every((f) => this.is(f))) continue;
        this.keys.delete(name);
        changed = true;
      }
    }
  }
  // Whether a formula depends on nothing but the instruction and the key.
  is(f) {
    if (FROM_PROGRAM.has(f[0])) return true;
    if (f[0] === 'var') return this.keys.has(f[1]);
    if (NO_OPERANDS.has(f[0])) return false;
    // A look into a list that never changes, such as "does a new key begin here".
    if (f[0] === 'call' && f[2]?.[0] === 'var') return this.fixed(f[2][1]) && f.slice(3).every((a) => this.is(a));
    if (f[0] === 'call' && !isPureName(f[1])) return false;
    return f.slice(1).every((a) => !Array.isArray(a) || this.is(a) || (a[0] === 'num' && a[1] === undefined));
  }
  // Calls `make` for the largest parts of a formula that are operands.
  replace(f, make) {
    if (this.is(f)) return f[0] === 'num' ? f : make(f);
    return [f[0], ...f.slice(1).map((a) => (Array.isArray(a) ? this.replace(a, make) : a))];
  }
  *in(f) {
    const found = [];
    this.replace(f, (g) => {
      found.push(g);
      return g;
    });
    yield* found;
  }
}

// Variables whose list or object an instruction writes into, or hands to something that could.
function listsThatChange(shapes) {
  const names = new Set();
  for (const s of shapes) {
    for (const { target } of s.effects) if (target?.[0][0] === 'var') names.add(target[0][1]);
    for (const { f } of s.calls) for (const [op, name] of walk(f)) if (op === 'var') names.add(name);
  }
  return names;
}

// The opcodes as a person wants to see them: operands are called a, b, c, the key is gone, and ways that only differ
// in how they decode
// are one. Gives [{ opcode, count, explained, operands, ways: [{ at, count, conditions, effects, calls, next, ends,
// proven, open }] }].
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
    const ways = new Map();
    for (const [at, list] of o.blocks) {
      for (const w of list) {
        const conditions = w.conditions.filter(([f]) => !operands.is(f)).map(([f, answer]) => [named(f), answer]);
        const effects = w.effects
          .filter((e) => e.target || !operands.keys.has(e.place))
          .map((e) => ({ ...e, target: e.target?.map(named) ?? null, f: named(e.f) }));
        const calls = w.calls.map((c) => ({ ...c, f: named(c.f) }));
        const ends = w.ends?.returns ? { returns: named(w.ends.returns) } : w.ends;
        const shown = { at, conditions, effects, calls, next: w.next && named(w.next), ends };
        const key = JSON.stringify([
          at,
          conditions,
          effects.map((e) => [e.target ?? e.place, e.f]),
          calls.map((c) => c.f),
          shown.next,
          ends,
        ]);
        const known = ways.get(key);
        if (!known) ways.set(key, { ...shown, count: w.count, proven: w.proven, open: w.open });
        else
          Object.assign(known, {
            count: known.count + w.count,
            proven: known.proven && w.proven,
            open: known.open + w.open,
          });
      }
    }
    table.push({
      opcode: o.opcode,
      count: o.count,
      explained: o.explained,
      operands: names.size,
      ways: [...ways.values()],
    });
  }
  return table.sort((a, b) => a.opcode - b.opcode);
}
