// Random programs as core/src/flow gets them, and what they do when they run: every call into the browser with what it
// was given, what comes back, and what lies in places that others see. Shortening must not change any of it.
import { randomFrom } from '../bench/blind/random.js';
import { num, text, walk } from '../src/formula.js';
import { CALC } from '../src/shadow.js';
import { told, toldBlocks } from './told-programs.js';

const v = (name) => ['var', name];
export const SHARED = ['s0'];
const OWN = [v('stack')];
const PLAIN = ['r0', 'r1', 'r2', 's0', 't1', 't2'];
const LISTS = ['mem', 'heap', 'p'];
const SIGNS = '+ + + - * ^ & >>> == === != < >= && ||'.split(' ');
const CALLS = ['log', 'touch'].map((name) => ['global', name]);
const NOTHING = num(undefined);
const LONGEST = 5000; // Letters of a text and entries of a list, which a loop can double in each round

/** The program that a VM reads: a list which nothing writes to */
export const CODE = Object.freeze([3, 1, 4, 1, 5, 9, 2, 6]);
/** Texts that became code in some recording. A list of these letters that nobody reads is written as the text. */
const EVALUATED = ['q', 'qz', 'zq', 'qqz'];
/** What a place always holds */
const GIVEN = [[v('r0'), num(24)]];

