// Which functions of two builds of a WebAssembly module are the same, which changed, and which are new. Numbers of
// functions, types, globals and places in memory move with every build, so they are not compared as they are.
import { readBody } from './wasm-body.js';
import { signatureOf } from './wasm-names.js';

const SMALL = 8; // Shorter functions look alike without being the same
const PLACE = 1024; // From here on a number can be a place in memory, which moves
const ALIKE = 0.6; // Of the pieces of two functions that have to be the same for one to be a changed other

// What a function does, as texts. `exact` keeps every number, `shape` leaves out those that can be places in memory.
function aboutFunction(m, f) {
  if (f.import) return { calls: [], exact: null, shape: null, size: 0, pieces: new Map() };
  const calls = [];
  const exact = [];
  const shape = [];
  for (const i of readBody(m, f)) {
    if (/^(return_)?call$/.test(i.op)) {
      calls.push(i.index);
      exact.push(i.op);
      shape.push(i.op);
      continue;
    }
    if (/call_indirect$/.test(i.op)) {
      const text = `${i.op} ${signatureOf(m.types[i.type])}`;
      exact.push(text);
      shape.push(text);
      continue;
    }
    // Globals and functions are numbered anew, everything else keeps what follows it.
    const isNumbered = /^(global\.|ref\.func|memory\.init|data\.drop|table\.init|elem\.drop)/.test(i.op);
    const { at: _, end: _e, op, code: _c, align: _a, index, data: _d, element: _x, ...more } = i;
    const own = isNumbered || index === undefined ? '' : ` ${index}`;
    const rest = Object.values(more).map(textOf).join(' ');
    exact.push(`${op}${own} ${rest}`);
    const isPlace = (/^i32\.const$/.test(op) && (i.value >= PLACE || i.value < 0)) || i.offset >= PLACE;
    shape.push(isPlace ? op : exact.at(-1));
  }
  const pieces = new Map();
  for (let n = 0; n + 2 < shape.length; n++) {
    const key = shape.slice(n, n + 3).join(';');
    pieces.set(key, (pieces.get(key) ?? 0) + 1);
  }
  const head = `${signatureOf(f)} ${f.locals.length};`;
  return { calls, exact: head + exact.join(';'), shape: head + shape.join(';'), size: exact.length, pieces };
}
const textOf = (v) => (Array.isArray(v) ? v.map(textOf).join() : typeof v === 'object' && v ? '' : String(v));

const likeness = (a, b) => {
  let both = 0;
  let all = 0;
  for (const [key, n] of a.pieces) {
    both += Math.min(n, b.pieces.get(key) ?? 0);
    all += n;
  }
  for (const n of b.pieces.values()) all += n;
  return all ? (2 * both) / all : 0;
};

