// Random programs of an interpreter that keeps what belongs to a call in a list of its own, as src/call-frames.js gets
// them, and what they do when they run: before, with the list, and after, with functions that have parameters.
import { randomFrom } from '../bench/blind/random.js';
import { isNum } from '../src/flow.js';
import { num } from '../src/formula.js';
import { CALC } from '../src/shadow.js';
import { read, readBlocks } from './read-told.js';
import { toldBlocks } from './told-programs.js';

const v = (name) => ['var', name];
const NOTHING = num(undefined);
const STACK = ['object', 'stack'];
const TOP = v('top');
const LENGTH = num('length');
const plus = (f, n) => (n ? ['+', f, num(n)] : f);
const put = (to, f) => ({ to, f });
const said = (...given) => ({ to: ['unused'], f: ['invoke', ['global', 'log'], NOTHING, ...given], kept: true });
const REGISTERS = ['r0', 'r1', 'out'];
const MOST_STEPS = 3000;

// How a VM finds the frame of a call, and what it does to begin and to leave one. `at(n)`: the n-th place of a frame,
// `next(n)` the one of the call that begins. `size` is that of whoever calls.
const WAYS = {
  // The caller moves the base, and moves it back.
  caller: (list) => ({
    at: (n) => ['cell', list, plus(TOP, n)],
    next: (n, { size }) => ['cell', list, plus(TOP, size + n)],
    begin: ({ size }) => [put(TOP, ['+', TOP, num(size)])],
    leave: () => [],
    after: ({ size }) => [put(TOP, ['-', TOP, num(size)])],
  }),
  // All frames are as large, and the function moves it back.
  callee: (list, most) => ({
    at: (n) => ['cell', list, plus(TOP, n)],
    next: (n) => ['cell', list, plus(TOP, most + n)],
    begin: () => [put(TOP, ['+', TOP, num(most)])],
    leave: () => [put(TOP, ['-', TOP, num(most)])],
    after: () => [],
  }),
  // The old base lies in the new frame.
  saved: (list) => ({
    at: (n) => ['cell', list, plus(TOP, n + 1)],
    next: (n, { size }) => ['cell', list, plus(TOP, size + n + 2)],
    begin: ({ size }) => [put(['cell', list, plus(TOP, size + 1)], TOP), put(TOP, ['+', TOP, num(size + 1)])],
    leave: () => [put(TOP, ['cell', list, TOP])],
    after: () => [],
  }),
  // Counted from the end of the list
  end: (list, most) => {
    const length = ['cell', list, LENGTH];
    const at = (n) => ['cell', list, ['+', length, num(n - most)]];
    return {
      at,
      next: null,
      enter: (given) =>
        Array.from({ length: most }, (_, n) => [put(v(`t${n}`), given[n] ?? NOTHING)])
          .flat()
          .concat(
            Array.from({ length: most }, (_, n) => [put(['cell', list, length], v(`t${n}`)), put(length, ['+', length, num(1)])]).flat(), // prettier-ignore
          ),
      begin: () => [],
      leave: () => [put(length, ['-', length, num(most)])],
      after: () => [],
    };
  },
  // A list for each call, and the one of the caller in it
  own: () => ({
    at: (n) => ['cell', v('frame'), ['+', v('from'), num(n)]],
    next: (n) => ['cell', v('t0'), ['+', v('from'), num(n)]],
    begin: () => [put(['cell', v('t0'), num(0)], v('frame')), put(v('frame'), v('t0'))],
    prepare: () => [put(v('t0'), ['fresh', 'array'])],
    leave: () => [put(v('frame'), ['cell', v('frame'), num(0)])],
    after: () => [],
  }),
};
// The list of the interpreter has the same entry under a number and under its text.
const asText = (f) => (f[0] === 'cell' && isNum(f[2]) && Number.isInteger(f[2][1]) ? [...f.slice(0, 2), num(String(f[2][1]))] : f); // prettier-ignore