/** `{ entry, functions: Map id -> blocks }` for a seed. `withLists`: also calculations with a whole list, `list + 1` */
function programOf(seed, withLists) {
  const { below, pick } = randomFrom(seed);
  let helpers = 10;
  const constant = () => num(pick([0, 1, 2, 3, 5, -1, 'x', 'length', '1', true, undefined]));
  const key = () =>
    [
      () => num(below(4)),
      () => num(below(4)),
      () => num(pick(['length', 'x', 'x1', '1', '\0get x', '\0set 1'])),
      () => v(pick(PLAIN)),
      () => ['+', v(pick(PLAIN)), num(pick([1, 2]))],
      () => ['+', num('\0get '), v(pick(PLAIN))],
    ][below(6)]();
  const entry = () => {
    const list = v(pick(LISTS));
    if (!below(8)) return ['cell', list, ['+', ['cell', list, num('length')], num(pick([-1, -2]))]];
    if (!below(6)) return ['cell', ['object', 'code'], pick([v('r2'), num(below(9)), ['+', v('r2'), num(1)]])];
    return below(3) ? ['cell', list, key()] : ['cell', OWN[0], num(below(4))];
  };
  const formula = (depth) => {
    const part = () => formula(depth - 1);
    if (!depth || !below(4)) return [constant, () => v(pick(PLAIN)), () => v(pick(PLAIN)), entry][below(4)]();
    return [
      () => [pick(SIGNS), part(), part()],
      () => [pick(SIGNS), part(), part()],
      () => [pick(['!', 'neg', 'typeof', 'text', 'number', 'i32', 'bool']), part()],
      () => ['?', part(), part(), part()],
      () => ['call', 'join', v(pick(LISTS)), num('-')],
      () => ['call', 'indexOf', v(pick(LISTS)), part()],
      () => ['call', 'slice', v(pick(LISTS)), num(below(2)), num(3)],
      entry,
      entry,
    ][below(9)]();
  };
  const args = () => Array.from({ length: below(3) }, () => (below(4) ? formula(2) : v(pick(LISTS))));
  const statement = (ids) =>
    [
      () => ({ to: v(pick(PLAIN)), f: formula(1 + below(3)) }),
      () => ({ to: v(pick(PLAIN)), f: formula(2) }),
      () => ({ to: entry(), f: formula(2) }),
      () => ({ to: ['cell', OWN[0], num(below(4))], f: formula(2) }),
      () => ({ to: v(pick([...PLAIN, 'p'])), f: v(pick(LISTS)) }),
      () => ({ to: v(pick([...PLAIN, 'p'])), f: pick([['fresh', 'array'], ['fresh', 'object'], ['new', ['global', 'Array'], num(2)]]) }), // prettier-ignore
      () => ({
        to: below(2) ? v(pick(PLAIN)) : ['unused'],
        f: ['invoke', pick(CALLS), NOTHING, ...args()],
        kept: true,
      }),
      () => ({
        to: below(2) ? v(pick(PLAIN)) : ['unused'],
        f: ['invoke', pick(CALLS), NOTHING, ...args()],
        kept: true,
      }),
      () => (ids.length ? { to: ['unused'], f: ['run', pick(ids)], kept: true } : { to: v('r0'), f: constant() }),
      () => {
        const list = pick(LISTS);
        const length = ['cell', v(list), num('length')];
        return { to: length, f: pick([num(below(4)), ['+', length, num(1 + below(2))], ['+', length, num(-1)], ['+', length, v('r1')]]) }; // prettier-ignore
      },
      () => {
        const flag = v(`t${helpers++}`);
        return { to: v(`t${helpers++}`), f: ['invoke', ['global', 'throws'], NOTHING, ...args()], kept: true, flag };
      },
      () =>
        below(6)
          ? { to: v('r1'), f: formula(1) }
          : { to: v('r2'), f: ['call', 'unexplained', NOTHING], kept: true, wild: true },
    ][below(12)]();
  // `Math.imul.call(Math, a, b)` and `list.indexOf.call(list, a)`
  const borrowed = () => {
    const self = below(2) ? ['global', 'Math'] : v(pick(LISTS));
    const callee = ['cell', self, num(self[0] === 'var' ? 'indexOf' : 'imul')];
    const given = [0, 1].map(() => (below(3) ? formula(1) : v('t3')));
    const got = { to: v('t3'), f: ['invoke', pick(CALLS), NOTHING, formula(1)], kept: true };
    return [...(below(2) ? [got] : []), { to: v(pick(PLAIN)), f: ['call', 'call', callee, self, ...given], kept: true }]; // prettier-ignore
  };
  // f(...list) and f.apply(this, list), as a compiler makes them
  const spread = () => {
    const list = v(`t${helpers++}`);
    const count = below(3);
    const [made, call] = [
      pick([
        ['fresh', 'array'],
        ['call', 'Array', NOTHING, num(count)],
      ]),
      pick(CALLS),
    ];
    const fill = Array.from({ length: count }, (_, n) => ({ to: ['cell', list, num(n)], f: formula(1) }));
    const passed = below(2) ? ['invoke', call, NOTHING, ['spread', list]] : ['call', 'apply', call, NOTHING, list];
    return [{ to: list, f: made }, ...fill, { to: v(pick(PLAIN)), f: passed, kept: true }];
  };
  // Steps of a hash as a VM does them, each operand in a register first
  const hashed = () => {
    const [x, a, b, c] = ['r0', 'r1', 'r2', 't3'].map(v);
    const by = num(pick([1, 3, 24, 403, 0x193, -5]));
    const half = (f) => ['&', f, num(0xffff)];
    const put = (to, f) => ({ to, f });
    const bare = (f) => pick([f, ['&', f, num(-1)], ['>>>', f, num(0)], ['|', f, num(0)]]);
    const high = (op) => ['<<', half([op, ['>>>', x, num(16)], by]), num(16)];
    const multiplied = { to: a, f: ['invoke', b, ['global', 'Math'], x, by], kept: true };
    return pick([
      [put(a, x), put(b, by), put(a, ['*', a, b]), put(b, x), put(c, num(below(30))), put(b, ['<<', b, c]), put(a, [pick(['+', '-']), a, bare(b)])], // prettier-ignore
      [put(a, ['*', half(x), by]), put(b, high('*')), put(a, below(2) ? ['+', a, b] : ['+', b, a])],
      [put(a, ['+', half(x), by]), put(b, high('+')), put(a, ['+', a, b])],
      [put(b, ['cell', ['global', 'Math'], num('imul')]), multiplied, put(x, ['^', bare(a), c])],
      [put(b, ['^', x, c]), put(c, ['number', num('403')]), put(x, ['imul', b, c])],
    ]);
  };
  // A text that is put together in a list, and one that gets longer
  const letters = () => {
    const list = v(pick([`t${helpers++}`, `t${helpers++}`, 'p']));
    const all = Array.from({ length: 1 + below(3) }, () => num(pick(['q', 'z', 'q', 113, 5])));
    const length = ['cell', list, num('length')];
    const at = (n) => ['cell', list, n];
    // Each entry with what else it takes to put it there
    const pushed = all.map((f) => [{ to: at(length), f }, { to: length, f: ['+', length, num(1)] }]); // prettier-ignore
    const written = all.map((f, n) => [{ to: at(num(n)), f }]);
    const [start, fill] = pick([
      [['fresh', 'array'], pushed],
      [['new', ['global', 'Array'], num(all.length)], written],
      [['fresh', 'array'], written],
    ]);
    const ofNumbers = [
      'call',
      'apply',
      ['cell', ['global', 'String'], num('fromCharCode')],
      ['global', 'String'],
      list,
    ];
    const f = pick([['call', 'join', list, num('')], ['call', 'join', list], ofNumbers, ['+', v('r2'), ['call', 'join', list, num('-')]]]); // prettier-ignore
    const use = [[], [{ to: v(pick(PLAIN)), f }], [{ to: v('r0'), f }, { to: v('r2'), f: ['call', 'join', list, num('')] }]][below(3)]; // prettier-ignore
    if (below(3)) fill.splice(1 + below(fill.length), 0, [statement([])]);
    return [{ to: list, f: start }, ...fill.flat(), ...(below(2) ? [statement([])] : []), ...use];
  };
  const longer = () => {
    const to = pick([v('r1'), v('t2'), ['cell', v('stack'), num(1)], ['cell', v('mem'), num('x')]]);
    const start = below(2) ? num('q') : ['+', pick([v('r0'), entry(), v('s0')]), num('z')];
    const more = Array.from({ length: 1 + below(3) }, () => ({ to, f: ['+', to, num(pick(['q', 'z', 5]))] }));
    if (!below(3)) more.splice(below(more.length), 0, statement([]));
    return [{ to, f: start }, ...more];
  };
  // A calculation with a whole list, whose result is used when the list holds something else
  const calculated = () => {
    const [list, to] = [v(pick(LISTS)), v(pick(['t1', 't2']))];
    const held = pick([list, list, v('r1'), ['cell', OWN[0], num(1)]]);
    const f = pick([
      ['+', held, num('x')],
      ['==', num('1'), held],
      ['*', held, num(2)],
      ['cell', v('heap'), held],
    ]);
    const start = held === list ? [] : [{ to: held, f: list }];
    const change = { to: ['cell', list, num(below(2))], f: pick([formula(1), num(1)]) };
    return [...start, { to, f }, change, { to: v('s0'), f: ['+', to, num('y')] }];
  };
  const made = (id, ids) => {
    const names = Array.from({ length: 2 + below(5) }, (_, n) => `${id}${n}`);
    const last = () => (id === 'main' ? { returns: formula(2) } : { back: true });
    // Mostly on to a later block, and sometimes back
    const goes = (n) => {
      const later = names.length - n - 1;
      if (!below(5) || !later) return last();
      return { go: names[below(6) ? n + 1 + below(later) : below(names.length)] };
    };
    const blocks = names.map((name, n) => {
      const body = Array.from({ length: below(6) }, () => statement(ids));
      if (!below(4)) body.push(...spread());
      if (!below(5)) body.push(...borrowed());
      if (!below(4)) body.splice(below(body.length + 1), 0, ...longer());
      if (!below(4)) body.push(...letters());
      if (!below(4)) body.push(...hashed());
      if (withLists && !below(4)) body.push(...calculated());
      for (const s of body) if (s.f[0] === 'run') s.fn = s.f[1];
      return { id: name, body, end: below(2) ? { test: formula(2), yes: goes(n), no: goes(n) } : goes(n) };
    });
    // One instruction with a loop that asks for nothing from outside: `for (r2 = 0; r2 < 3; r2++) r1 += "a"`
    if (!below(3)) {
      const pcs = [1000 + blocks.length];
      const [before, ask, turn] = ['w', 'x', 'y'].map((letter) => `${id}${letter}`);
      const one = (to, f) => ({ to: v(to), f, pcs });
      const start = [one('r2', num(below(2))), one('r1', num(pick(['', 0])))];
      const round = [one('r1', ['+', v('r1'), pick([num('a'), v('r2')])]), one('r2', ['+', v('r2'), num(1)])];
      const at = below(blocks.length);
      blocks.push({ id: before, body: start, end: { go: ask, pcs } });
      blocks.push({ id: ask, body: [], end: { test: ['<', v('r2'), num(below(6))], yes: { go: turn }, no: { go: names[at] }, pcs } }); // prettier-ignore
      blocks.push({ id: turn, body: round, end: { go: ask, pcs } });
      if (blocks[0].end.go) blocks[0].end = { go: before };
    }
    // `if (a) x = b; else x = c;`
    if (!below(3)) {
      const to = v(pick(PLAIN));
      const [a, b, go] = [`${id}a`, `${id}b`, names[0]];
      const side = (name) => ({ id: name, body: [{ to, f: formula(1) }], end: { go } });
      return [`${id}c`, [{ id: `${id}c`, body: [], end: { test: formula(1), yes: { go: a }, no: { go: b } } }, side(a), side(b), ...blocks]]; // prettier-ignore
    }
    return [names[0], blocks];
  };
  const functions = new Map();
  const ids = below(2) ? ['f'] : [];
  const [entryOf, blocks] = made('main', ids);
  functions.set('main', blocks);
  for (const id of ids) {
    const [first, all] = made(id, []);
    // A function begins at the block with its name.
    functions.set(id, [{ id, body: [], end: { go: first } }, ...all]);
  }
  let n = 0;
  for (const all of functions.values()) for (const b of all) for (const s of b.body) s.pcs ??= [++n];
  return { entry: entryOf, functions };
}

