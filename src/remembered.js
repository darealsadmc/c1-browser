// Programs that are decoded entry by entry when they are read for the first time, and remembered:
//
//   if (seen[i]) return D[i];
//   seen[i] = 1;
//   return (D[i] = C[i] ^ key(i));
//
// The same instruction then comes out of two lists, out of C in the first round of a loop and out of D in all others.
// An entry of D was made of C at the same address, so it is read as that once more, with the address of now.
import { Ref } from './shadow.js';

const MOST = 400; // Nodes of what one entry was made of
const KINDS = { i8: 1, u8: 1, clamped: 1, i16: 1, u16: 1, i32: 1, u32: 1, f32: 1 }; // As a typed array keeps a number
const PATIENCE = 32; // Numbers that are picked between a write and the one that was read there
const isIndex = (v) => Number.isInteger(v) && v >= 0;
const isConstant = ({ op, args }) => op === 'const' || (op in KINDS && isConstant(args[0]));
const isEntry = ({ op, args }) => op === 'cell' && isIndex(args[1].v) && isList(args[0].v);
const isList = (v) => typeof v === 'string' || (v instanceof Ref && v.what !== 'scope');
const listOf = ({ args: [{ v }] }) => (v instanceof Ref ? v.id : v);

// Which parts of two addresses stand for one another: `40 - i` and `40 - n` do as a whole, and so do i and n.
function pairsOf(before, now) {
  const pairs = new Map();
  let [a, b] = [before, now];
  while (a && b && a.op !== 'const') {
    pairs.set(a, b);
    if (a.from && b.from) {
      [a, b] = [a.from, b.from]; // Written to memory and read again on the way
      continue;
    }
    if (a.op !== b.op || a.args.length !== b.args.length || a.op === 'cell') break;
    const n = a.args.findIndex((x) => x.op !== 'const');
    const isRest = (x, k) => k === n || (x.op === 'const' && b.args[k].op === 'const' && Object.is(x.v, b.args[k].v));
    if (n < 0 || !a.args.every(isRest)) break;
    [a, b] = [a.args[n], b.args[n]];
  }
  return pairs;
}
const partsOf = (key) => new Set(pairsOf(key, key).keys());

/** The entry of a list that `node` was decoded from at the address `key`, or null. */
export function sourceOf(node, key) {
  if (key.op === 'const') return null;
  const parts = partsOf(key);
  const isAt = (address) => [...partsOf(address)].some((part) => parts.has(part));
  const [left, seen] = [[node], new Set()];
  let source = null;
  while (left.length) {
    const one = left.pop();
    if (seen.has(one) || parts.has(one)) continue;
    seen.add(one);
    if (seen.size > MOST) return null;
    if (isEntry(one) && isAt(one.args[1])) {
      if (source) return null; // Made of two entries
      source = one;
    } else left.push(...one.args);
  }
  return source;
}

/** The list that a number was read from, and the one that it was decoded from right before. */
export function listsOf(node) {
  const source = node.from && sourceOf(node.from, node.args[1]);
  return source ? [listOf(node), listOf(source)] : [listOf(node)];
}

/** What lies in the lists that remember, `lists` by their numbers. */
export class Remembered {
  #lists;
  #entries = new Map(); // Place -> { node, key }
  constructor(lists) {
    this.#lists = lists;
  }
  put(cell, { v }, key, node) {
    if (!cell || !this.#lists.has(v?.id)) return;
    if (sourceOf(node, key)) this.#entries.set(cell, { node, key });
    else this.#entries.delete(cell);
  }
  /** What was put into a place, as if it was decoded now at the address `key`. `make` gives a node its number. */
  get(cell, key, make) {
    const entry = this.#entries.get(cell);
    if (!entry) return null;
    const pairs = pairsOf(entry.key, key);
    const made = new Map();
    const again = (node) => {
      if (pairs.has(node)) return pairs.get(node);
      if (!node.args.length) return node;
      if (!made.has(node)) {
        const args = node.args.map(again);
        made.set(node, args.every((a, n) => a === node.args[n]) ? node : make({ ...node, args }));
      }
      return made.get(node);
    };
    return again(entry.node);
  }
}

// What the address was counted from in the end: the position of the VM, or an operand that it went to.
const rootOf = (key) => [...partsOf(key)].at(-1);

/**
 * Finds the lists that remember, while a trace is searched for the place that picks code. Those in which an entry was
 * decoded from the program where it is read, and which the numbers are read from later, are `lists`. `notes` are the
 * lists next to them that say what was decoded already.
 *
 * A program that writes over itself does so at an address that it holds, not at the position where it is being read.
 */
export class Memories {
  #copies = new Map(); // List -> the lists that its entries were decoded from
  #marked = new Set(); // Lists that got a constant where the program was read
  #others = new Set(); // Lists that got something in another place, or something else
  #waiting = []; // Writes at an address that no number was read at yet: { cell, id, key, node, root, left }
  #roots = []; // What the addresses of the last numbers were counted from
  write(cell, object, key, node) {
    if (!(object.v instanceof Ref) || object.v.what === 'scope' || !isIndex(key.v)) return;
    const { id } = object.v;
    if (this.#others.has(id)) return;
    const root = rootOf(key);
    if (root) this.#waiting.push({ cell, id, key, node, root, left: PATIENCE });
    else this.#others.add(id);
  }
  /**
   * A number was picked that was read at one of these addresses. Gives the places where an entry was decoded from what
   * lay there before, so that it still says the same.
   */
  picked(addresses) {
    this.#roots = [...addresses.map(rootOf), ...this.#roots].slice(0, PATIENCE);
    const inPlace = [];
    this.#waiting = this.#waiting.filter((one) => {
      const { cell, id, key, node, root } = one;
      if (this.#others.has(id)) return false;
      if (!this.#roots.includes(root)) {
        if (!one.left--) this.#others.add(id);
        return one.left >= 0;
      }
      const source = sourceOf(node, key);
      // `C[p + 2] = r[2] * C[p]` writes a new operand. What is decoded in its own place comes from there.
      const isOther = source && source.cell !== cell && listOf(source) === id;
      if (source && !isOther) this.#copies.set(id, (this.#copies.get(id) ?? new Set()).add(listOf(source)));
      else if (isConstant(node)) this.#marked.add(id);
      else this.#others.add(id);
      if (source?.cell === cell) inPlace.push(cell);
      return false;
    });
    return inPlace;
  }
  /** { lists, notes } for a place whose numbers were read from the lists `read`, or null if none of them remembers. */
  among(read) {
    const isOne = (id) => !this.#others.has(id) && [...(this.#copies.get(id) ?? [])].some((source) => read.has(source));
    const lists = new Set([...read].filter(isOne));
    const notes = new Set([...lists, ...[...this.#marked].filter((id) => !this.#others.has(id))]);
    return lists.size ? { lists, notes } : null;
  }
}
