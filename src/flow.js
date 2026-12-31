// Fewer statements: what a decompiler does between the instructions of a machine and code that a person reads.
//
// A statement is { to: place, f: formula }. `kept` ones do something besides, such as calling into the browser; `fn`
// runs a function of the VM; `flag` is a variable that says whether the statement threw; `wild` ones are not explained
// and may read and change everything. Blocks are those of src/structure.js.
import { propertyOf } from './accessors.js';
import { change, evaluate, isOfMath, num, parts, pure, same, sum, UNKNOWN, walk } from './formula.js';
import { CALC, calculate, OTHER } from './shadow.js';

const str = JSON.stringify;
export { num };
export const isNum = (f) => f[0] === 'num' && typeof f[1] === 'number';
const isWord = (f) => f[0] === 'num' && typeof f[1] === 'string';
// A name that is no index: `l['5']` is `l[5]`.
const isName = (f) => isWord(f) && !/^(0|[1-9]\d*)$/.test(f[1]);

// Calculates what is known. Unrolled loops put formulas into formulas, so each part is done once and then known.
const folded = new WeakMap();
export function fold(f) {
  if (!folded.has(f)) {
    const g = foldOne([f[0], ...f.slice(1).map((a) => (Array.isArray(a) ? fold(a) : a))]);
    folded.set(f, g).set(g, g);
  }
  return folded.get(f);
}
const foldOne = (g) => {
  const [op, a, b] = g;
  if (op === '+' && a[0] === '+' && isNum(b)) return sum(a, b);
  if (op === '+' && a[0] === '+' && isWord(b) && isWord(a[2])) return ['+', a[1], num(a[2][1] + b[1])];
  if (op === 'call') {
    const values = g.slice(3);
    if (!values.every((x) => x[0] === 'num') || (g[2][0] !== 'num' && op !== 'fromCharCode' && a !== 'fromCharCode'))
      return g;
    const v = pure(a, g[2][0] === 'num' ? g[2][1] : undefined, values.map((x) => x[1])); // prettier-ignore
    return v === UNKNOWN ? g : num(v);
  }
  if (op === 'pick' && a[0] === 'num') {
    const v = evaluate(g, {});
    return v === UNKNOWN ? g : num(v);
  }
  if (op === 'typeof' && a[0] === 'num') return num(evaluate(g, {}));
  if (op === 'char' && isWord(a) && isNum(b)) return num(a[1].charCodeAt(b[1]));
  if (!CALC[op] || !parts(g).every((x) => x[0] === 'num')) return g;
  const v = calculate(op, ...parts(g).map((x) => x[1]));
  return v === OTHER ? g : num(v);
};

// What only takes numbers or letters. Every other method can look into a whole list or object that it gets, such as
// join(), slice(), indexOf() or JSON.stringify().
const OF_LETTERS = /^(charCodeAt|codePointAt|charAt|substring|substr|fromCharCode|fromCodePoint|parseInt|parseFloat)$/;
const takesLists = ([op, name]) =>
  /^(invoke|in|new|spread|copy|rest|text)$/.test(op) || (op === 'call' && !OF_LETTERS.test(name) && !isOfMath(name));
// These give a list that nobody else has.
const NEW_LISTS =
  /^(concat|slice|splice|map|filter|flat|flatMap|split|toReversed|toSorted|toSpliced|with|keys|values|entries|getOwnPropertyNames)$/;
// And these a text, which is no list at all.
const TEXTS =
  /^(join|String|stringify|toString|charAt|fromCharCode|fromCodePoint|substring|substr|repeat|padStart|padEnd|trim|toUpperCase|toLowerCase|toFixed|replace|replaceAll)$/;
const makesList = ([op, name]) => op === 'text' || (op === 'call' && (NEW_LISTS.test(name) || TEXTS.test(name)));
const isPlace = (f) => f[0] === 'var' || f[0] === 'cell' || f[0] === 'object';
// The lists and objects that a formula looks into as a whole, as far as it names them.
export const wholeOf = (g) => (takesLists(g) ? parts(g).filter(isPlace) : []);