/** So many of them from a seed on, each in a range of its own. `withLists`: see programOf() */
export function* cases(seed, count, { withLists = false } = {}) {
  for (let n = seed * 100_000; n < seed * 100_000 + count; n++) yield { seed: n, program: programOf(n, withLists) };
}
/** As `c1-compare flow` reads it */
export const lineOf = ({ entry, functions }, seed) => {
  const effects = [...functions.values()].flat().flatMap((b) => b.body).filter((s) => !s.kept && s.to[0] !== 'unused'); // prettier-ignore
  return {
    functions: [...functions].map(([id, blocks]) => ({
      id,
      entry: id === 'main' ? entry : id,
      blocks: toldBlocks(blocks),
    })),
    own: OWN,
    shared: SHARED,
    same:
      seed % 5
        ? []
        : [
            ['var', 'mem'],
            ['var', 'heap'],
          ], // prettier-ignore Views of the same bytes
    effects: effects.slice(0, 5).map(({ to, f }) => [told(to), told(f)]),
    evaluated: EVALUATED,
    given: GIVEN,
  };
};
/** For a person to read */
export function writtenAs({ functions }) {
  const t = (f) => (f[0] === 'run' ? `${f[1]}()` : f[0] === 'unused' ? '_' : text(f));
  const end = (e) => e.test ? `if (${t(e.test)}) { ${end(e.yes)} } else { ${end(e.no)} }` : e.returns ? `return ${t(e.returns)}` : e.back ? 'back' : `go ${e.go}`; // prettier-ignore
  const line = (s) => `  ${s.flag ? `${t(s.flag)}: ` : ''}${t(s.to)} = ${t(s.f)}${s.wild ? ' // wild' : ''}`;
  return [...functions].map(([id, blocks]) => `${id} {\n${blocks.map((b) => [`${b.id}:`, ...b.body.map(line), `  ${end(b.end)}`].join('\n')).join('\n')}\n}`).join('\n'); // prettier-ignore
}

