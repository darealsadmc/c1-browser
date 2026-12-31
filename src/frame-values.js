// What src/call-frames.js knows of a place: a constant, an address, a list, or that it can be anything. And what it
// knows of the lists that a program makes.
import { isLonger, isNum } from './flow.js';
import { num, same } from './formula.js';

const str = JSON.stringify;
export const EMPTY = new Set(['array', 'object', 'instance', 'function']);
export const IS_IN = { array: [], object: {} }; // What can be found in a new one that nobody put there
export const MAPS = new Set(['Map', 'WeakMap']);
export const KEY = 'key '; // An entry of a map, by the list or function that is its key
export const isEntry = ({ k }) => typeof k === 'string' && k.startsWith(KEY);
/** What a formula makes new: { kind, length }, or null. */
export const madeBy = ([op, what, ...args]) => {
  if (op === 'fresh') return EMPTY.has(what) ? { kind: what, length: 0 } : null;
  if (op !== 'new' || what[0] !== 'global') return null;
  if (MAPS.has(what[1]) && !args.length) return { kind: 'map' };
  const isCount = what[1] === 'Array' && args.length < 2 && args.every((f) => isNum(f) && Number.isInteger(f[1]));
  return isCount ? { kind: 'array', length: args[0]?.[1] ?? 0 } : null;
};

// ---- Values: a constant, an address counted from where a call began, a list, what a place held when the function
// began, or anything.
export const ANY = { op: 'any' };
// One of several things, and some of them are lists. That is fine as long as nobody reads it.
export const mixed = (...values) => ({ op: 'mixed', lists: [...new Set(values.flatMap(listsIn))].sort() });
export const listsIn = ({ op, list, lists }) => (op === 'list' ? [list] : op === 'mixed' ? lists : []);
export const isList = (value) => value.op === 'list' || value.op === 'mixed';
export const constant = (v) => ({ op: 'num', v });
// The key of an entry: `list["2"]` is `list[2]`.
export const withNumber = (key) =>
  key.op === 'num' && typeof key.v === 'string' && String(Math.trunc(Number(key.v))) === key.v && key.v !== 'NaN'
    ? constant(Number(key.v))
    : key;
// Of the length of a list: it is this one or more.
export const atLeast = ({ sym, k }) => ({ op: 'least', sym, k });
export const isAt = ({ op, v }) => op === 'at' || (op === 'num' && typeof v === 'number');
// Of an address or a number: what it is counted from, and how far.
export const countOf = (value) => (value.op === 'num' ? { sym: '', k: value.v } : value);
export const isBound = (value) => isAt(value) || value.op === 'least';
export const at = (sym, k) => (sym ? { op: 'at', sym, k } : constant(k));
export const isEqual = (a, b) =>
  a === b ||
  (a.op === b.op &&
    Object.is(a.v, b.v) &&
    a.sym === b.sym &&
    a.k === b.k &&
    a.list === b.list &&
    a.place === b.place &&
    String(a.lists) === String(b.lists));
// A variable that stands for something between the parts of one instruction.
export const isHelper = ([op, name]) => op === 'var' && /^t\d+$/.test(name);
export const isOfHelper = ({ name }) => name !== undefined && isHelper(['var', name]);

// Places are the same object if they are the same place.
export class Places {
  #all = new Map();
  #of(key, make) {
    if (!this.#all.has(key)) this.#all.set(key, { key, ...make });
    return this.#all.get(key);
  }
  variable(name) {
    return this.#of(`v ${name}`, { name });
  }
  slot(list, sym, k) {
    return this.#of(`s ${str([list, sym, typeof k, String(k)])}`, { list, sym, k });
  }
}

// What each place holds at one moment.
export class Env {
  constructor(values = new Map(), beyond = new Map()) {
    this.values = values;
    this.beyond = beyond; // List and what is counted from -> from where on calls that are over have written
  }
  copy() {
    return new Env(new Map(this.values), new Map(this.beyond));
  }
}
export const inOrder = (places) => [...places].sort((a, b) => (a.key < b.key ? -1 : 1));
export const regionOf = ({ list, sym }) => str([list, sym]);

// Loops that only make a list longer, `while (list.length < end) list.push(undefined)`: Map end of a block -> the
// length.
export function roomsIn(blocks) {
  const rooms = new Map();
  const isUndefined = (f) => f[0] === 'num' && f[1] === undefined;
  for (const { id, end } of blocks) {
    const [op, length] = end.test ?? [];
    if (op !== '<' || length[0] !== 'cell' || !same(length[2], num('length')) || end.yes.go === undefined) continue;
    const isGrowing = (b) => {
      const [put, grow, ...more] = b.body;
      if (more.length || !grow || b.end.go !== id || !isUndefined(put.f) || !isLonger(grow)) return false;
      return same(put.to, ['cell', length[1], length]) && same(grow.to, length) && grow.f[2][1] === 1;
    };
    const bodies = blocks.filter((b) => b.id === end.yes.go);
    if (bodies.length && bodies.every(isGrowing)) rooms.set(end, length);
  }
  return rooms;
}