// Which places can be the same one. `own`: the lists that only the interpreter itself can reach, such as its
// registers;
// what the program does with objects never touches those.
export class Places {
  // `shared`: variables of the interpreter that other runs of it use as well.
  // `showsSame(a, b)`: whether two lists are views of the same bytes.
  constructor(own = new Set(), shared = new Set(), showsSame = () => false) {
    this.own = own;
    this.shared = shared;
    this.showsSame = showsSame;
    this.moving = new Set();
  }
  /** Notes which variables get a list that can have another name: any value but a new list. */
  see(statements) {
    for (const { to, f } of statements) if (to[0] === 'var' && f[0] !== 'fresh') this.moving.add(to[1]);
  }
  /** Notes formulas that had the same list from the beginning, `const L = K`. */
  haveOneList(formulas) {
    for (const [op, name] of formulas) if (op === 'var') this.moving.add(name);
  }
  // Whether two formulas can stand for the same list.
  isOneList(a, b) {
    if (same(a, b)) return true;
    if (makesList(a) || makesList(b)) return false;
    if (this.own.has(str(a)) || this.own.has(str(b))) return false;
    return !(a[0] === 'var' && b[0] === 'var') || this.moving.has(a[1]) || this.moving.has(b[1]);
  }
  isOwn(p) {
    return p[0] === 'cell' ? this.own.has(str(p[1])) : !this.shared.has(p[1]);
  }
  mayBe(a, b) {
    if (a[0] !== b[0]) return false;
    if (a[0] === 'var') return a[1] === b[1];
    if (a[0] !== 'cell') return false;
    if (this.showsSame(a[1], b[1])) return true;
    const [one, other] = [propertyOf(a[2]), propertyOf(b[2])];
    if (one[0] === 'num' && other[0] === 'num' && String(one[1]) !== String(other[1])) return false;
    if (!this.isOneList(a[1], b[1])) return false;
    // An index is not the word "length", and a calculated name can be anything.
    const index = (key) => key[0] === '+' || isNum(key) || (key[0] === 'cell' && same(key[2], num('length')));
    return !(isName(one) && index(other)) && !(isName(other) && index(one));
  }
  // Whether what is written to `to` can change what `g` holds. An entry behind the end makes its list longer, and a
  // shorter list has lost its last entries. `f`: what is written, if that is known.
  changes(to, g, f) {
    if (this.mayBe(to, g)) return true;
    if (g[0] !== 'cell' || to[0] !== 'cell' || !this.mayBe(['cell', to[1], g[2]], g)) return false;
    if (same(g[2], num('length'))) return !isName(to[2]) && !isInFront(to);
    return same(to[2], num('length')) && !isName(g[2]) && !(f && isLonger({ to, f }));
  }
  // Whether `g` is a call that looks into the list that is written to. next() looks into one that it does not name.
  isInside(to, g) {
    if (to[0] === 'cell' && wholeOf(g).some((list) => this.showsSame(to[1], list))) return true;
    if (to[0] === 'cell' && g[0] === 'call' && g[1] === 'next') return !this.isOwn(to);
    return to[0] === 'cell' && wholeOf(g).some((list) => this.isOneList(to[1], list));
  }
  mentions(f, to) {
    return [...walk(f)].some((g) => this.mayBe(g, to));
  }
  // Whether a formula has another value after something is written to `to`.
  isStale(f, { to, f: value }) {
    return [...walk(f)].some((g) => this.changes(to, g, value) || this.isInside(to, g));
  }
  // Whether a call in a statement looks into the list that another one writes to.
  looksInto(s, { to }) {
    return [s.f, s.to].some((f) => [...walk(f)].some((g) => this.isInside(to, g)));
  }
  // Whether a statement reads a place that `to` may be.
  reads(s, to) {
    return this.mentions(s.f, to) || (s.to[0] === 'cell' && (this.mentions(s.to[1], to) || this.mentions(s.to[2], to)));
  }
}

// `list[list.length - 2]`: a write there leaves the length as it is.
const isInFront = ([, list, [op, from, by]]) =>
  op === '+' && isNum(by) && by[1] < 0 && same(from, ['cell', list, num('length')]);
// `list.length += 2`
export const isLonger = ({ to, f }) =>
  to[0] === 'cell' &&
  same(to[2], num('length')) &&
  f[0] === '+' &&
  same(f[1], to) &&
  isNum(f[2]) &&
  Number.isInteger(f[2][1]) &&
  f[2][1] > 0;

// `what` becomes `by`. With `onlyInside` the formula itself stays: the target of a statement is no reading.
export const swap = (f, what, by, onlyInside) =>
  onlyInside
    ? [f[0], ...f.slice(1).map((a) => (Array.isArray(a) ? swap(a, what, by) : a))]
    : change(f, (g) => (same(g, what) ? by : g));