// An instruction that puts something behind the end of a list writes the entry and the length, and a real list gets
// longer with the entry alone. So `a[a.length] = x; a.length = a.length + 1` has to run as one a.push(x).
const isSame = (f, g) => JSON.stringify(f) === JSON.stringify(g);
const isLength = (to) => to[0] === 'cell' && to[2][0] === 'num' && to[2][1] === 'length';
const addedTo = ({ to, f }) =>
  isLength(to) && f[0] === '+' && isSame(f[1], to) && f[2][0] === 'num' && f[2][1] > 0 ? f[2][1] : 0;
const isPushed = ({ to, f, push }, n, { to: length }) => {
  if (push || to[0] !== 'cell' || !isSame(to[1], length[1])) return false;
  if (!n) return isSame(to[2], length);
  const isBehind = to[2][0] === '+' && isSame(to[2][1], length) && to[2][2][1] === n;
  return isBehind && ![...walk(f)].some((g) => g[0] === 'cell' && isSame(g[1], length[1]));
};
const inPushes = (body) =>
  body.reduce((out, s) => {
    const count = addedTo(s);
    const last = count ? out.slice(-count) : [];
    if (!count || last.length !== count || !last.every((one, n) => isPushed(one, n, s))) return [...out, s];
    return [...out.slice(0, -count), ...last.map((one) => ({ ...one, push: s.to[1] }))];
  }, []);

