// Which functions of two versions of a program belong together. Knows nothing of the language: what a function does is
// said by src/wasm-compare.js and src/code-compare.js.
//
// A function is { exact, shape, size, pieces, calls, kind }: `exact` is a text that is equal only for equal code,
// `shape` leaves out what moves from build to build, `pieces` counts its short parts, `calls` are the numbers of the
// functions it calls or holds, in their order, and only functions of one `kind` can belong together.
const ALIKE = 0.6; // Of the pieces of two functions that have to be the same for one to be a changed other
const NEAR = 8; // So many of the most alike are looked at
const COMMON = 50; // A piece that so many have says nothing

/** Why two functions were paired when nothing certain speaks for it. */
export const GUESS = 'much alike';

export function piecesOf(list, length = 3) {
  const pieces = new Map();
  for (let n = 0; n + length <= list.length; n++) {
    const key = list.slice(n, n + length).join(';');
    pieces.set(key, (pieces.get(key) ?? 0) + 1);
  }
  return pieces;
}

export function likeness(a, b) {
  let both = 0;
  let all = 0;
  for (const [key, n] of a.pieces) {
    both += Math.min(n, b.pieces.get(key) ?? 0);
    all += n;
  }
  for (const n of b.pieces.values()) all += n;
  return all ? (2 * both) / all : 0;
}

export class Pairing {
  of = new Map(); // Function on the left -> { to, how }
  taken = new Set();
  #queue = [];
  constructor(left, right) {
    this.about = [left, right];
  }
  isFree(x, y) {
    const [left, right] = this.about;
    return !this.of.has(x) && !this.taken.has(y) && left[x].kind === right[y].kind;
  }
  pair(x, y, how) {
    if (!this.isFree(x, y)) return;
    this.of.set(x, { to: y, how });
    this.taken.add(y);
    this.#queue.push(x);
  }
  // Functions that share a text which only one function on each side has.
  byText(read, how) {
    const [left, right] = this.about.map((list, side) => {
      const free = [...list.keys()].filter((n) => (side ? !this.taken.has(n) : !this.of.has(n)));
      const named = free.map((n) => [n, read(list[n])]).filter(([, text]) => text);
      return Map.groupBy(named, ([, text]) => text);
    });
    for (const [text, list] of left) {
      const other = right.get(text);
      if (list.length === 1 && other?.length === 1) this.pair(list[0][0], other[0][0], how);
    }
  }
  // Two functions that are the same call the same functions, one after the other.
  spread() {
    const [left, right] = this.about;
    while (this.#queue.length) {
      const x = this.#queue.pop();
      const [p, q] = [left[x], right[this.of.get(x).to]];
      if (p.calls.length !== q.calls.length) continue;
      const least = p.shape === q.shape ? ALIKE / 2 : ALIKE;
      for (const [n, from] of p.calls.entries()) {
        const to = q.calls[n];
        if (!this.isFree(from, to)) continue;
        const [s, t] = [left[from], right[to]];
        if (s.shape === t.shape || likeness(s, t) >= least) this.pair(from, to, 'called at the same place');
      }
    }
  }
  // The order of functions is kept. What stands between two pairs is compared one by one.
  byOrder() {
    const [left, right] = this.about;
    const pairs = [...this.of].map(([x, { to }]) => [x, to]).sort((p, q) => p[0] - q[0]);
    const edges = [[-1, -1], ...pairs, [left.length, right.length]];
    for (let n = 1; n < edges.length; n++) {
      const [[x0, y0], [x1, y1]] = [edges[n - 1], edges[n]];
      if (y1 <= y0 || x1 - x0 !== y1 - y0) continue;
      for (let x = x0 + 1; x < x1; x++) {
        const y = y0 + x - x0;
        if (this.isFree(x, y) && left[x].shape === right[y].shape) this.pair(x, y, 'at the same place');
      }
    }
  }
  // What is left is compared with everything that is left, the most alike first.
  byLikeness() {
    const [left, right] = this.about;
    const free = right.flatMap((q, y) => (!this.taken.has(y) && q.pieces.size ? [y] : []));
    const holders = new Map(); // Piece -> functions that have it
    for (const y of free) {
      for (const key of right[y].pieces.keys()) {
        if (!holders.has(key)) holders.set(key, []);
        holders.get(key).push(y);
      }
    }
    const found = [];
    for (const [x, p] of left.entries()) {
      if (this.of.has(x) || !p.pieces.size) continue;
      const votes = new Map();
      for (const key of p.pieces.keys()) {
        const list = holders.get(key) ?? [];
        if (list.length <= COMMON) for (const y of list) votes.set(y, (votes.get(y) ?? 0) + 1);
      }
      const best = [...votes].sort((s, t) => t[1] - s[1]).slice(0, NEAR);
      for (const [y] of best) found.push({ x, y, share: likeness(p, right[y]) });
    }
    for (const { x, y, share } of found.sort((s, t) => t.share - s.share)) {
      if (share < ALIKE) break;
      this.pair(x, y, GUESS);
      this.spread();
    }
  }

  /** All of it. `nameOf` gives a name that both versions have, or nothing; functions below `small` say too little. */
  run({ nameOf, small, moved }) {
    this.byText(nameOf, 'has the same name');
    this.byText((x) => x.size >= small && x.exact, 'does the same');
    this.spread();
    this.byText((x) => x.size >= small && x.shape, moved);
    this.spread();
    this.byOrder();
    this.spread();
    this.byLikeness();
    this.byOrder();
    this.spread();
  }
  /** { pairs: [{ from, to, state: 'same' | 'moved' | 'changed', how, alike }], removed, added } */
  result() {
    const [left, right] = this.about;
    const pairs = [...this.of].map(([from, { to, how }]) => {
      const [s, t] = [left[from], right[to]];
      const state = s.exact === t.exact ? 'same' : s.shape === t.shape ? 'moved' : 'changed';
      return { from, to, state, how, alike: state === 'changed' ? likeness(s, t) : 1 };
    });
    return {
      pairs: pairs.sort((x, y) => x.from - y.from),
      removed: [...left.keys()].filter((n) => !this.of.has(n)),
      added: [...right.keys()].filter((n) => !this.taken.has(n)),
    };
  }
}