// Puts effects that all happen at once into an order. What would read a place that was just changed goes through a
// helper variable. A call that looks into a whole list does not say how it was then. It stays where the trace has it,
// before or behind what is written into that list.
export function inOrder(effects, helper, places) {
  const out = [];
  let left = [...effects];
  const isFree = (e, at) =>
    !left.some((o) => o !== e && places.reads(o, e.to)) &&
    !left.slice(0, at).some((o) => places.looksInto(o, e) || places.looksInto(e, o));
  while (left.length) {
    const free = left.find(isFree);
    if (free) {
      out.push(free);
      left = left.filter((e) => e !== free);
      continue;
    }
    const [e] = left;
    const saved = helper();
    const swapped = left.map((o) => (o === e ? o : { to: swap(o.to, e.to, saved, true), f: swap(o.f, e.to, saved) }));
    if (!swapped.some((o) => o !== e && places.reads(o, e.to))) {
      out.push({ to: saved, f: e.to });
      left = swapped;
      continue;
    }
    // One that only may read the place has no part to replace, so what it reads is calculated before. A call in it that
    // looks into the list as it is behind the write, `[l[0], Math.max(...m)]`, has to wait, and only the entry does
    // not.
    const early = (f) => {
      if (!places.mentions(f, e.to)) return f;
      if (!places.mayBe(f, e.to) && places.looksInto({ f, to: [] }, e))
        return [f[0], ...f.slice(1).map((a) => (Array.isArray(a) ? early(a) : a))];
      const name = helper();
      out.push({ to: name, f });
      return name;
    };
    left = left.map((o) => {
      if (o === e || !places.reads(o, e.to)) return o;
      return { to: o.to[0] === 'cell' ? ['cell', early(o.to[1]), early(o.to[2])] : o.to, f: early(o.f) };
    });
  }
  return out;
}

// The addresses of the instructions that several statements were made of, each once.
export const madeOf = (...parts) => [...new Set(parts.flatMap((p) => p.pcs ?? []))];
export const endsOf = (end) => (end.test ? [...endsOf(end.yes), ...endsOf(end.no)] : [end]);

// Joins blocks that always follow each other.
export function join(blocks, entry) {
  const all = new Map(blocks.map((b) => [b.id, b]));
  const into = new Map([[entry, 1]]);
  for (const e of blocks.flatMap((b) => endsOf(b.end)))
    if (e.go !== undefined) into.set(e.go, (into.get(e.go) ?? 0) + 1);
  for (const id of [...all.keys()]) {
    const b = all.get(id);
    while (b && b.end.go !== undefined && b.end.go !== b.id && into.get(b.end.go) === 1) {
      const next = all.get(b.end.go);
      if (!next) break;
      all.delete(next.id);
      b.body.push(...next.body);
      b.end = next.end;
    }
  }
  return [...all.values()];
}

const isFixed = (p) => p[0] === 'var' || (p[0] === 'cell' && p[2][0] === 'num');
const inputs = new WeakMap();
// The places that a formula reads, as [its text, place]. Each formula is asked in every round, and never changes.
function inputsOf(f) {
  if (!inputs.has(f)) inputs.set(f, [...walk(f)].filter((g) => g[0] === 'var' || g[0] === 'cell').map((g) => [str(g), g])); // prettier-ignore
  return inputs.get(f);
}
const addInputs = (f, all) => {
  for (const [key, g] of inputsOf(f)) all.set(key, g);
};
const size = (f) => [...walk(f)].length;
const count = (f, p) => [...walk(f)].filter((g) => same(g, p)).length;
const countEnd = (end, p) =>
  end.test ? count(end.test, p) + countEnd(end.yes, p) + countEnd(end.no, p) : end.returns ? count(end.returns, p) : 0;
const isHelper = (f) => f[0] === 'var' && /^t\d+$/.test(f[1]);
const isTiny = (f) => f[0] === 'num' || f[0] === 'guest' || isHelper(f);

// Every place that any statement names. One that is not explained may use and change all of them.
function placesIn(functions) {
  const all = new Map();
  const see = (f) => addInputs(f, all);
  const ending = (end) => {
    if (end.test) [see(end.test), ending(end.yes), ending(end.no)];
    if (end.returns) see(end.returns);
  };
  for (const b of [...functions.values()].flat()) {
    for (const s of b.body) [see(s.f), see(s.to)];
    ending(b.end);
  }
  return all;
}