/** `{ entry, bodies, way }` for a seed */
export function programOf(seed) {
  const { below, pick } = randomFrom(seed);
  const name = pick(Object.keys(WAYS));
  const list = pick([STACK, STACK, v('list')]);
  const functions = Array.from({ length: 1 + below(3) }, (_, n) => ({
    id: `f${n} 0`,
    size: 2 + below(3),
    args: 1 + below(2),
  }));
  const main = { id: 'main 0', size: 2 + below(3), args: 0 };
  const most = Math.max(main.size, ...functions.map((f) => f.size));
  const way = WAYS[name](list, most);
  const isLeaking = !below(12);
  const isInTexts = !below(6);
  const hasMap = !below(3); // It keeps something for each frame in a map
  const makesRoom = !below(4) && name !== 'own' && name !== 'end'; // The list gets as long as each frame needs it
  const fills = !below(3); // An instruction has a loop of its own
  const known = () => ['cell', list, num(below(4))]; // An entry of the list that is found without an address
  const isTree = below(2); // No function calls itself, also not through others
  const constant = () => num(pick([0, 1, 2, 3, 7, 'x', true]));
  const bodies = new Map();
  for (const fn of [main, ...functions]) {
    const isMain = fn === main;
    const place = () =>
      isInTexts && !below(5)
        ? pick([known(), asText(known())])
        : below(3)
          ? way.at(isMain ? below(fn.size) : 1 + below(fn.size - 1))
          : v(pick(REGISTERS));
    const atom = () => pick([constant, place, place, () => v(pick(['u0', 'u1']))])();
    // What another call left behind the frame, or what the caller has
    const strange = () => (name === 'own' ? atom() : way.at(pick([-1, fn.size, fn.size + 1])));
    const formula = () =>
      pick([
        atom,
        () => ['+', atom(), atom()],
        () => [pick(['-', '*', '<', '===', '&']), atom(), atom()],
        () => ['?', atom(), atom(), atom()],
        () => (below(12) ? atom() : strange()),
        () => (below(6) ? atom() : isInTexts && below(2) ? asText(known()) : known()),
      ])();
    const call = () => {
      const to = pick(isTree ? functions.slice(functions.indexOf(fn) + 1) : functions);
      const depth = isMain ? num(1 + below(3)) : ['-', way.at(0), num(1)];
      const given = [depth, ...Array.from({ length: to.args - 1 }, formula)];
      const enter = way.enter
        ? way.enter(given)
        : [...(way.prepare?.() ?? []), ...given.map((f, n) => put(way.next(n, fn), f))];
      const run = { to: v('nothing'), f: NOTHING, fn: to.id };
      return [...enter, ...way.begin(fn), run, ...way.after(fn), ...(below(2) ? [put(place(), v('out'))] : [])];
    };
    // What it asks about its list, and what it passes on in one
    const about = () => {
      const [mine, other] = [name === 'own' ? v('frame') : list, pick([v('t0'), v('args'), v('frame'), num(null)])];
      return pick([
        [pick(['===', '!==', '==', '!=']), ...(below(2) ? [mine, other] : [other, mine])],
        [pick(['!', 'bool', 'typeof']), mine],
        ['<', ['cell', mine, LENGTH], atom()],
      ]);
    };
    const passed = () => {
      const [args, length] = [v('args'), ['cell', v('args'), LENGTH]];
      const all = Array.from({ length: below(3) }, () => [put(['cell', args, length], atom()), put(length, ['+', length, num(1)])]).flat(); // prettier-ignore
      return [put(args, ['fresh', 'array']), ...all, { to: ['unused'], f: ['call', 'apply', ['global', 'log'], NOTHING, args], kept: true }]; // prettier-ignore
    };
    const inMap = () => {
      const [map, key] = [v('map'), name === 'own' ? v('frame') : v('args')];
      const set = { to: ['unused'], f: ['call', 'set', map, key, atom()], kept: true };
      return pick([[set], [put(place(), ['call', 'get', map, key])]]);
    };
    const statements = () =>
      pick([
        ...(hasMap ? [inMap] : []),
        ...(below(4) ? [] : [passed, () => [said(about())]]),
        () => [put(place(), formula())],
        () => [put(place(), formula())],
        () => [said(formula(), atom())],
        () => (isTree && fn === functions.at(-1) ? [said(formula())] : call()),
        () => (isLeaking ? [said(list)] : [put(place(), formula())]),
      ])();
    const count = 2 + below(4);
    const id = (n) => (n ? `${fn.id} ${n}` : fn.id);
    // On to the next block, and sometimes past some
    const goes = (n) => {
      const next = { go: id(n + 2) };
      return below(3) ? next : { test: atom(), yes: next, no: { go: id(n + 2 + below(count - n)) } };
    };
    const blocks = Array.from({ length: count }, (_, n) => {
      const body = Array.from({ length: 1 + below(3) }, statements).flat();
      return { id: id(n + 1), pc: n, body, end: goes(n) };
    });
    // Now and then a loop inside of one instruction, between a block and the next
    const between = (b, test, round) => {
      const [ask, turn] = [`${b.id}@0`, `${b.id}@1`];
      inner.push({ id: ask, pc: b.pc, body: [], end: { test, yes: { go: turn }, no: b.end } });
      inner.push({ id: turn, pc: b.pc, body: round, end: { go: ask } });
      b.end = { go: ask };
    };
    const inner = [];
    if (fills) {
      const [b, k] = [pick(blocks.slice(0, -1)), v('k')];
      if (b.end.go) {
        b.body.push(put(k, num(1)));
        const at = way.at(0);
        const filled = [...at.slice(0, 2), ['+', at[2], k]];
        between(b, ['<', k, num(fn.size)], [put(below(3) ? filled : place(), atom()), put(k, ['+', k, num(1)])]);
      }
    }
    // Now and then once more around
    const from = blocks.at(-1);
    if (!below(3)) {
      const turns = v(`n${bodies.size}`);
      blocks[0].body.unshift(put(turns, num(0)));
      from.body.push(put(turns, ['+', turns, num(1)]));
      if (count > 2) from.end = { test: ['<', turns, num(2)], yes: { go: id(2) }, no: { go: id(count + 1) } };
    }
    const begin = isMain
      ? [
          put(TOP, below(5) ? num(below(2)) : v('base')),
          put(v('frame'), ['fresh', 'array']),
          put(v('from'), num(1)),
          ...(name === 'end' ? way.enter([]) : []),
        ]
      : [];
    const first = { id: id(0), pc: 0, body: begin, end: { go: id(1) } };
    if (!isMain) first.end = { test: ['<', way.at(0), num(1)], yes: { go: id(count + 1) }, no: { go: id(1) } };
    const last = { id: id(count + 1), pc: 99, body: [], end: { returns: formula() } };
    if (!isMain) Object.assign(last, { body: [put(v('out'), formula()), ...way.leave()], end: { back: true } });
    if (makesRoom) {
      const length = ['cell', list, LENGTH];
      const push = [put(['cell', list, length], NOTHING), put(length, ['+', length, num(1)])];
      const room = below(8) ? fn.size + 6 : fn.size;
      between(first, ['<', length, plus(TOP, room)], push);
    }
    const all = [first, ...blocks, last, ...inner];
    // Another way out, which gives something else or does something else
    if (!isMain && !below(3)) {
      const given = () => pick([formula, () => ['call', pick(['indexOf', 'includes']), num('xyz'), atom()], () => ['global', pick(['Math', 'JSON'])], () => num(pick([null, undefined, NaN, 0, -0]))])(); // prettier-ignore
      last.body[0] = put(v('out'), given());
      const other = { id: id(count + 2), pc: 98, body: [put(v('out'), given()), ...way.leave()], end: { back: true } };
      if (!below(4)) other.body.unshift(put(v('r1'), num(1)));
      const from = pick(blocks);
      if (from.end.go) from.end = { test: atom(), yes: { go: other.id }, no: from.end };
      all.push(other);
    }
    bodies.set(isMain ? 'main' : fn.id, all);
  }
  let pc = 0;
  for (const s of [...bodies.values()].flat().flatMap((b) => b.body)) Object.assign(s, { pc: ++pc, pcs: [pc] });
  // Only what main leads to, as the decompiler gives it
  const reached = new Set(['main']);
  for (const id of reached) for (const { fn } of bodies.get(id).flatMap((b) => b.body)) if (fn) reached.add(fn);
  return { entry: main.id, bodies: new Map([...bodies].filter(([id]) => reached.has(id))), way: name };
}

