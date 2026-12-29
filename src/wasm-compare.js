// Which functions of two builds of a WebAssembly module are the same, which changed, and which are new. Numbers of
// functions, globals and places in memory move with every build, so they are not compared as they are: after the
// functions are paired, it is asked whether what they stand for belongs together. What nobody can tell is said.
import { GUESS, Pairing, piecesOf } from './pairing.js';
import { readBody } from './wasm-body.js';
import { callsOf } from './wasm-graph.js';
import { Memory } from './wasm-known.js';
import { signatureOf } from './wasm-names.js';

const SMALL = 8; // Shorter functions look alike without being the same
const PLACE = 1024; // From here on a number can be a place in memory, which moves
const PAGE = 65536;
const LONGEST = 4096; // Bytes behind a place that are compared
// What is calculated with these is no place in memory.
const CALCULATES = /^i32\.(mul|xor|and|rot[lr]|sh[lr]_?[su]?|div_[su]|rem_[su])$/;
// Instructions with the number of something that is numbered anew in each build.
const REFERS = [
  [/^((return_)?call|ref\.func)$/, 'function', 'index'],
  [/^global\./, 'global', 'index'],
  [/^(memory\.init|data\.drop)$/, 'data', 'data'],
  [/^(table\.init|elem\.drop)$/, 'element', 'element'],
];
const ASIDE = new Set(['at', 'end', 'op', 'code', 'align', 'bits']);

const textOf = (v) => {
  if (Array.isArray(v)) return `[${v.map(textOf).join()}]`;
  if (v && typeof v === 'object') return `{${Object.entries(v).map(([k, x]) => `${k}:${textOf(x)}`).join()}}`; // prettier-ignore
  return Object.is(v, -0) ? '-0' : String(v);
};

// What a function does, instruction by instruction: { exact, shape: the same without places in memory, refers?:
// [kind, number], place?, low? }.
function wordsOf(m, f, end) {
  const body = readBody(m, f);
  const isPlace = (n) => n >= PLACE && n < end;
  return body.map((i, n) => {
    const more = Object.fromEntries(Object.entries(i).filter(([key]) => !ASIDE.has(key)));
    const [, kind, key] = REFERS.find(([ops]) => ops.test(i.op)) ?? [];
    if (kind) delete more[key];
    if (/call_indirect$/.test(i.op)) more.type = signatureOf(m.types[i.type]);
    else if (i.params) delete more.type; // What it takes and gives is there as well
    const word = (parts) => `${i.op}${Object.entries(parts).map(([k, v]) => ` ${k}=${textOf(v)}`).join('')}`; // prettier-ignore
    // NaN has many forms, so numbers with a fraction are compared by their bits.
    const exact = word(i.bits === undefined ? more : { bits: i.bits });
    const isAddress = i.op === 'i32.const' && isPlace(i.value) && !CALCULATES.test(body[n + 1]?.op);
    const place = isAddress ? i.value : isPlace(i.offset) ? i.offset : undefined;
    const low = lowPlace(body, n);
    if (place === undefined) return { exact, shape: exact, low, ...(kind && { refers: [kind, i[key]] }) };
    return { exact, shape: word({ ...more, [isAddress ? 'value' : 'offset']: 'place' }), place };
  });
}

// A place below PLACE, where modules that were written by hand often begin their data: { place, isSure }. Most small
// numbers are none, so it only counts what a load adds to its address: `offset=64`, or 64 right before it.
function lowPlace(body, n) {
  const isLoad = (i) => /\.load/.test(i?.op) && Number(i.offset ?? 0) < PLACE;
  const isSmall = (i) => i?.op === 'i32.const' && i.value >= 0 && i.value < PLACE;
  const [i, next, afterNext] = body.slice(n, n + 3);
  if (isSmall(i) && isLoad(next)) return { place: i.value + Number(next.offset ?? 0), isSure: true };
  if (isSmall(i) && i.value && next?.op === 'i32.add' && isLoad(afterNext))
    return { place: i.value + Number(afterNext.offset ?? 0), isSure: false };
  if (!isLoad(i) || !Number(i.offset ?? 0) || isSmall(body[n - 1])) return undefined;
  return { place: Number(i.offset), isSure: false };
}