class Pairing {
  constructor(a, b) {
    Object.assign(this, { a, b });
    this.about = [a, b].map((m) => m.functions.map((f) => aboutFunction(m, f)));
    this.of = new Map(); // Function of a -> { to, how }
    this.taken = new Set();
    this.queue = [];
  }
  isFree(x, y) {
    return !this.of.has(x) && !this.taken.has(y) && !this.a.functions[x].import === !this.b.functions[y].import;
  }
  pair(x, y, how) {
    if (!this.isFree(x, y)) return;
    this.of.set(x, { to: y, how });
    this.taken.add(y);
    this.queue.push(x);
  }
  // Functions that share a text which only one function on each side has.
  byText(read, how) {
    const [left, right] = this.about.map((list, side) => {
      const free = [...list.keys()].filter((n) => (side ? !this.taken.has(n) : !this.of.has(n)));
      const named = free.map((n) => [n, read(list[n], (side ? this.b : this.a).functions[n], side)]);
      return Map.groupBy(named.filter(([, text]) => text), ([, text]) => text); // prettier-ignore
    });
    for (const [text, list] of left) {
      const other = right.get(text);
      if (list.length === 1 && other?.length === 1) this.pair(list[0][0], other[0][0], how);
    }
  }
  // Two functions that are the same call the same functions, one after the other.
  spread() {
    const [left, right] = this.about;
    while (this.queue.length) {
      const x = this.queue.pop();
      const [p, q] = [left[x], right[this.of.get(x).to]];
      if (p.calls.length !== q.calls.length) continue;
      const isSame = p.shape === q.shape;
      for (const [n, from] of p.calls.entries()) {
        const to = q.calls[n];
        if (!this.isFree(from, to)) continue;
        const [s, t] = [left[from], right[to]];
        const isLike = s.shape === t.shape || likeness(s, t) >= (isSame ? ALIKE / 2 : ALIKE);
        if (this.a.functions[from].import || isLike) this.pair(from, to, 'called at the same place');
      }
    }
  }
  // Compilers keep the order of functions. What stands between two pairs is compared one by one.
  byOrder() {
    const [left, right] = this.about;
    const pairs = [...this.of].map(([x, { to }]) => [x, to]).sort((p, q) => p[0] - q[0]);
    const edges = [[-1, -1], ...pairs, [left.length, right.length]];
    for (let n = 1; n < edges.length; n++) {
      const [[x0, y0], [x1, y1]] = [edges[n - 1], edges[n]];
      if (y1 <= y0 || x1 - x0 < 2) continue;
      const isEven = x1 - x0 === y1 - y0;
      for (let x = x0 + 1; x < x1; x++) {
        const y = y0 + x - x0;
        if (isEven && this.isFree(x, y) && left[x].shape === right[y].shape) this.pair(x, y, 'at the same place');
      }
    }
  }
  // What is left is compared with everything that is left, the most alike first.
  byLikeness() {
    const [left, right] = this.about;
    const free = right.flatMap((q, y) => (!this.taken.has(y) && q.pieces.size ? [y] : []));
    const holders = new Map(); // Piece -> functions that have it
    for (const y of free) for (const key of right[y].pieces.keys()) holders.set(key, [...(holders.get(key) ?? []), y]);
    const found = [];
    for (const [x, p] of left.entries()) {
      if (this.of.has(x) || !p.pieces.size) continue;
      const votes = new Map();
      for (const key of p.pieces.keys()) {
        const list = holders.get(key) ?? [];
        // A piece that many have says nothing.
        if (list.length <= 50) for (const y of list) votes.set(y, (votes.get(y) ?? 0) + 1);
      }
      const best = [...votes].sort((s, t) => t[1] - s[1]).slice(0, 8);
      for (const [y] of best) found.push({ x, y, share: likeness(p, right[y]) });
    }
    for (const { x, y, share } of found.sort((s, t) => t.share - s.share)) {
      if (share < ALIKE) break;
      this.pair(x, y, 'much alike');
      this.spread();
    }
  }
}

// { pairs: [{ from, to, state: 'same' | 'moved' | 'changed', how, alike }], removed, added }. `moved`: only numbers
// that can be places in memory differ. `alike`: which part of the pieces of both is the same.
export function compareModules(a, b) {
  const p = new Pairing(a, b);
  const nameOf = (_, f, side) => {
    const m = side ? b : a;
    if (f.import) return `${f.import.module}.${f.import.name}`;
    return m.names.functions?.get(f.index) ?? m.exports.find((e) => e.kind === 'function' && e.index === f.index)?.name;
  };
  const steps = [
    () => p.byText(nameOf, 'has the same name'),
    () => p.byText((x) => x.size >= SMALL && x.exact, 'does the same'),
    () => p.spread(),
    () => p.byText((x) => x.size >= SMALL && x.shape, 'does the same but for places in memory'),
    () => p.spread(),
    () => p.byOrder(),
    () => p.spread(),
    () => p.byLikeness(),
    () => p.byOrder(),
    () => p.spread(),
  ];
  for (const step of steps) step();
  const [left, right] = p.about;
  const pairs = [...p.of].map(([from, { to, how }]) => {
    const [s, t] = [left[from], right[to]];
    const state = s.exact === t.exact ? 'same' : s.shape === t.shape ? 'moved' : 'changed';
    return { from, to, state, how, alike: state === 'changed' ? likeness(s, t) : 1 };
  });
  return {
    pairs: pairs.sort((x, y) => x.from - y.from),
    removed: a.functions.filter((f) => !p.of.has(f.index)).map((f) => f.index),
    added: b.functions.filter((f) => !p.taken.has(f.index)).map((f) => f.index),
  };
}
