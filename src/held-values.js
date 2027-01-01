// What the registers of a decompiled program hold where they are read, for src/algorithms.js. A VM moves each operand
// into a register first: `r1 = r5; r2 = 403; r1 = r1 * r2; r2 = r5; r3 = 24; r2 = r2 << r3; r1 = r1 + r2` is a single
// multiplication by 0x1000193, and `r4 = Math.imul` one instruction before its call is still that function.
//
// Every value gets a number, and the same calculation from the same values the same number. Where two ways meet, a
// place is known only if both bring the same value.
const str = JSON.stringify;
const HALF = 0xffff;
const ALL = 0xffffffff;
const MOST = 3e6; // Places that are kept for all blocks together
const ROUNDS = 20; // Loops inside each other need a few
const isPlace = (f) => f[0] === 'var' || f[0] === 'cell';
const u32 = (n) => n >>> 0;
const endsOf = (end) => (end.test ? [...endsOf(end.yes), ...endsOf(end.no)] : [end]);

class Values {
  nodes = []; // { head, parts: values or what a leaf is, product }
  #ids = new Map();
  orders = new Set();
  of(head, ...parts) {
    const key = str([head, ...parts]);
    if (!this.#ids.has(key)) {
      const id = this.nodes.length;
      this.#ids.set(key, id);
      this.nodes.push({ head, parts });
      this.nodes[id].product = this.#productOf(id);
    }
    return this.#ids.get(key);
  }
  // By its name too, because JSON writes NaN, null and undefined all as null, and -0 as 0.
  number(v) {
    return this.of('num', v, Object.is(v, -0) ? '-0' : String(v));
  }
  // The number or text that a value is, or undefined.
  constant(id) {
    const { head, parts } = this.nodes[id];
    return head === 'num' ? parts[0] : undefined;
  }
  // The same word with another sign counts as the same.
  word(id) {
    const { head, parts } = this.nodes[id];
    const by = /^(&|\||>>>)$/.test(head) ? this.constant(parts[1]) : undefined;
    const isBare = head === '&' ? u32(by) === ALL : by === 0;
    return isBare ? this.word(parts[0]) : id;
  }
  // `x * 403 + (x << 24)` as { base: x, factor }. Its parts were there before, so theirs is known.
  #productOf(id) {
    const word = this.word(id);
    if (word !== id) return this.nodes[word].product;
    const itself = { base: id, factor: 1 };
    const { head, parts } = this.nodes[id];
    if (!/^([-+*]|<<)$/.test(head) || parts.length !== 2) return itself;
    const [a, b] = parts.map((p) => this.nodes[p].product);
    const [left, right] = parts.map((p) => this.constant(p));
    const times = ({ base, factor }, by) => ({ base, factor: u32(Math.imul(factor, by)) });
    if (head === '*')
      return Number.isInteger(right) ? times(a, right) : Number.isInteger(left) ? times(b, left) : itself;
    if (head === '<<') return Number.isInteger(right) ? times(a, 1 << right) : itself;
    if (a.base !== b.base) {
      const whole = head === '+' && (this.#ofHalves(parts[0], parts[1]) ?? this.#ofHalves(parts[1], parts[0]));
      return whole?.op === '*' ? { base: whole.base, factor: whole.by } : itself;
    }
    return { base: a.base, factor: u32(head === '+' ? a.factor + b.factor : a.factor - b.factor) };
  }
  // `x & 0xffff` as x, `x >>> 16` as x.
  #half(id, op, by) {
    const { head, parts } = this.nodes[id];
    return head === op && this.constant(parts[1]) === by ? this.word(parts[0]) : null;
  }
  // `(x & 0xffff) * c + (((x >>> 16) * c & 0xffff) << 16)`, as programs without Math.imul multiply, and so with +.
  #ofHalves(low, high) {
    const { base: cut, factor } = this.nodes[high].product;
    const inner = factor === HALF + 1 ? this.#half(cut, '&', HALF) : null;
    if (inner === null) return null;
    const [first, second] = [low, inner].map((id) => this.nodes[id].product);
    const base = this.#half(first.base, '&', HALF);
    if (base !== null && first.factor === second.factor && this.#half(second.base, '>>>', 16) === base)
      return first.factor === 1 ? null : { op: '*', base, by: first.factor };
    const [added, more] = [low, inner].map((id) => this.nodes[id]);
    if (added.head !== '+' || more.head !== '+') return null;
    const [by, above] = [added, more].map(({ parts }) => this.constant(parts[1]));
    const from = this.#half(added.parts[0], '&', HALF);
    const isSum = from !== null && this.#half(more.parts[0], '>>>', 16) === from;
    return isSum && Number.isInteger(by) && Number.isInteger(above)
      ? { op: '+', base: from, by: u32((above << 16) + by) }
      : null;
  }
  // The constant that a sum of two halves adds.
  added(id) {
    const [low, high] = this.nodes[id].parts;
    const whole = this.#ofHalves(low, high) ?? this.#ofHalves(high, low);
    return whole?.op === '+' ? whole.by : null;
  }
  // FNV-1a mixes and then multiplies, FNV-1 the other way round.
  order(head, ids) {
    const heads = ids.map((id) => this.nodes[this.word(id)].head);
    if (head === '*' && heads.includes('^')) this.orders.add('^*');
    if (head === '^' && heads.includes('*')) this.orders.add('*^');
  }
}