class Side {
  constructor(m) {
    this.m = m;
    this.memory = new Memory(m);
    // Where the memory ends when the module starts. What is behind it is no place yet.
    const pages = m.memories.map((x) => Number(x.least) * PAGE);
    this.end = Math.max(0, ...pages, ...this.memory.parts.map((p) => p.from + p.bytes.length));
    this.about = m.functions.map((f) => this.#functionOf(f));
    this.places = [...new Set(this.about.flatMap((f) => f.words.flatMap((w) => w.place ?? w.low?.place ?? [])))].sort(
      (a, b) => a - b,
    );
  }
  #functionOf(f) {
    const { m } = this;
    if (f.import) {
      const name = `${f.import.module}.${f.import.name}`;
      return { words: [], calls: [], exact: null, shape: null, size: 0, pieces: new Map(), name, kind: 'import' };
    }
    const words = wordsOf(m, f, this.end);
    const head = `${signatureOf(f)} ${textOf(f.locals)};`;
    const shapes = words.map((w) => w.shape);
    const exported = m.exports.find((e) => e.kind === 'function' && e.index === f.index);
    return {
      words,
      calls: words.flatMap(({ refers }) => (refers?.[0] === 'function' ? refers[1] : [])),
      exact: head + words.map((w) => w.exact).join(';'),
      shape: head + shapes.join(';'),
      size: words.length,
      pieces: piecesOf(shapes),
      name: m.names.functions?.get(f.index) ?? exported?.name,
      kind: 'own',
    };
  }
  // What a global begins with, or where it comes from.
  globalOf(n) {
    const { type, isMutable, mutable, import: from, first } = this.m.globals[n];
    if (from) return { from: `${from.module}.${from.name}` };
    const values = (first ?? []).map(({ at: _, end: _e, code: _c, ...i }) => textOf(i)).join();
    const place = first?.length === 1 && first[0].op === 'i32.const' && first[0].value >= PLACE;
    return { type: `${type} ${isMutable ?? mutable}`, values, place };
  }
  // The bytes from a place to the next one that some function names. What no data was put into is zero.
  bytesAt(place, length) {
    const out = Buffer.alloc(length);
    for (const { from, bytes } of this.memory.parts) {
      const start = Math.max(from, place);
      const end = Math.min(from + bytes.length, place + length);
      if (start < end) out.set(bytes.subarray(start - from, end - from), start - place);
    }
    return out;
  }
  lengthAt(place) {
    let [low, high] = [0, this.places.length];
    while (low < high) {
      const middle = (low + high) >> 1;
      if (this.places[middle] <= place) low = middle + 1;
      else high = middle;
    }
    return Math.min(LONGEST, (this.places[low] ?? this.end) - place, this.end - place);
  }
}