/** What the interpreter began with. `u0` and `u1` came in, so nobody can know them. */
const START = { base: 1, k: 0, r0: 4, r1: 'r', out: 0, top: 0, n0: 0, n1: 0, n2: 0, n3: 0 };
/** The same as src/bin/c1-compare/main.rs of the core reads it. `stack` is object 1. */
const BEGAN = {
  variables: [
    { name: 'list', list: 1 },
    { name: 'map', list: 2, isTaken: true },
    ...Object.entries(START).map(([name, value]) => ({ name, value, ...(name === 'base' && { isGiven: true }) })),
  ],
  maps: [2],
  entries: [{ object: 1, key: 'length', value: 0 }],
  objects: [{ name: 'stack', object: 1 }],
};
const nameOf = (id) => `f${id.replace(/\W/g, '_')}`; // As the decompiler writes a function

/** As `c1-compare frames` reads it. Every question and every return says which instruction asks it. */
export const lineOf = ({ entry, bodies }) => ({
  functions: [...bodies].map(([id, blocks]) => ({
    id,
    entry: id === 'main' ? entry : id,
    blocks: toldBlocks(blocks.map((b) => (b.end.test || b.end.back ? { ...b, end: { ...b.end, pcs: [b.pc] } } : b))),
  })),
  start: BEGAN,
});
/** The program that the core made of it, or null: `{ entry, bodies, takes, begins }` */
export function readOpened(says, { entry }) {
  if (!says) return null;
  return {
    entry,
    bodies: new Map(says.takes.map(([id], n) => [id, readBlocks(says.bodies[n])])),
    takes: new Map(says.takes.filter(([, takes]) => takes).map(([id, takes]) => [id, takes.map(read)])),
    begins: new Map(says.begins.map(([name, f]) => [name, read(f)])),
  };
}