/**
 * { blocks, orders }: the blocks of one function with constants in the place of what holds them, with the name of a
 * function where it is called, and a sum of shifts as the product it is. `orders` has '^*' if something was mixed and
 * then multiplied, and '*^'. Null if the function is too large. `given`: Map place -> the constant it always holds.
 */
export function withHeld(blocks, given = new Map()) {
  const all = new Map(blocks.map((b) => [b.id, b]));
  const places = new Set(blocks.flatMap((b) => b.body.map((s) => str(s.to))));
  if (blocks.length * places.size > MOST) return null;
  const values = new Values();
  const { order, comesFrom } = inOrder(blocks, all);
  // What each block leaves behind. A loop needs another round, as its first block begins with what its last one left.
  const after = new Map();
  const beginning = (id) => {
    const [first, ...others] = [...comesFrom.get(id)].map((from) => after.get(from)).filter(Boolean);
    // The first block can be gone back to as well.
    if (!first || id === order[0]) return new Map();
    return others.length ? new Map([...first].filter(([place, v]) => others.every((o) => o.get(place) === v))) : first;
  };
  let isSettled = false;
  for (let round = 0; round < ROUNDS && !isSettled; round++) {
    isSettled = true;
    for (const id of order) {
      const { held } = through(all.get(id), beginning(id), { values, given });
      if (!isEqual(held, after.get(id))) isSettled = false;
      after.set(id, held);
    }
  }
  if (!isSettled) return null;
  // Only what is known in the end counts for the order: before, a loop seems to go on as it began.
  values.orders.clear();
  const out = blocks.map((b) => through(b, beginning(b.id), { values, given }).block);
  return { blocks: out, orders: values.orders };
}

const isEqual = (a, b) => a.size === b?.size && [...a].every(([place, v]) => b.get(place) === v);
/** `order`: the blocks, each after those before it but for the way back in a loop. `comesFrom`: id -> Set of ids. */
function inOrder(blocks, all) {
  const comesFrom = new Map(blocks.map((b) => [b.id, new Set()]));
  const goes = new Map();
  for (const { id, end } of blocks) {
    goes.set(id, endsOf(end).map((e) => e.go).filter((go) => all.has(go))); // prettier-ignore
    for (const go of goes.get(id)) comesFrom.get(go).add(id);
  }
  const seen = new Set();
  const done = [];
  for (const { id: start } of blocks) {
    if (seen.has(start)) continue;
    seen.add(start);
    const open = [[start, 0]];
    while (open.length) {
      const last = open.at(-1);
      const go = goes.get(last[0])[last[1]++];
      if (go === undefined) done.push(open.pop()[0]);
      else if (!seen.has(go)) {
        seen.add(go);
        open.push([go, 0]);
      }
    }
  }
  return { order: done.reverse(), comesFrom };
}