const show = (x, depth = 3) =>
  x && typeof x === 'object' ? `[${depth ? [...Object.entries(x), ['length', x.length]].map(([k, y]) => `${k}:${show(y, depth - 1)}`) : ''}]` : `${typeof x} ${Object.is(x, -0) ? '-0' : String(x)}`; // prettier-ignore
class Thrown extends Error {}

/**
 * What a program does, or null if it takes too long. `isUnset`: whether a place begins with something else. `nested`:
 * Map id -> nested code of a function, which runs instead of its blocks. `withLists`: a calculation with a
 * list reads what is in it.
 */
export function behaviour(
  { entry, functions: given },
  { most = 150, isUnset = () => false, nested, withLists = false } = {},
) {
  const functions = new Map([...given].map(([id, all]) => [id, all.map((b) => ({ ...b, body: inPushes(b.body) }))]));
  const log = [];
  const lists = { mem: [1, 2, 3], heap: ['x', 4], p: [7], stack: [5, 6, 7, 8] };
  const all = new Map(Object.entries({ r0: 1, r1: 'x', r2: 2, s0: 3, t1: 4, t2: 'length', t3: 5, ...lists }));
  for (const name of all.keys()) if (name !== 'stack' && isUnset(v(name))) all.set(name, 'not set');
  for (let n = 0; n < 4; n++) if (isUnset(['cell', v('stack'), num(n)])) lists.stack[n] = 'not set';
  const isList = (x) => x !== null && typeof x === 'object';
  const read = (list, key) => (isList(list) || typeof list === 'string') && (isList(list) ? Object.hasOwn(list, key) : typeof key === 'number' || key === 'length') ? list[key] : undefined; // prettier-ignore
  const browser = (name, given) => {
    log.push(`${name} ${given.map((x) => show(x))}`);
    if (name === 'throws' && log.length % 2) throw new Thrown();
    if (name !== 'touch') return log.length;
    all.set('s0', log.length);
    for (const list of [lists.mem, lists.heap, lists.p, ...given.filter(isList)]) list[0] = `t${log.length}`;
    return log.length;
  };
  const single = (x) => (isList(x) && !withLists ? 'a list' : x);
  const entriesOf = (x) => (Array.isArray(x) ? [...x] : []);
  const value = (f) => {
    const [kind, a] = f;
    const listed = (some) => some.flatMap((g) => (g[0] === 'spread' ? entriesOf(value(g[1])) : [value(g)]));
    if (kind === 'num') return a;
    // The entries of a list that became the arguments of a call are variables, and nothing makes the list any more.
    if (kind === 'var' && /^t\d\d/.test(a) && !all.has(a)) all.set(a, []);
    if (kind === 'var') return all.get(a);
    if (kind === 'object') return CODE;
    if (kind === 'cell' && a[0] === 'global') return `${a[1]}.${f[2][1]}`;
    if (kind === 'cell') return read(value(a), value(f[2]));
    if (kind === '&&') return value(a) && value(f[2]);
    if (kind === '||') return value(a) || value(f[2]);
    if (kind === '?') return value(a) ? value(f[2]) : value(f[3]);
    if (kind === 'typeof') return typeof value(a);
    if (kind === 'fresh') return a === 'array' ? [] : { length: undefined };
    if (kind === 'new') return new Array(f[2][1]);
    if (kind === 'invoke' && (a[0] === 'var' || a[2]?.[1] === 'imul')) return value(['imul', ...f.slice(3)]);
    if (kind === 'invoke' && a[0] === 'cell') return String.fromCharCode(...listed(f.slice(3)));
    if (kind === 'invoke') return browser(a[1], listed(f.slice(3)));
    if (kind === 'call' && a === 'apply' && f[2][0] === 'cell') return String.fromCharCode(...entriesOf(value(f[4])));
    if (kind === 'call' && a === 'fromCharCode') return String.fromCharCode(...f.slice(3).map(value));
    if (kind === 'call' && a === 'apply') return browser(f[2][1], entriesOf(value(f[4])));
    if (kind === 'call' && a === 'call' && f[3][0] === 'global') return Math.imul(...f.slice(4).map(value).map(single));
    if (kind === 'call' && a === 'call') return value(['call', f[2][2][1], ...f.slice(3)]);
    if (kind === 'call' && a === 'Array') return new Array(f[3][1]);
    if (kind === 'call') {
      const list = value(f[2]);
      const given = f.slice(3).map(value);
      return Array.isArray(list) ? list[a](...given) : undefined;
    }
    return CALC[kind](...f.slice(1).map(value).map(single));
  };
  // JavaScript looks for the entry before it works out what is written there.
  const placeOf = (to) => (to[0] === 'cell' ? [value(to[1]), value(to[2])] : []);
  const put = (to, x, [list, key] = placeOf(to)) => {
    if ((x?.length ?? 0) > LONGEST) throw new RangeError('too long');
    if (to[0] === 'var') all.set(to[1], x);
    if (to[0] !== 'cell') return;
    if (Number(key === 'length' ? x : key) > LONGEST) throw new RangeError('too long');
    try {
      if (isList(list)) list[key] = x;
    } catch {
      // A length that is none
    }
  };
  let left = most;
  const step = (s) => {
    if (s.fn !== undefined) run(s.fn, s.fn);
    else if (s.push) {
      const [list, x] = [value(s.push), value(s.f)];
      if (Array.isArray(list) && list.push(x) > LONGEST) throw new RangeError('too long');
    } else if (s.wild) {
      const seen = [...all].filter(([name]) => /^(r|s|t[12]$|mem|heap|p)/.test(name));
      log.push(`everything ${seen.map(([name, x]) => `${name}=${name === 'stack' ? '' : show(x)}`)} ${lists.stack.slice(0, 4).map((x) => show(x))}`); // prettier-ignore
      for (const name of PLAIN) all.set(name, `${name} ${log.length}`);
      lists.stack.fill(log.length);
    } else if (s.flag) {
      let x;
      let isThrown = false;
      try {
        x = value(s.f);
      } catch (error) {
        if (!(error instanceof Thrown)) throw error;
        isThrown = true;
      }
      put(s.to, x);
      put(s.flag, isThrown);
    } else {
      const place = placeOf(s.to);
      put(s.to, value(s.f), place);
    }
  };
  const tick = () => {
    if (!left--) throw new RangeError('too long');
  };
  const run = (id, first) => {
    if (nested) return (runNested(nested.get(id)) ?? {}).gives;
    const blocks = new Map(functions.get(id).map((b) => [b.id, b]));
    for (let b = blocks.get(first); ;) {
      tick();
      b.body.forEach(step);
      let { end } = b;
      while (end.test) end = value(end.test) ? end.yes : end.no;
      if (end.back) return undefined;
      if (end.returns) return value(end.returns);
      b = blocks.get(end.go);
    }
  };
  // Nested code: gives what made it leave the list, or nothing if it came to the end.
  const runNested = (list) => {
    for (let n = 0; n < list.length; n++) {
      const body = [];
      for (; list[n]?.plain; n++) body.push(list[n].plain);
      inPushes(body).forEach(step);
      const out = list[n] && runOne(list[n]);
      if (out) return out;
    }
    return undefined;
  };
  const runOne = (s) => {
    if (s.test) return runNested(value(s.test) ? s.yes : s.no);
    if (s.returns) return { gives: value(s.returns), isOver: true };
    if (s.back) return { isOver: true };
    if (s.block) {
      const out = runNested(s.block);
      return out && out.leave === s.label ? undefined : out;
    }
    if (s.loop) return runLoop(s);
    if (s.cases) return runCases(s);
    return s;
  };
  const runLoop = (s) => {
    for (;;) {
      tick();
      if (s.while && !value(s.while)) return undefined;
      const out = runNested(s.loop);
      if (out && out.leave === s.label) return undefined;
      if (out && out.again !== s.label) return out;
      if (s.until && !value(s.until)) return undefined;
    }
  };
  const runCases = ({ entry: first, cases }) => {
    for (let id = first; ;) {
      tick();
      const out = runNested(cases.find((one) => one.id === id).list);
      if (out.choose === undefined) return out;
      id = out.choose;
    }
  };
  try {
    const gives = show(run('main', entry));
    return [...log, `returns ${gives}`, ...[all.get('s0'), lists.mem, lists.heap, lists.p].map((x) => show(x))];
  } catch (error) {
    if (error instanceof RangeError) return null;
    throw error;
  }
}