// Whether what two numbers stand for belongs together: 'yes', 'no' or 'unknown'.
class Refers {
  #a;
  #b;
  #to;
  #back;
  #together = new Map(); // "global 3" -> what stands in its place, by pair
  constructor(a, b, pairs) {
    [this.#a, this.#b] = [a, b];
    this.#to = new Map(pairs.map((p) => [p.from, p]));
    this.#back = new Map(pairs.map((p) => [p.to, p]));
  }
  note(kind, x, y, pair) {
    for (const [key, other] of [
      [`a ${kind} ${x}`, y],
      [`b ${kind} ${y}`, x],
    ]) {
      // prettier-ignore
      if (!this.#together.has(key)) this.#together.set(key, []);
      this.#together.get(key).push({ other, pair });
    }
  }
  ask(kind, x, y, pair) {
    if (kind === 'function') return this.#functions(x, y);
    if (kind === 'global') return this.#globals(x, y, pair);
    if (kind === 'data') return this.#data(x, y);
    return this.#elements(x, y);
  }
  #functions(x, y) {
    if (this.#to.get(x)?.to === y) return 'yes';
    const isImport = (side, n) => side.about[n].kind === 'import';
    if (isImport(this.#a, x) || isImport(this.#b, y)) return 'no'; // They have their names
    const isSure = (p) => p && p.how !== GUESS;
    return isSure(this.#to.get(x)) || isSure(this.#back.get(y)) ? 'no' : 'unknown';
  }
  #globals(x, y, pair) {
    const [g, h] = [this.#a.globalOf(x), this.#b.globalOf(y)];
    if (g.from || h.from) return g.from === h.from ? 'yes' : 'no';
    if (g.type !== h.type) return 'no';
    if (g.values !== h.values) {
      if (!g.place || !h.place) return 'no';
      // The end of the stack, for one, is at another place in each build. Then all others have to use it alike.
      const others = [`a global ${x}`, `b global ${y}`].map((key) =>
        (this.#together.get(key) ?? []).filter((o) => o.pair !== pair),
      );
      const isAlike =
        others[0].length && others[0].every((o) => o.other === y) && others[1].every((o) => o.other === x);
      return isAlike ? 'yes' : 'unknown';
    }
    // Several with the same value count in their order.
    const orderOf = (side, n) => {
      const all = [...side.m.globals.keys()].filter((k) => {
        const other = side.globalOf(k);
        return !other.from && other.type === g.type && other.values === g.values;
      });
      return [all.indexOf(n), all.length];
    };
    const [[n, all], [k, most]] = [orderOf(this.#a, x), orderOf(this.#b, y)];
    if (all === most) return n === k ? 'yes' : 'no';
    return 'unknown';
  }
  #data(x, y) {
    const [p, q] = [this.#a.m.data[x], this.#b.m.data[y]];
    return Buffer.compare(p.bytes, q.bytes) ? 'no' : 'yes';
  }
  #elements(x, y) {
    const [p, q] = [this.#a.m.elements[x], this.#b.m.elements[y]].map((e) => e?.values);
    if (!p || p.length !== q?.length) return 'no';
    const answers = p.map((v, n) => {
      const [f, g] = [v, q[n]].map((e) => (e.length === 1 && e[0].op === 'ref.func' ? e[0].index : null));
      return f === null || g === null ? (textOf(v) === textOf(q[n]) ? 'yes' : 'unknown') : this.#functions(f, g);
    });
    return answers.find((x) => x === 'no') ?? answers.find((x) => x === 'unknown') ?? 'yes';
  }
}

/**
 * { pairs: [{ from, to, state, how, alike, numbers, others, open, data }], removed, added }.
 *   same      the same instructions and numbers, and what they stand for belongs together
 *   moved     only `numbers` that can be places in memory are others, and the same stands there
 *   unclear   nothing tells whether `open` belong together, or whether other `data` is a change: places moved, or the
 *             place is a small number that could also be the distance of a field in an object
 *   changed   anything else: other instructions or `numbers`, `others` that are called or read, or other `data` there
 * `numbers`: [{ was, now, isPlace }], `others` and `open`: [{ kind, was, now }], `data`: [{ was, now, bytes }].
 */
export function compareModules(first, second) {
  const [a, b] = [first, second].map((m) => new Side(m));
  const pairing = new Pairing(a.about, b.about);
  pairing.run({ nameOf: (x) => x.name, small: SMALL, moved: 'does the same but for places in memory' });
  const { pairs, ...rest } = pairing.result();
  const refers = new Refers(a, b, pairs);
  const isLike = (p) => p.state !== 'changed';
  const beside = (p) => a.about[p.from].words.map((w, n) => [w, b.about[p.to].words[n]]);
  for (const p of pairs.filter(isLike)) {
    for (const [v, w] of beside(p)) if (v.refers) refers.note(v.refers[0], v.refers[1], w.refers[1], p);
  }
  const differs = new Map(); // Two places -> how many bytes are others there
  const bytesAt = (x, y) => {
    const key = `${x} ${y}`;
    if (!differs.has(key)) {
      const length = Math.max(0, Math.min(a.lengthAt(x), b.lengthAt(y)));
      const [p, q] = [a.bytesAt(x, length), b.bytesAt(y, length)];
      let count = 0;
      for (let n = 0; n < length; n++) if (p[n] !== q[n]) count++;
      differs.set(key, count);
    }
    return differs.get(key);
  };
  // Once data stands somewhere else, nobody knows where a table ends, a place in it can point to what moved, and a
  // number that is the same in both may be no place at all. Then other bytes are told, and prove no change.
  const isPlaceMoved = ([v, w]) => v.place !== undefined && w?.place !== undefined && v.place !== w.place;
  const hasMoved = pairs.some((p) => isLike(p) && beside(p).some(isPlaceMoved));
  const once = (list) => [...new Map(list.map((x) => [textOf(x), x])).values()];
  const told = pairs.map((p) => {
    const [numbers, others, open, data] = [[], [], [], []];
    const maybe = []; // Other bytes at a low number that could be a place
    if (a.about[p.from].kind === 'import') return { ...p, numbers, others, open, data };
    const words = beside(p);
    const isSameLength = words.length === b.about[p.to].words.length;
    const nameOf = (w) => w.exact.split(' ')[0];
    if (!isSameLength || words.some(([v, w]) => nameOf(v) !== nameOf(w))) return { ...p, numbers, others, open, data };
    for (const [v, w] of words) {
      const isPlace = v.place !== undefined && w.place !== undefined;
      if (v.exact !== w.exact) numbers.push({ was: v.exact, now: w.exact, isPlace: isPlace && v.shape === w.shape });
      const bytes = isPlace ? bytesAt(v.place, w.place) : 0;
      if (bytes) data.push({ was: v.place, now: w.place, bytes });
      const low = v.low && v.low.place === w.low?.place ? bytesAt(v.low.place, w.low.place) : 0;
      if (low) {
        (v.low.isSure ? data : maybe).push({ was: v.low.place, now: w.low.place, bytes: low });
      }
      if (!v.refers) continue;
      const [kind, was] = v.refers;
      const [, now] = w.refers;
      const answer = refers.ask(kind, was, now, p);
      if (answer !== 'yes') (answer === 'no' ? others : open).push({ kind, was, now });
    }
    const isChanged =
      p.state === 'changed' || others.length || (data.length && !hasMoved) || numbers.some((x) => !x.isPlace);
    const state = isChanged
      ? 'changed'
      : open.length || data.length || maybe.length
        ? 'unclear'
        : numbers.length
          ? 'moved'
          : 'same';
    return {
      ...p,
      state,
      numbers: once(numbers),
      others: once(others),
      open: once(open),
      data: once([...data, ...maybe]),
    };
  });
  return { pairs: told, ...rest, memory: memoryOf(a, b), tables: tablesOf(first, second, refers) };
}

// Where the memory that both begin with is another one: { bytes, ranges: [[from, to]], unplaced: segments whose place
// is only known when the module runs }.
function memoryOf(a, b) {
  const ranges = [];
  let bytes = 0;
  const edges = [...a.memory.parts, ...b.memory.parts].map((p) => [p.from, p.from + p.bytes.length]);
  let done = 0;
  for (const [from, to] of edges.sort((x, y) => x[0] - y[0])) {
    const start = Math.max(from, done);
    if (start >= to) continue;
    const [p, q] = [a.bytesAt(start, to - start), b.bytesAt(start, to - start)];
    for (let n = 0; n < p.length; n++) {
      if (p[n] === q[n]) continue;
      bytes++;
      const last = ranges.at(-1);
      if (last?.[1] === start + n) last[1]++;
      else ranges.push([start + n, start + n + 1]);
    }
    done = to;
  }
  return { bytes, ranges, unplaced: a.memory.unplaced + b.memory.unplaced };
}

// What a call through a table can reach: { places: of both, others: of these that hold a function that does not belong
// to the other one, isKnown: whether nothing else changes them }.
function tablesOf(first, second, refers) {
  const [a, b] = [first, second].map((m) => callsOf(m).tables);
  let places = 0;
  let others = 0;
  for (let n = 0; n < Math.max(a.length, b.length); n++) {
    const [p, q] = [a, b].map((all) => all[n]?.functions ?? new Map());
    for (const at of new Set([...p.keys(), ...q.keys()])) {
      places++;
      if (!p.has(at) || !q.has(at) || refers.ask('function', p.get(at), q.get(at)) !== 'yes') others++;
    }
  }
  return { places, others, isKnown: [...a, ...b].every((t) => t.isKnown) };
}