// `list[list.length] = x; list.length = list.length + 1` is one push, so only the second statement makes it longer.
class List {
  length = 0;
  put(key, x) {
    if (key === 'length') for (const k of Object.keys(this)) if (Number(k) >= x) delete this[k];
    this[key] = x;
  }
  [Symbol.iterator]() {
    return Array.from({ length: this.length }, (_, n) => this[n])[Symbol.iterator]();
  }
}
const isList = (x) => x instanceof List;
const show = (x) => (isList(x) ? `[${x.length}]` : `${typeof x} ${Object.is(x, -0) ? '-0' : String(x)}`);
/** What a program does, or null if it takes too long. `takes` and `begins`: see readOpened(). */
export function behaviour({ entry, bodies, takes = new Map(), begins = new Map() }, given) {
  const log = [];
  const stack = new List();
  const all = new Map(Object.entries({ ...START, ...given, list: stack, map: new Map() }));
  let left = MOST_STEPS;
  // A function that has parameters has variables of its own as well: all that it writes to.
  const localsOf = (id) => {
    const written = bodies.get(id).flatMap((b) => b.body).flatMap((s) => [s.to, s.flag ?? []]); // prettier-ignore
    return new Set([...written, ...takes.get(id)].filter(([op]) => op === 'var').map((f) => f[1]));
  };
  const own = new Map([...takes.keys()].filter((id) => bodies.has(id)).map((id) => [id, localsOf(id)]));
  const named = new Map([...bodies.keys()].map((id) => [nameOf(id), id]));
  const run = (id, first, args) => {
    const names = own.get(id);
    const mine = new Map(takes.get(id)?.map((f, n) => [f[1], args[n]]));
    const holder = (name) => (names?.has(name) ? mine : all);
    const value = (f) => {
      const [op, a, b, c] = f;
      if (op === 'num') return a;
      if (op === 'var') return holder(a).get(a);
      if (op === 'object') return stack;
      if (op === 'fresh') return new List();
      if (op === 'list') return f.slice(1).map(value);
      if (op === '?') return value(a) ? value(b) : value(c);
      if (op === 'cell') {
        const [list, key] = [value(a), value(b)];
        return (isList(list) || Array.isArray(list)) && Object.hasOwn(list, key) ? list[key] : undefined;
      }
      if (op === 'call' && a === 'apply') return log.push([...value(f[4])].map(show).join());
      if (op === 'call' && b[0] === 'var') return a === 'get' ? value(b).get(value(c)) : value(b).set(value(c), value(f[4])); // prettier-ignore
      if (op === 'call') return b[1][a](String(value(c)));
      if (op === 'global') return a;
      if (op === 'invoke' && a[0] === 'guest') return run(named.get(a[1]), named.get(a[1]), f.slice(3).map(value));
      if (op === 'invoke') return log.push(f.slice(3).map((g) => show(value(g))).join()); // prettier-ignore
      const parts = f.slice(1).map(value);
      if (op === 'typeof') return typeof parts[0];
      return CALC[op](...(/^(!|bool|[!=]==?)$/.test(op) ? parts : parts.map((x) => (isList(x) ? 'a list' : x))));
    };
    const step = (s) => {
      if (!left--) throw new RangeError('too long');
      if (s.fn !== undefined) return run(s.fn, s.fn);
      const [list, key] = s.to[0] === 'cell' ? s.to.slice(1).map(value) : [];
      const x = value(s.f);
      if (s.to[0] === 'var') holder(s.to[1]).set(s.to[1], x);
      if (isList(list)) list.put(key, x);
      return undefined;
    };
    const blocks = new Map(bodies.get(id).map((b) => [b.id, b]));
    for (let b = blocks.get(first); ;) {
      if (!left--) throw new RangeError('too long');
      b.body.forEach(step);
      let { end } = b;
      while (end.test) end = value(end.test) ? end.yes : end.no;
      if (end.returns) return value(end.returns);
      if (end.go === undefined) return undefined;
      b = blocks.get(end.go);
    }
  };
  for (const [name, place] of begins) all.set(name, place[0] === 'var' ? all.get(place[1]) : stack[place[2][1]]);
  try {
    const gives = show(run('main', entry));
    return [...log, `returns ${gives}`];
  } catch (e) {
    if (e instanceof RangeError) return null;
    throw e;
  }
}