// What each function reads and writes, with everything it runs.
function summaries(functions) {
  const all = new Map();
  const everything = placesIn(functions);
  for (const [id, blocks] of functions) {
    const s = { reads: new Map(), writes: new Map(), runs: new Set() };
    const read = (f) => addInputs(f, s.reads);
    for (const b of blocks) {
      for (const o of b.body) {
        if (o.fn !== undefined) s.runs.add(o.fn);
        if (o.wild) for (const [k, g] of everything) [s.reads.set(k, g), s.writes.set(k, g)];
        read(o.f);
        if (o.to[0] === 'cell') [o.to[1], o.to[2]].forEach(read);
        s.writes.set(str(o.to), o.to);
      }
      const ending = (end) => {
        if (end.test) [read(end.test), ending(end.yes), ending(end.no)];
        if (end.returns) read(end.returns);
      };
      ending(b.end);
    }
    all.set(id, s);
  }
  for (let changed = true; changed;) {
    changed = false;
    for (const s of all.values()) {
      const before = s.reads.size + s.writes.size;
      for (const id of s.runs) {
        for (const [k, g] of all.get(id)?.reads ?? []) s.reads.set(k, g);
        for (const [k, g] of all.get(id)?.writes ?? []) s.writes.set(k, g);
      }
      if (s.reads.size + s.writes.size !== before) changed = true;
    }
  }
  return all;
}

// Which places are read before they are written, from the beginning of each block on. A function of the VM needs what
// it
// reads itself and what is read after any of its calls. Gives Map id -> { live, after }.
function liveness(functions, entry) {
  const needs = new Map([...functions.keys()].map((id) => [id, new Map()])); // What it finds has to be right
  const leaves = new Map([...functions.keys()].map((id) => [id, new Map()])); // What is read after it ended
  const all = new Map();
  const everything = placesIn(functions);
  const total = () => [...needs.values(), ...leaves.values()].reduce((sum, m) => sum + m.size, 0);
  for (let before = -1; before !== total();) {
    before = total();
    for (const [id, blocks] of functions) {
      all.set(id, livenessOf(blocks, { needs, leaves, atEnd: leaves.get(id), everything }));
      for (const [k, g] of all.get(id).live.get(id === 'main' ? entry : id)) needs.get(id).set(k, g);
    }
  }
  return { all, needs, leaves, everything };
}
// What each function of the VM finds in registers and memory, and what it leaves there that is read afterwards. They
// share both with whoever calls them, so these are their parameters and results: Map id -> { takes, gives }.
export function interfaces(functions, entry) {
  const { needs, leaves, everything } = liveness(functions, entry);
  const about = summaries(functions);
  const out = new Map();
  for (const [id, blocks] of functions) {
    if (id === 'main') continue;
    const { live } = livenessOf(blocks, { needs, leaves, atEnd: new Map(), everything });
    // In the order in which the program names them
    const gives = [...everything].filter(([k]) => leaves.get(id).has(k) && about.get(id).writes.has(k));
    // What only has to survive the call is no parameter.
    const takes = [...everything].filter(([k]) => live.get(id).has(k) && about.get(id).reads.has(k));
    out.set(id, { takes: takes.map(([, g]) => g), gives: gives.map(([, g]) => g) });
  }
  return out;
}
function livenessOf(blocks, { needs, leaves, atEnd, everything }) {
  const live = new Map(blocks.map((b) => [b.id, new Map()]));
  const after = (end) => {
    if (end.test) {
      const out = after(end.yes);
      for (const [k, g] of after(end.no)) out.set(k, g);
      addInputs(end.test, out);
      return out;
    }
    if (end.back) return new Map(atEnd);
    const out = new Map(live.get(end.go) ?? []);
    if (end.returns) addInputs(end.returns, out);
    return out;
  };
  const over = (s, out) => {
    if (s.fn !== undefined) {
      for (const [k, g] of out) leaves.get(s.fn)?.set(k, g);
      out.clear();
      for (const [k, g] of needs.get(s.fn) ?? []) out.set(k, g);
      return;
    }
    if (isFixed(s.to)) out.delete(str(s.to));
    if (s.flag) out.delete(str(s.flag));
    if (s.wild) for (const [k, g] of everything) out.set(k, g);
    addInputs(s.f, out);
    if (s.to[0] === 'cell') [s.to[1], s.to[2]].forEach((f) => addInputs(f, out));
  };
  for (let changed = true; changed;) {
    changed = false;
    for (const b of [...blocks].reverse()) {
      const out = after(b.end);
      for (const s of [...b.body].reverse()) over(s, out);
      if (out.size === live.get(b.id).size) continue;
      live.set(b.id, out);
      changed = true;
    }
  }
  return { after, live };
}