function through(block, before, { values, given }) {
  const held = new Map(before);
  // A formula as { f: with what is known put in, id: its value }.
  const see = (f, isTarget = false) => {
    if (f[0] === 'num') return { f, id: values.number(f[1]) };
    const parts = f.slice(1).map((a) => (Array.isArray(a) ? see(a) : a));
    const g = [f[0], ...parts.map((p) => (p?.f ? p.f : p))];
    if (isTarget) return { f: g };
    if (isPlace(f)) return place(g, parts);
    return calculated(g, parts);
  };
  const place = (g, parts) => {
    const key = str(g);
    if (given.has(key)) return constant(given.get(key));
    if (!held.has(key)) {
      const name = g[0] === 'cell' ? parts[1]?.id : undefined;
      // `Math.imul`: what it is taken from does not matter.
      const isNamed = name !== undefined && typeof values.constant(name) === 'string';
      const id = isNamed ? values.of('member', values.constant(name), key) : values.of('at', block.id, key);
      return { f: g, id };
    }
    const id = held.get(key);
    const v = values.constant(id);
    return v === undefined ? { f: g, id } : constant(v);
  };
  const constant = (v) => ({ f: ['num', v], id: values.number(v) });
  const calculated = (g, parts) => {
    const ids = parts.filter((p) => p?.id !== undefined).map((p) => p.id);
    const makesNumber = g[0] === 'number' || (g[0] === 'call' && g[1] === 'Number');
    const from = makesNumber ? values.constant(ids.at(-1)) : undefined;
    if (from !== undefined && from !== '' && Number.isFinite(Number(from))) return constant(Number(from));
    let [head, given] = [g[0], ids];
    if (head === 'invoke') {
      const { head: kind, parts: named } = values.nodes[ids[0]];
      if (kind === 'member') {
        if (g[1][0] !== 'cell' || g[1][2]?.[1] !== named[0]) g[1] = ['cell', g[2] ?? ['num', 0], ['num', named[0]]]; // prettier-ignore
        if (named[0] === 'imul') [head, given] = ['*', ids.slice(-2)];
      }
    }
    if (head === 'imul' || (head === 'call' && g[1] === 'imul')) [head, given] = ['*', ids.slice(-2)];
    const literals = given === ids ? g.slice(1).filter((x) => !Array.isArray(x)) : [];
    const id = values.of(head, ...given, ...(literals.length ? [str(literals)] : []));
    if (head === '+' || head === '-') {
      const { base, factor } = values.nodes[id].product;
      const by = head === '+' && given.length === 2 ? values.added(id) : null;
      if (by !== null) return { f: ['+', g, ['num', by]], id };
      if (base !== values.word(id)) {
        values.order('*', [base]);
        // As what is multiplied, the sum itself is good enough: only the factor is looked at.
        return { f: ['*', g, ['num', factor]], id: values.of('*', base, values.number(factor)) };
      }
    }
    values.order(head, given);
    return { f: g, id };
  };
  const body = block.body.map((s) => {
    const { f, id } = see(s.f);
    const { f: to } = see(s.to, true);
    // A function of the program, and an instruction that nobody explained, can change every register.
    if (s.wild || s.fn !== undefined) held.clear();
    if (s.flag) held.delete(str(s.flag));
    // An entry at a place that is not known can be any of the list.
    if (to[0] === 'cell' && to[2]?.[0] !== 'num') {
      const start = `["cell",${str(to[1])},`;
      for (const key of held.keys()) if (key.startsWith(start)) held.delete(key);
    }
    held.set(str(to), id);
    return { ...s, to, f };
  });
  const ending = (end) => ({
    ...end,
    ...(end.test && { test: see(end.test).f, yes: ending(end.yes), no: ending(end.no) }),
    ...(end.returns && { returns: see(end.returns).f }),
  });
  return { block: { ...block, body, end: ending(block.end) }, held };
}