// Writes a value where it is used, if that is once and nothing it was made of changes in between, and drops what
// nobody
// reads. `functions`: Map id -> blocks, with the one called main beginning at `entry`. Changes the blocks and gives
// which
// places main finds when it starts. `takes`: Map id -> the parameters of a function that has variables of its own.
export function shorten(functions, places, entry, takes = new Map()) {
  places.see([...functions.values()].flat().flatMap((b) => b.body));
  dropUseless(functions, places);
  for (let round = 0; round < 300; round++) {
    const about = summaries(functions);
    const { all, needs } = liveness(functions, entry);
    for (const [id, s] of about) for (const k of s.reads.keys()) if (!needs.get(id).has(k)) s.reads.delete(k);
    let changed = false;
    for (const [id, blocks] of functions) {
      for (const b of blocks) if (shortenBlock(b, all.get(id).after, about, places)) changed = true;
    }
    if (!changed) break;
  }
  const { needs } = liveness(functions, entry);
  const live = new Map(needs.get('main'));
  for (const [id, those] of takes) {
    const own = new Set(those.map(str));
    for (const [k, g] of needs.get(id)) if (!own.has(k)) live.set(k, g);
  }
  return live;
}

// `[]`, `{}` or `new Array(4)`: making one does nothing else.
const isNewObject = ([op, about, length, ...more]) =>
  op === 'fresh' || (op === 'new' && same(about, ['global', 'Array']) && !more.length && (!length || isNum(length)));
// The variables that only ever hold objects which the program has just made itself, and nothing from before it began.
function holdersOfNew(statements, places, live) {
  const holders = new Map(); // Text of a variable -> whether that holds for all that is put there
  for (const { to, f, fn, flag } of statements) {
    if (to[0] !== 'var') continue;
    const isNew = fn === undefined && !flag && isNewObject(f) && places.isOwn(to) && !live.has(str(to));
    holders.set(str(to), isNew && (holders.get(str(to)) ?? true));
  }
  return new Set([...holders].filter(([, isNew]) => isNew).map(([key]) => key));
}
// Drops what is only calculated for itself, such as a counter that nothing asks: junk code looks like that.
function dropUseless(functions, places) {
  dropUnseen(functions, places, null);
}
/**
 * The same, and an object that nothing looks at goes with all that was put into it, such as the bytes that a number
 * was made of. `stays`: Set of statements that are not dropped, or null if all such objects stay. `live`: the places
 * that have to be right when the program begins, from shorten(). Gives whether anything went.
 */
export function dropUnseen(functions, places, stays, live) {
  const blocks = [...functions.values()].flat();
  const statements = blocks.flatMap((b) => b.body);
  if (statements.some((s) => s.wild)) return false;
  const holders = stays ? holdersOfNew(statements, places, live) : new Set();
  const isInNew = ({ to, f }) =>
    to[0] === 'cell' && holders.has(str(to[1])) && to[2][0] === 'num' && (to[2][1] !== 'length' || isNum(f));
  const canGo = (s) => {
    if (s.flag || s.fn !== undefined || stays?.has(s)) return false;
    if (s.to[0] === 'var' && holders.has(str(s.to))) return true;
    return !s.kept && isFixed(s.to) && (places.isOwn(s.to) || isInNew(s));
  };
  // Whether anything asks for what a statement writes. An entry of a new object is only found by who has the object.
  const isWanted = (s) =>
    isInNew(s) ? wanted.has(str(s.to[1])) : [...wanted.values()].some((g) => places.mayBe(g, s.to));
  const wanted = new Map();
  const want = (f) => addInputs(f, wanted);
  const ending = (end) => {
    if (end.test) [want(end.test), ending(end.yes), ending(end.no)];
    if (end.returns) want(end.returns);
  };
  for (const b of blocks) ending(b.end);
  let left = statements;
  for (let before = -1; before !== left.length;) {
    before = left.length;
    left = left.filter((s) => {
      if (canGo(s) && !isWanted(s)) return true;
      want(s.f);
      if (s.to[0] === 'cell') s.to.slice(1).forEach(want);
      return false;
    });
  }
  const useless = new Set(left);
  if (useless.size) for (const b of blocks) b.body = b.body.filter((s) => !useless.has(s));
  return useless.size > 0;
}
// `if (a) x = b; else x = c;` is one statement, whatever instructions it was made of. Gives whether it found any.
export function gatherChoices(blocks, entry) {
  const all = new Map(blocks.map((b) => [b.id, b]));
  const into = new Map([[entry, 1]]);
  for (const e of blocks.flatMap((b) => endsOf(b.end)))
    if (e.go !== undefined) into.set(e.go, (into.get(e.go) ?? 0) + 1);
  // What a side does besides going on: one value for one place.
  const sideOf = (end) => {
    const b = into.get(end.go) === 1 && end.go !== entry ? all.get(end.go) : null;
    const [s, ...more] = b?.body ?? [];
    const isPlain = s && !more.length && !s.kept && !s.flag && s.fn === undefined && s.to[0] === 'var';
    const isRegister = s && !more.length && !s.kept && !s.flag && s.fn === undefined && isFixed(s.to);
    return (isPlain || isRegister) && b.end.go !== undefined && b.end.go !== b.id ? { ...s, goes: b.end.go } : null;
  };
  let changed = false;
  for (const b of blocks) {
    const { test, yes, no } = b.end;
    if (!test || yes.go === undefined || no.go === undefined || yes.go === no.go) continue;
    const [a, c] = [sideOf(yes), sideOf(no)];
    if (!a || !c || a.goes !== c.goes || !same(a.to, c.to) || size(a.f) + size(c.f) > 40) continue;
    const f = same(c.f, test) ? ['&&', test, a.f] : same(a.f, test) ? ['||', test, c.f] : ['?', test, a.f, c.f];
    b.body.push({ to: a.to, f, pc: a.pc, pcs: madeOf(b.end, a, c) });
    b.end = { go: a.goes };
    changed = true;
  }
  return changed;
}
function shortenBlock(b, after, about, places) {
  const live = after(b.end);
  const wanted = (set, p) => [...set.values()].some((q) => places.mayBe(q, p));
  let changed = false;
  for (let n = b.body.length - 1; n >= 0; n--) {
    const s = b.body[n];
    if (!isFixed(s.to) || !places.isOwn(s.to)) continue;
    const seen = usesOf(b, n, about, places);
    const inEnd = seen.ended ? 0 : countEnd(b.end, s.to);
    const later = seen.hidden || (!seen.ended && (wanted(live, s.to) || inEnd > 0));
    const total = seen.uses.reduce((t, u) => t + u.times, 0);
    if (!total && !later) {
      // To make an object does nothing else.
      if (s.kept && s.f[0] !== 'fresh') b.body[n] = { ...s, to: ['unused'] };
      else b.body.splice(n, 1);
      changed = true;
      continue;
    }
    if (s.flag) continue;
    const here = !later && total === 1;
    const fits = seen.uses.length > 0 && seen.uses.every((u) => u.clear) && size(s.f) < 60;
    // A call has to stay where it is, so it can only move into the very next statement.
    const next =
      s.kept &&
      !s.wild &&
      here &&
      seen.uses[0]?.k === n + 1 &&
      s.fn === undefined &&
      canHold(b.body[n + 1], s.to, places, s.f[0] === 'fresh');
    if (fits && (next || (!s.kept && (isTiny(s.f) || here)))) {
      for (const { k } of seen.uses) {
        const o = b.body[k];
        b.body[k] = {
          ...o,
          to: fold(swap(o.to, s.to, s.f, true)),
          f: fold(swap(o.f, s.to, s.f)),
          ...(s.kept && { kept: true }),
          pcs: madeOf(s, o),
        };
      }
      if (!later) b.body.splice(n, 1);
      changed = true;
      continue;
    }
    const isElsewhere = seen.ended || seen.hidden || !seen.clear || total;
    if (isElsewhere || !inEnd || (s.kept && !canReturn(b, n, places))) continue;
    if (b.end.test && inEnd === count(b.end.test, s.to) && (inEnd === 1 || isTiny(s.f))) {
      const still = [b.end.yes, b.end.no].some((e) => wanted(after(e), s.to));
      if (still && !isTiny(s.f)) continue;
      b.end.test = condition(fold(swap(b.end.test, s.to, s.f)));
      b.end.pcs = madeOf(s, b.end);
      if (!still) b.body.splice(n, 1);
      changed = true;
    } else if (
      b.end.returns &&
      (inEnd === 1 || s.f[0] === 'num') &&
      !(seen.isShared && isBehindCall([b.end.returns], s.to))
    ) {
      b.end.returns = fold(swap(b.end.returns, s.to, s.f));
      b.end.pcs = madeOf(s, b.end);
      b.body.splice(n, 1);
      changed = true;
    }
  }
  return changed;
}
// Whether the call of the last statement can stand in what the block returns: nothing there may be looked up before it
// that it could change.
function canReturn({ body, end }, n, places) {
  const s = body[n];
  if (n < body.length - 1 || s.wild || s.fn !== undefined || !end.returns || !/^(call|invoke)$/.test(s.f[0]))
    return false;
  return isInTurn([end.returns], s.to, places);
}
const FIRST_ONLY = new Set(['?', '&&', '||']); // The other sides are only worked out sometimes
// What is worked out before a place when these formulas are, one after the other: null if the place is not always
// reached, nothing if it is not in them.
function workedOutBefore(formulas, place) {
  const before = [];
  for (const f of formulas) {
    if (same(f, place)) return before;
    const inside = parts(f);
    const isSure = !FIRST_ONLY.has(f[0]);
    const found = workedOutBefore(isSure ? inside : inside.slice(0, 1), place);
    if (found) return [...before, ...found];
    if (found === null || (!isSure && inside.slice(1).some((g) => count(g, place)))) return null;
    before.push(f);
  }
  return undefined;
}
// Whether a call can stand where its result is used: it is always made there, and nothing is looked up before it that
// it could change.
function isInTurn(formulas, place, places) {
  const before = workedOutBefore(formulas, place);
  if (!before) return false;
  const isLeft = (g) => (isPlace(g) ? places.isOwn(g) || isStandard(g) : g[0] !== 'invoke' && !wholeOf(g).length);
  return before.every((f) => [...walk(f)].every(isLeft));
}
// Whether a call can move into the next statement: nothing there may be done or looked up before it that it could
// change.
function canHold(o, place, places, isNew) {
  // `{}.x = 1` is no JavaScript, and the object would be lost.
  if (isNew && count(o.to, place)) return false;
  // To make an object changes nothing, but where it is made only sometimes, or one for all, is not looked into.
  const target = o.to[0] === 'cell' ? o.to.slice(1) : [];
  if (!isNew && !isInTurn([...target, o.f], place, places)) return false;
  if (!o.kept) return true;
  if (o.fn !== undefined || o.flag || !/^(call|invoke)$/.test(o.f[0])) return false;
  const inner = parts(o.f).flatMap((f) => [...walk(f)]).filter((f) => !isStandard(f)); // prettier-ignore
  return !inner.some(
    (g) => /^(call|invoke)$/.test(g[0]) || (inputsOf(g).some(([, x]) => !places.isOwn(x)) && !same(g, place)),
  );
}
const isStandard = (f) => f[0] === 'cell' && f[1][0] === 'global'; // Math.imul is always the same
const READING = new Set(
  'at charAt charCodeAt codePointAt concat fromCharCode fromCodePoint includes indexOf join lastIndexOf slice substr substring'.split(' '),
); // prettier-ignore
// Whether something that can change others runs before one of the places where `place` stands in these formulas.
function isBehindCall(formulas, place) {
  let isCalled = false;
  const isIn = (f) => {
    if (same(f, place)) return isCalled;
    const found = parts(f).some(isIn);
    if (f[0] === 'invoke' || f[0] === 'new' || (f[0] === 'call' && !READING.has(f[1]) && !isOfMath(f[1])))
      isCalled = true;
    return found;
  };
  return formulas.some(isIn);
}
// Where the value of statement n is used until its place gets another one. `clear`: nothing it was made of has
// changed
// up to there. `hidden`: it is used in a way that cannot be replaced.
function usesOf(b, n, about, places) {
  const s = b.body[n];
  const isInput = (g) => (g[0] === 'cell' && !isStandard(g)) || g[0] === 'var' || wholeOf(g).length > 0;
  const inputs = [...walk(s.f)].filter(isInput);
  const shared = inputs.some((g) => (isPlace(g) ? !places.isOwn(g) : true));
  const out = { uses: [], ended: false, clear: true, hidden: false, isShared: shared };
  for (let k = n + 1; k < b.body.length && !out.ended; k++) {
    const o = b.body[k];
    const times = count(o.f, s.to) + (o.to[0] === 'cell' ? count(o.to[1], s.to) + count(o.to[2], s.to) : 0);
    const run = o.fn !== undefined ? about.get(o.fn) : null;
    if (run && [...run.reads.values()].some((g) => places.mayBe(g, s.to))) out.hidden = true;
    if (o.wild || (!times && places.reads(o, s.to))) out.hidden = true;
    const isLate = () => shared && o.kept && isBehindCall([...(o.to[0] === 'cell' ? o.to.slice(1) : []), o.f], s.to);
    if (times) out.uses.push({ k, times, clear: out.clear && !isLate() });
    const writes = [o.to, ...(o.flag ? [o.flag] : []), ...(run?.writes.values() ?? [])];
    const spoils = (w, g) => places.changes(w, g, w === o.to ? o.f : undefined) || places.isInside(w, g);
    if (writes.some((w) => inputs.some((g) => spoils(w, g)))) out.clear = false;
    if (o.wild || (o.kept && shared && o.f[0] !== 'fresh')) out.clear = false;
    if (same(o.to, s.to)) out.ended = true;
    else if (writes.some((w) => places.mayBe(w, s.to))) out.clear = false;
  }
  return out;
}
// How long a new list is that is only filled and then passed on: `new Array(3)`, or `[]` with an entry at each place.
function lengthOfNew(f, entries) {
  if (f[0] === 'call' && f[1] === 'Array') return f.length === 4 && isNum(f[3]) && f[3][1] <= 64 ? f[3][1] : null;
  if (f[0] !== 'fresh' || f[1] !== 'array' || f.length > 2) return null;
  const filled = new Set(entries.map((o) => o.to[2][1]));
  const isFull = entries.length <= 64 && Array.from({ length: filled.size }, (_, n) => n).every((n) => filled.has(n));
  return isFull ? filled.size : null;
}
// Arguments that are put into a new array for apply(), or for `f(...list)`, become the arguments of a call. Gives
// whether it changed anything; the entries of such an array are then like variables.
export function gatherArguments(blocks, places) {
  let changed = false;
  for (const b of blocks) {
    for (const s of [...b.body]) {
      const { to: t, f } = s;
      if (!isHelper(t) || !(f[0] === 'fresh' || (f[0] === 'call' && f[1] === 'Array'))) continue;
      const others = b.body.slice(b.body.indexOf(s) + 1);
      const isEntry = (o) => o.to[0] === 'cell' && same(o.to[1], t) && isNum(o.to[2]) && !count(o.f, t);
      const user = others.find((o) => count(o.f, t));
      const isInEnd = !user && !!b.end.returns; // `return f(...list)`
      const last = user ? others.indexOf(user) : isInEnd ? others.length : -1;
      const whole = user ? user.f : b.end.returns;
      const entries = others.filter(isEntry);
      if (last < 0 || !entries.every((o) => others.indexOf(o) < last)) continue;
      const length = lengthOfNew(f, entries);
      if (length === null) continue;
      const applies = (g) => g[0] === 'call' && g[1] === 'apply' && g.length === 5 && same(g[4], t);
      const spreads = (g) =>
        (g[0] === 'invoke' || (g[0] === 'call' && g[1] === 'call')) && same(g.at(-1), ['spread', t]);
      const passes = (g) => applies(g) || spreads(g);
      if (![...walk(whole)].some(passes)) continue;
      const formulas = blocks.flatMap((x) => x.body.flatMap((o) => [o.f, o.to]));
      const uses = formulas.reduce((sum, g) => sum + count(g, t), 0);
      const atEnds = blocks.reduce((sum, x) => sum + countEnd(x.end, t), 0);
      // Where it is made, filled and passed on, and nowhere else.
      if (uses + atEnds !== entries.length + 2 || atEnds !== Number(isInEnd)) continue;
      const list = Array.from({ length }, (_, n) => {
        const entry = ['cell', t, num(n)];
        return entries.some((o) => same(o.to, entry)) ? entry : num(undefined);
      });
      const passed = change(whole, (g) => {
        if (spreads(g)) return [...g.slice(0, -1), ...list];
        return applies(g) ? ['invoke', g[2], g[3], ...list] : g;
      });
      if (user) user.f = passed;
      else b.end.returns = passed;
      b.body.splice(b.body.indexOf(s), 1);
      places.own.add(str(t));
      changed = true;
    }
  }
  return changed;
}

// Only whether it is true matters.
export const condition = (f) => {
  if (f[0] === 'bool' || (f[0] === 'number' && isYesOrNo(f[1]))) return condition(f[1]);
  // `x ? 1 : 0` asks for x.
  const isAsItIs = f[0] === '?' && f[2][0] === 'num' && f[3][0] === 'num' && f[2][1] === 1 && f[3][1] === 0;
  return isAsItIs ? condition(f[1]) : f;
};
const YES_OR_NO = new Set(['===', '!==', '==', '!=', '<', '>', '<=', '>=', '!', 'bool', 'in', 'instanceof']);
export const isYesOrNo = (f) => YES_OR_NO.has(f[0]) || (f[0] === 'num' && typeof f[1] === 'boolean');
