// core/src/taint says the same of where a value came from as src/taint.js. `C1_SEED` and `C1_COUNT` choose other random
// programs.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { randomFrom } from '../bench/blind/random.js';
import { OTHER, Ref } from '../src/shadow.js';
import { Bytes, kindOfClass, kindOfMethod } from '../src/taint-bytes.js';
import { Lists, placeOf } from '../src/taint-lists.js';
import * as known from '../src/taint-names.js';
import { Promises } from '../src/taint-promises.js';
import { add, Taint } from '../src/taint.js';
import * as parts from '../src/text-parts.js';
import { programOf as built, skip } from './core.js';

const COUNT = Number(process.env.C1_COUNT ?? 400);
const SEED = Number(process.env.C1_SEED ?? 1);
const HOW = ['', 'choice', 'maybe', 'value'];
const str = JSON.stringify;

/** What the core answers to each of these lines */
function fromCore(lines) {
  const folder = mkdtempSync(path.join(os.tmpdir(), 'c1-taint-'));
  try {
    const file = path.join(folder, 'lines');
    writeFileSync(file, lines.map((line) => str(line)).join('\n'));
    const out = execFileSync(built('c1-compare'), ['taint', file], { encoding: 'utf8', maxBuffer: 1 << 29 });
    return out.trimEnd().split('\n').map((line) => JSON.parse(line)); // prettier-ignore
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

// ---- The sources of a graph of nodes
const mapOf = (list) => new Map(list.map(([name, how]) => [name, HOW[how]]));
/** The nodes of src/taint.js, which has nothing to do for a sweep: its tables forget by themselves. */
const NODES = {
  source: (name) => ({ op: 'source', args: [], name }),
  fixed: (args, from) => ({ op: 'fixed', args, from: mapOf(from) }),
  maybe: (args, sure) => ({ op: 'maybe', args, sure: new Set(sure.map(([name]) => name)) }),
  made: (args) => ({ op: 'made', name: '', args }),
  together: (args) => ({ op: 'together', args }),
  picked: (args) => ({ op: 'picked', args }),
  char: (args) => ({ op: 'cell', as: 'char', args }),
  told: (args) => ({ op: 'cell', args }), // Its name is made of its object
  object: (args, about) => ({ op: 'picked', args, v: new Ref(1, 'object', about) }),
  code: (args, name) => ({ op: 'const', args, v: new Ref(2, 'native', name) }),
  called: ([callee, ...args], name) => ({ op: 'call', name, args, callee }),
  from: ([object, key, from]) => ({ op: 'cell', args: [object, key], from }),
};
function fromJavaScript({ most, do: all }) {
  const taint = new Taint([], undefined, most);
  const nodes = new Map();
  const of = (list) => list.map((id) => nodes.get(id));
  const out = [];
  for (const [what, id, given, more] of all) {
    if (what === 'ask') out.push([...taint.sources(nodes.get(id))].map(([name, how]) => [name, HOW.indexOf(how)]));
    else if (what === 'add') nodes.get(id).args.push(nodes.get(given));
    else if (what !== 'sweep') {
      const node = { v: OTHER, ...NODES[what](Array.isArray(given) ? of(given) : given, more) };
      nodes.set(id, node);
    }
  }
  return [out, [...taint.read.keys()], !!taint.stopped];
}
const inOrder = (set) => set.map((one) => str(one)).sort();
const inAnyOrder = ([asked, read, isStopped]) => [asked.map(inOrder), inOrder(read), isStopped];

/** A graph that grows while it is asked about. Now and then what nobody needs is thrown away. */
function randomGraph(seed) {
  const { below, pick } = randomFrom(seed);
  const names = Array.from({ length: 1 + below(6) }, (_, n) => `Source${n}.a`);
  const set = () => names.filter(() => !below(3)).map((name) => [name, 1 + below(3)]);
  const all = [];
  let live = new Map(); // Node -> { what, args }
  const some = (fits) => [...live.keys()].filter((id) => fits(live.get(id)));
  const add = (what, args, more) => {
    const id = all.length;
    live.set(id, { what, args });
    all.push([what, id, [...args], more]);
    return id;
  };
  const isObject = ({ what }) => what === 'object' || what === 'code';
  // Most of the time one of the last, so that long chains come to be.
  const value = () => {
    const ids = some((one) => !isObject(one));
    return ids.length ? (below(3) ? ids.at(-1 - below(Math.min(3, ids.length))) : pick(ids)) : add('fixed', [], set());
  };
  const object = () => {
    const ids = some(({ what }) => what === 'object');
    return ids.length && below(3) ? pick(ids) : add('object', [value()], pick(['Navigator', 'Screen', 'Event']));
  };
  const parts = (most) => Array.from({ length: below(most + 1) }, () => value());
  const make = {
    source: () => {
      const id = add('source', []);
      all[id][2] = pick(names);
    },
    fixed: () => add('fixed', [], set()),
    maybe: () => add('maybe', [value()], set()),
    made: () => add('made', parts(4)),
    together: () => add('together', [...parts(2), ...(below(2) ? [object()] : [])]),
    picked: () => add('picked', [value(), value()]),
    object: () => void object(),
    char: () => add('char', [value(), value()]),
    told: () => {
      const [place, key] = [object(), value()];
      add('told', [place, key], `${all[place][3]}.a symbol`);
    },
    called: () => {
      const name = pick(names);
      add('called', [add('code', [], name), value(), ...parts(1)], name);
    },
    from: () => add('from', [object(), value(), value()]),
    // What came later goes into what was there before.
    circle: () => {
      const ids = some(({ what }) => /^(made|together)$/.test(what));
      if (!ids.length) return;
      const [id, arg] = [pick(ids), value()];
      live.get(id).args.push(arg);
      all.push(['add', id, arg]);
    },
    ask: () => all.push(['ask', pick([...live.keys(), value()])]),
    sweep: () => {
      const kept = [...live.keys()].filter(() => !below(4));
      const stays = new Set(kept);
      for (const id of stays) if (live.get(id).what !== 'source') for (const arg of live.get(id).args) stays.add(arg);
      live = new Map([...live].filter(([id]) => stays.has(id)));
      all.push(['sweep', kept]);
    },
  };
  const often = ['circle', 'circle', 'ask', 'made', 'maybe', 'told', 'source'];
  const steps = 10 + below(70);
  for (let n = 0; n < steps; n++) {
    const what = pick([...Object.keys(make), ...often]);
    if (what !== 'sweep' || !below(2)) make[what]();
  }
  for (const id of live.keys()) if (!below(3)) all.push(['ask', id]);
  return { most: below(5) ? 1e6 : 1 + below(8), do: all };
}
/** Compares the answers to these lines. Gives those of JavaScript. */
function compare(all, inJavaScript = fromJavaScript, inOneOrder = inAnyOrder) {
  const mine = fromCore(all.map(({ line }) => line)).map(inOneOrder);
  const says = all.map(({ line }) => inOneOrder(inJavaScript(line)));
  assert.equal(mine.length, all.length);
  const both = all.map((one, n) => ({ ...one, says: str(says[n]), mine: str(mine[n]) }));
  const wrong = both.filter((one) => one.says !== one.mine);
  const shown = wrong
    .sort((a, b) => a.line.do.length - b.line.do.length)
    .slice(0, 2)
    .map((one) => `=${one.about}\nJavaScript ${one.says}\nRust       ${one.mine}\n${str(one.line).slice(0, 2000)}`);
  assert.equal(wrong.length, 0, `${wrong.length} of ${all.length} differ\n${shown.join('\n\n')}`);
  return says;
}

test('the sources of random graphs are the same in Rust, also in circles and after a sweep', { skip }, () => {
  const all = Array.from({ length: COUNT }, (_, n) => ({ about: `graph ${SEED + n}`, line: randomGraph(SEED + n) }));
  const says = compare(all);
  const share = (fits) => says.filter(fits).length / says.length;
  assert.ok(share(([, , isStopped]) => isStopped) > 0.02, 'some are stopped');
  assert.ok(share(([asked]) => new Set(asked.flat(2)).size > 3) > 0.3, 'many have several sources');
});

test('a chain as long as a loop of a program needs no room of its own in Rust', { skip }, () => {
  const LONG = 60_000;
  const chain = [['source', 0, 'Navigator.a']];
  for (let id = 1; id < LONG; id++) chain.push(['made', id, [id - 1]]);
  // A circle is gone round once for each step that a source takes in it, so that one is shorter.
  const circle = [...chain.slice(0, 1000), ['add', 1, 999], ['ask', 999]];
  const says = compare([
    { about: 'chain', line: { most: 1e6, do: [...chain, ['ask', LONG - 1]] } },
    { about: 'circle', line: { most: 1e6, do: circle } },
    { about: 'too long', line: { most: 1000, do: [...chain, ['ask', LONG - 1]] } },
  ]);
  const found = says.map(([[sources], , isStopped]) => [sources.length, isStopped]);
  assert.deepEqual(found, [[1, false], [1, false], [1, true]]); // prettier-ignore
});

// ---- Which byte of a buffer holds what
const bits = new DataView(new ArrayBuffer(8));
const hexOf = (n) => {
  bits.setFloat64(0, Number.isNaN(n) ? NaN : n);
  return bits.getBigUint64(0).toString(16).padStart(16, '0');
};
const numberOf = (hex) => {
  bits.setBigUint64(0, BigInt(`0x${hex}`));
  return bits.getFloat64(0);
};
const SIZES = { i8: 1, u8: 1, clamped: 1, i16: 2, u16: 2, i32: 4, u32: 4, f32: 4, f64: 8 };
const KINDS = Object.keys(SIZES);
const CLASSES = [
  'Int8',
  'Uint8',
  'Uint8Clamped',
  'Int16',
  'Uint16',
  'Int32',
  'Uint32',
  'Float32',
  'Float64',
  'BigInt64',
];
const NAMES = [
  ...CLASSES.flatMap((name) => [`${name}Array`, `get${name}`, `set${name}`]),
  ...['', 'get', 'set', 'ArrayBuffer', 'DataView', 'toString', 'slice', 'öäü'],
];

/** src/taint-bytes.js as c1-compare drives the bytes of the core. A node is { id, v }. */
function bytesFromJavaScript({ do: all }) {
  const bytes = new Bytes();
  const objects = new Map();
  const ref = (id) => objects.get(id) ?? objects.set(id, new Ref(id, 'typed', '')).get(id);
  const nodes = new Map();
  const node = (id) => nodes.get(id) ?? nodes.set(id, { id, v: OTHER }).get(id);
  const valued = (id, hex) => Object.assign(node(id), { v: hex === null ? OTHER : numberOf(hex) });
  const shown = (one) => (one ? (one.op === 'picked' ? one.args.map(shown) : one.id) : null);
  const found = (one) =>
    one && [one.nodes.map(shown), one.isWhole, one.v === undefined ? null : hexOf(one.v), shown(one.by)];
  const optional = (id) => (id === null ? undefined : node(id));
  const run = {
    names: (list) => list.map((name) => [kindOfClass(name) ?? null, kindOfMethod(name) ?? null]),
    add: (id, kind, length, from) =>
      void bytes.add(ref(id), { kind, length: length ?? undefined, lengthFrom: optional(from) }),
    share: (id, of, kind, start, length, by) =>
      void bytes.share(ref(id), of, { kind, start, length: length ?? undefined, by: by === null ? null : node(by) }),
    whole: (id, of) => void bytes.buffer(ref(id), of),
    write: (view, at, id, hex, kind, little, size) =>
      void bytes.write(view, at, { node: valued(id, hex), kind: kind ?? 'any', little, ...(kind ? {} : { size }) }),
    text: (view, first, text) => bytes.writeText(view, text, (at, v) => ({ id: first + at * 2 + v.length - 1, v })),
    all: (view, id) => bytes.writeAll(view, node(id)),
    copy: (view, start, end, into, at) => bytes.copy(view, start, end, into, at),
    clear: (view) => void bytes.clear(view),
    choose: (view, by) => void bytes.choose(view, node(by)),
    forget: (view) => {
      const gone = bytes.forget(view);
      const nodes = gone.nodes.map((one) => str(shown(one))).sort();
      return [gone.objects.sort((a, b) => a - b), nodes.map((one) => JSON.parse(one))];
    },
    read: (view, at, kind, little) => found(bytes.read(view, at, kind, little)),
    elements: (view) => [...bytes.elements(view)].map(([n, one]) => [n, found(one)]),
    content: (view) => {
      const all = bytes.contentOf(view);
      return all && [[...all.bytes], Array.from(all.records, (one) => shown(one?.node))];
    },
    isKnown: (view) => !!bytes.contentOf(view),
    view: ({ start, length, size, by, store }) =>
      [start, length ?? null, size, shown(by), shown(store.lengthFrom), !!store.isShared], // prettier-ignore
  };
  const out = [];
  for (const [what, ...given] of all) {
    const view = (k) => (given[k] = bytes.viewOf(ref(given[k])));
    if (!/^(names|add)$/.test(what) && !view(what === 'share' || what === 'whole' ? 1 : 0)) out.push(null);
    else if (what === 'copy' && !view(3)) out.push(null);
    else {
      const answer = run[what](...given);
      if (answer !== undefined) out.push(answer);
    }
  }
  return out;
}

/** Some buffers with windows onto them, written and read in all ways, also where they do not fit. */
function randomBytes(seed) {
  const { below, pick, next } = randomFrom(seed);
  const all = [];
  const objects = []; // { id, size, bytes }, the bytes that are known to be there
  let id = 0;
  const object = () => ++id;
  const node = () => 1000 + below(400);
  const kind = () => (below(5) ? pick(KINDS) : null);
  const sizeOf = (one) => SIZES[one] ?? 1;
  const number = () =>
    pick([
      () => below(300) - 20,
      () => below(300) + 0.5,
      () => next() * (below(2) ? 1 : -1),
      () => next() * 65536 + below(9),
      () => (next() - 2 ** 31) / 1000,
      () => pick([NaN, Infinity, -Infinity, -0, 1e300, 5e-324, 3.5e38, 16777217, 2 ** 31, 0.1]),
    ])();
  const letters = ['a', 'z', 'é', 'ß', '€', '漢', '😀', '\ud800', '\udc00', '\0', '\x7f', '\x80'];
  const text = (most) => Array.from({ length: below(most) }, () => pick(letters)).join('');
  const one = () => pick(objects);
  const at = ({ bytes }) => below(bytes + 3) - (below(12) ? 0 : 2);
  const add = () => {
    const [mine, count] = [kind(), below(12)];
    const isKnown = below(6) > 0;
    objects.push({ id: object(), size: sizeOf(mine), bytes: count * sizeOf(mine) });
    all.push(['add', id, mine, isKnown ? count : null, below(3) ? null : node()]);
  };
  const make = {
    add,
    share: () => {
      const [of, mine] = [one(), kind()];
      const start = below(Math.max(1, of.bytes));
      const room = Math.floor((of.bytes - start) / sizeOf(mine));
      const length = below(2) ? null : below(room + 1);
      objects.push({ id: object(), size: sizeOf(mine), bytes: (length ?? room) * sizeOf(mine) });
      all.push(['share', id, of.id, mine, start, length, below(3) ? null : node()]);
    },
    whole: () => {
      const of = one();
      objects.push({ id: object(), size: 1, bytes: of.bytes });
      all.push(['whole', id, of.id]);
    },
    // Most of the time an element as the window has it
    write: () => {
      const into = one();
      const mine = below(3) ? KINDS.find((name) => SIZES[name] === into.size) : pick(KINDS);
      const place = below(4) ? below(into.bytes / into.size + 1) * into.size : at(into);
      const v = below(9) ? hexOf(number()) : null;
      all.push(['write', into.id, place, all.length + 2000, v, below(12) ? mine : null, below(3) > 0, 1 + below(9)]);
    },
    text: () => all.push(['text', one().id, 100_000 + all.length * 100, text(9)]),
    all: () => all.push(['all', one().id, node()]),
    copy: () => {
      const [from, into] = [one(), below(3) ? one() : null];
      const start = below(from.bytes + 1);
      const end = start + below(from.bytes - start + 2);
      all.push(['copy', from.id, start, end, (into ?? from).id, below((into ?? from).bytes + 2)]);
    },
    clear: () => all.push(['clear', one().id]),
    choose: () => all.push(['choose', one().id, node()]),
    forget: () => below(4) || all.push(['forget', one().id]),
    read: () => {
      const from = one();
      all.push(['read', from.id, at(from), kind(), below(3) > 0]);
    },
    elements: () => all.push(['elements', one().id]),
    content: () => all.push(['content', one().id]),
    view: () => all.push(['view', one().id]),
  };
  const often = ['write', 'write', 'write', 'write', 'text', 'copy', 'read', 'read', 'elements', 'content'];
  add();
  for (let n = 10 + below(60); n > 0; n--) make[pick([...Object.keys(make), ...often])]();
  for (const { id: last } of objects) all.push(['view', last], ['elements', last], ['content', last]);
  return { part: 'bytes', do: all };
}

test('bytes that are written, copied and read in random ways are of the same nodes in Rust', { skip }, () => {
  const random = Array.from({ length: COUNT }, (_, n) => ({ about: `bytes ${SEED + n}`, line: randomBytes(SEED + n) }));
  const MOST = 2 ** 20;
  const large = [
    ['names', NAMES],
    ...[MOST, MOST + 1].flatMap((length, n) => [
      ['add', n, 'u8', length, null],
      ['all', n, 7],
      ['read', n, length - 1, 'u8', true],
    ]),
    ['copy', 0, 0, 10, 1, MOST - 9],
    ['copy', 1, 0, MOST + 1, 0, 0],
    ['share', 2, 1, 'f64', 8, null, 9], // A reading chose where it begins.
    ['share', 3, 1, 'u8', 0, null, 9], // Too long to tell of each element
    ['elements', 3],
    ['add', 4, null, MOST, null],
    ['isKnown', 4],
    ['add', 5, null, MOST + 1, null],
    ['isKnown', 5],
    ['text', 1, 1e6, 'a'.repeat(MOST + 1)],
    ['text', 0, 1e6, 'aé€'],
    ['read', 0, 3, 'u16', true],
  ];
  const same = (one) => one;
  const says = compare([...random, { about: 'large', line: { part: 'bytes', do: large } }], bytesFromJavaScript, same);
  const told = says.flat(2).map((one) => str(one));
  assert.ok(told.filter((one) => /\[\d+,\d+\]/.test(one)).length > COUNT, 'some were chosen');
});

// ---- Which entry of a list or Map holds what
/** src/taint-lists.js as c1-compare drives the lists of the core */
function listsFromJavaScript({ do: all }) {
  const fields = new Map();
  const lists = new Lists(fields);
  const [objects, nodes, picked] = [new Map(), new Map(), []];
  const valueOf = (v) => {
    if (v === null) return undefined;
    if (Array.isArray(v)) return new Ref(v[0], 'object', '');
    return typeof v === 'object' ? OTHER : v;
  };
  const shown = (one) => {
    if (!one) return null;
    if (one.op !== 'picked') return one.id;
    if (!picked.includes(one)) picked.push(one);
    return [picked.indexOf(one), ...one.args.map(shown)];
  };
  const of = (list) => list.map((id) => nodes.get(id));
  const run = {
    object: (id, isList, first) =>
      void objects.set(id, new Ref(id, isList ? 'Array' : 'object', isList ? String(first ?? '') || 'x' : '')),
    node: (id, v) => void nodes.set(id, { id, op: 'const', args: [], v: valueOf(v) }),
    iterate: (id, node) => void lists.iterate(id, nodes.get(node)),
    next: (id) => {
      const next = lists.next(id);
      return next && [shown(next.of), next.at];
    },
    write: (v, key, node) => {
      if (!fields.has(v.id)) fields.set(v.id, new Map());
      fields.get(v.id).set(placeOf(key), nodes.get(node));
      lists.wrote(v, placeOf(key), nodes.get(node));
    },
    choose: (v, by) => void lists.choose(v, nodes.get(by)),
    anywhere: (v, by) => void lists.choose(v, nodes.get(by), { isAny: true }),
    named: (v, name, by) => void lists.choose(v, nodes.get(by), { name: placeOf(name) }),
    change: (v, name, given, count, gone) => lists.change(name, v, of(given), count ?? objects.get(gone)),
    slice: (into, v, given) => lists.slice(into, objects.get(v), of(given)),
    copy: (into, parts) => {
      const one = (part) => (Array.isArray(part) ? { list: objects.get(part[0]) } : { node: nodes.get(part) });
      return lists.copy(into, parts.map(one));
    },
    mix: (v) => void lists.mix(v),
    length: (v, length) => void lists.setLength(v, length ?? NaN),
    count: (v) => lists.lengthOf(v) ?? null,
    at: (v, key) => shown(lists.at(v.id, placeOf(key))),
    all: (v) => [...(lists.all(v.id) ?? [])].map(([key, node]) => [String(key), shown(node)]),
    map: (v) => void lists.addMap(v.id),
    set: (v, key, node) => void lists.mapOf(v).set(Lists.keyOf(nodes.get(key)), nodes.get(node)),
    get: (v, key) => shown(lists.mapOf(v).get(Lists.keyOf(nodes.get(key)))),
    entries: (v) => [...lists.mapOf(v).values()].map((node) => [0, shown(node)]),
  };
  const out = [];
  for (const [what, id, ...given] of all) {
    const answer = run[what](/^(object|node|iterate|next)$/.test(what) ? id : objects.get(id), ...given);
    if (answer !== undefined) out.push(answer);
  }
  return out;
}

/** Lists that are written and changed as V8 would do it: a real one beside each says how long it is. */
function randomLists(seed) {
  const { below, pick } = randomFrom(seed);
  const all = [];
  const real = new Map(); // The lists as they would be
  const [nodes, others, maps, iterators] = [[], [], [], []];
  let id = 0;
  const node = (v) => {
    all.push(['node', ++id, v]);
    nodes.push(id);
    return id;
  };
  const values = [5, 0, -3, 2.5, null, true, {}, [77], [78], '', 'a', '3', '😀b', 'x\ud800'];
  const some = () => (nodes.length && below(4) ? pick(nodes) : node(pick(values)));
  const list = (length) => {
    const isKnown = length !== undefined || below(8) > 0;
    const count = length ?? below(9);
    all.push(['object', ++id, true, isKnown ? count : null]);
    real.set(id, isKnown ? Array(count).fill(0) : null);
    return id;
  };
  const one = () => pick([...real.keys()]);
  const known = () => {
    const ids = [...real].filter(([, entries]) => entries).map(([n]) => n);
    return ids.length ? pick(ids) : list(3);
  };
  const names = ['a', 'b', 'length2', '-1', -1, '01', 'x.1', 1.5, '3', '0', '4294967295', 5e9];
  const place = (v) => node(pick([0, 1, 2, below(12), -1 - below(4), null, 1.5, real.get(v)?.length ?? 0]));
  const given = (most) => Array.from({ length: below(most) }, some);
  // What V8 does with the real one says what it gives.
  const change = (v, name, nodesGiven, numbers = []) => {
    const entries = real.get(v);
    if (!entries) return void all.push(['change', v, name, nodesGiven, null, null]);
    const gave = entries[name](...(name === 'splice' ? numbers : nodesGiven));
    if (name !== 'splice') return void all.push(['change', v, name, nodesGiven, typeof gave === 'number' && /^(push|unshift)$/.test(name) ? gave : null, null]); // prettier-ignore
    all.push(['change', v, name, nodesGiven, null, list(gave.length)]);
  };
  const make = {
    list: () => void list(),
    object: () => {
      all.push(['object', ++id, false, null]);
      others.push(id);
    },
    write: () => {
      const v = below(6) ? one() : pick([...others, one()]);
      const entries = real.get(v);
      const key = below(5) ? below((entries?.length ?? 5) + 2) : pick(names);
      all.push(['write', v, key, some()]);
      if (entries && typeof placeOf(key) === 'number') entries[key] = 0;
    },
    cut: () => {
      const v = known();
      const length = below(real.get(v).length + 3);
      all.push(['write', v, 'length', node(length)]);
      real.get(v).length = length;
    },
    choose: () => all.push([pick(['choose', 'anywhere']), pick([...others, one(), one()]), some()]),
    named: () => all.push(['named', pick([...others, one()]), below(2) ? below(6) : pick(names), some()]),
    push: () => change(one(), 'push', given(4)),
    pop: () => change(one(), 'pop', []),
    shift: () => change(one(), 'shift', []),
    unshift: () => change(one(), 'unshift', given(4)),
    reverse: () => change(one(), 'reverse', []),
    splice: () => {
      const v = one();
      const [start, count] = [below(12) - 3, below(5)];
      const more = given(3);
      change(v, 'splice', [node(start), node(count), ...more], [start, count, ...more]);
    },
    unknown: () =>
      below(3) || all.push(['change', pick([...others, one()]), pick(['sort', 'push', 'fill']), [], null, null]),
    slice: () => {
      const v = one();
      const into = list(0);
      all.push(['slice', into, v, Array.from({ length: below(3) }, () => place(v))]);
      real.set(into, null);
      all.push(['length', into, null]);
    },
    copy: () => {
      const parts = Array.from({ length: below(4) }, () => (below(2) ? some() : [one()]));
      const into = list(0);
      all.push(['copy', into, parts]);
      real.set(into, null);
      all.push(['length', into, null]);
    },
    mix: () => below(3) || all.push(['mix', one()]),
    lose: () => {
      if (below(3)) return;
      const v = one();
      all.push(['length', v, null]);
      real.set(v, null);
    },
    iterate: () => {
      all.push(['iterate', ++id, some()]);
      iterators.push(id);
    },
    next: () => {
      const it = pick([...iterators, 1e6]);
      for (let n = 0; n < 4; n++) all.push(['next', it]);
    },
    map: () => {
      all.push(['object', ++id, false, null], ['map', id]);
      maps.push(id);
    },
    set: () => maps.length && all.push(['set', pick(maps), some(), some()]),
    get: () => maps.length && all.push(['get', pick(maps), some()]),
    entries: () => maps.length && all.push(['entries', pick(maps)]),
    at: () => all.push(['at', pick([...others, one()]), below(2) ? below(6) : pick([...names, 'length']), some()]),
    all: () => all.push(['all', pick([...others, one()])]),
    count: () => all.push(['count', pick([...others, one()])]),
  };
  list();
  const often = ['write', 'write', 'write', 'choose', 'named', 'splice', 'push', 'all', 'all'];
  for (let n = 10 + below(60); n > 0; n--) make[pick([...Object.keys(make), ...often])]();
  for (const v of [...real.keys(), ...others]) all.push(['all', v], ['count', v], ['all', v]);
  return { part: 'lists', do: all };
}

test('entries of lists and Maps that are moved in random ways are of the same nodes in Rust', { skip }, () => {
  const random = Array.from({ length: COUNT }, (_, n) => ({ about: `lists ${SEED + n}`, line: randomLists(SEED + n) }));
  // More than MOST_MOVED entries are not moved.
  const long = (count) => [
    ['object', 1, true, 0],
    ['node', 2, 5],
    ...Array.from({ length: count }, (_, key) => ['write', 1, key, 2]),
    ['change', 1, 'shift', [], null, null],
    ['count', 1],
    ['at', 1, count - 1],
  ];
  const large = [1000, 1001].map((count) => ({ about: `${count}`, line: { part: 'lists', do: long(count) } }));
  // One that loses most of its entries keeps the order of the others.
  const cut = [
    ...long(100).slice(0, -3),
    ['node', 3, 9],
    ...Array.from({ length: 70 }, (_, n) => ['change', 1, 'pop', [], null, null, n]),
    ['write', 1, 'a', 3],
    ['change', 1, 'push', [3, 2], 32, null],
    ['write', 1, 4, 3],
    ['all', 1],
  ];
  const all = [...random, { about: 'cut', line: { part: 'lists', do: cut } }, ...large];
  const says = compare(all, listsFromJavaScript, (one) => one);
  assert.deepEqual(
    says.slice(-2).map(([is]) => is),
    [true, false],
  );
});

// ---- What is known of a function by its name
const FACTS =
  'PASSES PROMISES CHANGES isView CALLS JOINS EACH ASKS TAKES WHOLE FILLS OBJECTS ABOUT BUILDS DEFINES MAPS PLAIN CIPHERS HOLDS SPACES SHARES'; // prettier-ignore
const isSo = (fact, name) => (fact.has ? fact.has(name) : fact.test ? fact.test(name) : fact(name));
const own = (table, name) => (Object.hasOwn(table, name) ? table[name] : null);
const namesFromJavaScript = ({ do: names }) =>
  names.map((name) => [
    FACTS.split(' ').flatMap((fact, n) => (isSo(known[fact], name) ? [n] : [])),
    own(known.PLACES, name) ?? [],
    own(known.GIVES, name) ?? [],
    own(known.ROWS, name),
    known.READS_ACCUMULATOR.test(name),
  ]);

test('the same is known of a function by its name in Rust', { skip }, () => {
  const { below, pick } = randomFrom(SEED);
  // Each word of both files, so that one that only one of them has is asked about.
  const files = ['../src/taint-names.js', '../core/src/taint/names.rs'];
  const texts = files.map((file) => readFileSync(new URL(file, import.meta.url), 'utf8'));
  const words = [...new Set(texts.join(' ').match(/[\w.[\]]*\w[\w.[\]]*/g))];
  const parts = ['Big', 'Int', 'Uint', 'Float', 'Byte', 'Array', 'Error', 'get', 'set', 'Data', '8', '64', '٣', '_', 'ö', '\n', ' ', '$']; // prettier-ignore
  const changed = [
    (name) => name + pick(parts),
    (name) => pick(parts) + name,
    (name) => name.slice(1),
    (name) => name.slice(0, -1),
    (name) => name + pick(words),
    (name) => pick(['get', 'set']) + pick(['', 'Big']) + pick(['Int', 'Uint', 'Float', 'Byte', name]) + below(99),
    (name) => `get${pick(['Float', 'Byte', name])}${pick(['Frequency', 'TimeDomain', name])}Data`,
    (name) => name[0].toUpperCase() + name.slice(1).toLowerCase(),
    (name) => `DeleteProperty${pick(['', 'Sloppy', name])}`,
  ];
  const random = Array.from({ length: COUNT * 20 }, () => pick(changed)(pick(words)));
  const names = [...new Set([...words, '', 'constructor', 'toLocaleString', 'generateKey', 'random', ...random])];
  const [says] = compare([{ about: 'names', line: { part: 'names', do: names } }], namesFromJavaScript, (one) => one);
  const seen = new Set(says.flatMap(([facts]) => facts));
  assert.equal(seen.size, FACTS.split(' ').length, 'each fact is true of some name');
});

// ---- Texts whose letters have sources of their own
const NONE = parts.NOTHING_FROM;
function union(a, b) {
  if (a === b || !b.size) return a;
  if (!a.size) return b;
  const all = new Map(a);
  for (const [name, how] of b) add(all, name, how);
  return all;
}
/** src/text-parts.js as c1-compare drives the texts of the core. A text that nobody knows is null. */
function partsFromJavaScript({ do: all }) {
  const made = [];
  const halves = new WeakSet(); // Letters of btoa, of which src/text-parts.js knows more
  const set = (list) => (list.length ? mapOf(list) : NONE);
  // Two letters that share one set are the same source to it, and those of the core are two.
  const apart = (part) => ({
    ...part,
    from: part.from.map((one, n) => (one.size && !halves.has(one) && one === part.from[n - 1] ? new Map(one) : one)),
  });
  const run = {
    text: (text, from) => ({ text, from: from.map(set) }),
    upper: (of) => parts.letterwise(of, (char) => char.toUpperCase()),
    lower: (of) => parts.letterwise(of, (char) => char.toLowerCase()),
    json: (of) => parts.letterwise(of, (char) => str(char).slice(1, -1)),
    escape: (of, isWhole) =>
      parts.letterwise(of, (char) => (char.isWellFormed() ? (isWhole ? encodeURI : encodeURIComponent)(char) : null)),
    unescape: (of, isWhole) => parts.unescaped(of, isWhole ? decodeURI : decodeURIComponent, union),
    btoa: (of) => {
      if (/[^\0-\xff]/.test(of.text)) return null;
      const known = new Set(of.from);
      const out = parts.toBase64(apart(of), union);
      for (const one of out.from) if (!known.has(one)) halves.add(one);
      return out;
    },
    atob: (of, isOne) => parts.fromBase64(of, union, isOne),
    along: (of, more) => (more.length ? { ...of, from: of.from.map((one) => union(one, set(more))) } : of),
    replace: (of, by, what, flags, isAll) => {
      const places = parts.placesOf(of.text, flags === null ? what : { source: what, flags }, isAll);
      const cut = (start, end) => ({ text: of.text.slice(start, end), from: of.from.slice(start, end) });
      return places && parts.replaced(of.text, places, cut, (n) => parts.written(by, places[n], cut));
    },
  };
  for (const [what, ...given] of all) {
    const count = { text: 0, join: given.length, replace: 2 }[what] ?? 1;
    const of = given.map((one, n) => (n < count ? made[one] : one));
    if (of.slice(0, count).includes(null)) made.push(null);
    else made.push(what === 'join' ? parts.join(of) : run[what](...of));
  }
  const shown = (one) => [...one].map(([name, how]) => [name, HOW.indexOf(how)]).sort(([a], [b]) => (a < b ? -1 : 1));
  return made.map((one) => one && [one.text, one.from.map(shown)]);
}

/** Texts that are changed, put together, coded and read again */
function randomParts(seed) {
  const { below, pick } = randomFrom(seed);
  // prettier-ignore
  const letters = [
    ...'abcXYZ012 %$&+/=;,"\\\n~',
    '%41', '%C3%A9', '%2f', '%', '$1', '$&', '$10', '$$', '\x00', '\x7f', 'é', 'ß', 'İ', 'ŉ', '€', '😀', '\ud83d', '\udc00', 'QUJD', 'YQ==', 'ff',
    'ก', '%E0%B8%81', 'aa', 'aaa',
  ];
  const names = ['a', 'b', 'c'];
  const several = () => names.filter(() => below(2)).map((name) => [name, 1 + below(3)]);
  const set = () => (below(3) ? [[pick(names), 1 + below(3)]] : several());
  const patterns = ['a', '[a-z]', '(\\d)(x)?', '(a)(x)?', '(.)(.)', '', 'x*', '$', '\\b', '(?:)', '[^a]+', '%..'];
  const flags = ['', 'g', 'gi', 'gu', 'u', 'y', 'gs', 'dg', 'm'];
  const all = [];
  const text = (most) => Array.from({ length: below(most) }, () => pick(letters)).join('');
  const add = () => {
    const own = text(9);
    all.push(['text', own, below(3) ? Array.from(own.split(''), set) : Array(own.length).fill(set())]);
  };
  // Most of the time the last one, so that what one coded the next one reads.
  const one = () => (below(3) ? all.length - 1 : below(all.length));
  const make = {
    text: add,
    join: () => all.push(['join', ...Array.from({ length: below(4) }, one)]),
    upper: () => all.push(['upper', one()]),
    lower: () => all.push(['lower', one()]),
    json: () => all.push(['json', one()]),
    escape: () => all.push(['escape', one(), !below(2)]),
    unescape: () => all.push(['unescape', one(), !below(2)]),
    btoa: () => all.push(['btoa', one()]),
    atob: () => all.push(['atob', one(), !below(2)]),
    along: () => all.push(['along', one(), set()]),
    replace: () => {
      const of = one();
      let by = one();
      if (below(2)) {
        const signs = pick(['$1', '$2', '-$1$2.', '$&$1', '$<a>', '$1$`', '$']);
        by = all.push(['text', signs, Array.from(signs, set)]) - 1;
      }
      if (below(2)) all.push(['replace', of, by, pick(['', 'a', 'aa', '%', '\ud83d', text(2)]), null, !below(2)]);
      else all.push(['replace', of, by, pick(patterns), pick(flags), false]);
    },
  };
  // The letters of btoa in another place among their four
  make.moved = () => {
    const first = below(2) ? 'A' : '';
    all.push(['btoa', one()], ['text', first, [...first].map(() => [])]);
    all.push(['replace', all.length - 2, all.length - 1, '^.', '', false], ['atob', all.length, !below(3)]);
  };
  for (let n = 1 + below(3); n > 0; n--) add();
  for (let n = 3 + below(9); n > 0; n--) make[pick([...Object.keys(make), 'btoa', 'atob', 'atob', 'unescape'])]();
  return { part: 'parts', do: all };
}

test('letters of texts that are changed in random ways have the same sources in Rust', { skip }, () => {
  const random = Array.from({ length: COUNT * 5 }, (_, n) => ({ about: `parts ${n}`, line: randomParts(SEED + n) }));
  // More places than are looked for, and as many
  const long = [100_000, 100_001].map((count) => ({
    about: `${count}`,
    line: {
      part: 'parts',
      do: [
        ['text', 'a'.repeat(count), Array(count).fill([])],
        ['text', '', []],
        ['replace', 0, 1, 'a', 'g', false],
        ['replace', 0, 1, 'a', null, true],
      ],
    },
  }));
  const says = compare([...random, ...long], partsFromJavaScript, (one) => one);
  const known = says.flat().filter((one) => one?.[1].some((from) => from.length));
  assert.ok(known.length > says.length * 2, `${known.length} texts have sources`);
});

// ---- What a promise is settled with
/** src/taint-promises.js as c1-compare drives the promises of the core. A node is a number. */
function promisesFromJavaScript({ do: all }) {
  const promises = new Promises();
  const [nodes, calls, reactions, objects] = [[], new Map(), [], new Map()];
  const codes = Array.from({ length: 9 }, (_, start) => ({ script: 1, start }));
  const about = { promise: ['object', ''], class: ['native', 'Promise'], other: ['native', 'Object'], object: ['object', 'Blob'] }; // prettier-ignore
  const objectOf = ([id, what]) => {
    if (!objects.has(id)) objects.set(id, new Ref(id, ...(about[what] ?? ['function', `1:${what}`])));
    return objects.get(id);
  };
  const valueOf = (v) => (Array.isArray(v) ? objectOf(v) : v === null ? undefined : typeof v === 'object' ? OTHER : v);
  const of = (list) => list.map((n) => nodes[n]);
  const ids = (list) => [...list].map((node) => node.id);
  const callOf = (n) => (calls.has(n) ? calls.get(n) : calls.set(n, {}).get(n));
  const run = {
    node: (v) => void nodes.push({ id: nodes.length, op: 'const', args: [], v: valueOf(v) }),
    gave: (v, maker) => void promises.gave(nodes[v].v, nodes[maker]),
    resolver: (call, v) => void promises.resolver(callOf(call), nodes[v].v),
    made: (call, v) => void promises.made(call === null ? undefined : callOf(call), nodes[v].v),
    resolves: (v, node) => promises.resolves(nodes[v].v, [nodes[node]]),
    waits: (generator, node, code) => void promises.waits(nodes[generator], nodes[node], codes[code]),
    ends: (out, node) => void promises.ends(nodes[out].v, nodes[node]),
    runsWith: (list, v) => {
      const generators = of(list).map((node) => node.v.id);
      return promises.runsWith(generators, nodes[v].v);
    },
    goesOn: (generator, code, v) => ids(promises.goesOn(nodes[generator], codes[code], nodes[v].v)),
    called: (name, self, given, out, fields) => {
      const call = { name, self: nodes[self], given: of(given) };
      return promises.called(call, nodes[out].v, () => new Map(of(fields).entries()));
    },
    has: (code) => promises.hasReactions(codes[code]),
    reaction: (code, v) => {
      const reaction = promises.reaction(codes[code], nodes[v].v);
      if (reaction) reactions.push(reaction);
      return reaction ? [ids(reaction.nodes), reaction.states.length] : null;
    },
    gives: (n, node) => {
      if (reactions[n]) promises.gives(reactions[n], nodes[node]);
    },
    settled: (node) => {
      const found = promises.settled(nodes[node]);
      if (!found) return null;
      if (found.op) return found.id;
      if (found.some) return ['some', ids(found.some)];
      if (found.entries) return ['entries', [...found.entries].map(([key, one]) => [key, one.id])];
      if (found.parts) return ['parts', ids(found.parts)];
      return found.maker ? ['maker', found.maker.id] : [];
    },
  };
  return all.map(([what, ...given]) => run[what](...given)).filter((answer) => answer !== undefined);
}

/** Promises that are made, waited for and settled in any order, also in ways that no program has */
function randomPromises(seed) {
  const { below, pick } = randomFrom(seed);
  const all = [];
  const [every, promises, functions, generators, others] = [[], [], [], [], []];
  let [id, reactions] = [0, 0];
  const node = (v, list) => {
    all.push(['node', v]);
    list.push(every.length);
    every.push(every.length);
    return every.length - 1;
  };
  const plain = () => node(pick([0, 1, 2, 2.5, null, {}]), others);
  const promise = () => node([++id, 'promise'], promises);
  const callback = () => node([++id, below(4)], functions);
  const generator = () => node([++id, 'object'], generators);
  const Promise = node([++id, 'class'], []);
  const Other = node([++id, 'other'], []);
  for (const make of [plain, plain, plain, promise, promise, callback, callback, callback, generator, generator])
    make();
  const again = (n) =>
    all.findLast(([what]) => what === 'node') && node(all.filter(([what]) => what === 'node')[n][1], []);
  const some = () => pick([pick(every), pick(promises), pick(others)]);
  const list = () => Array.from({ length: below(4) }, some);
  const make = {
    plain,
    promise,
    callback,
    generator,
    same: () => again(pick(every)), // Another node with the same value
    gave: () => all.push(['gave', some(), some()]),
    resolver: () => all.push(['resolver', below(3), pick(functions)]),
    made: () => all.push(['made', below(4) ? below(3) : null, pick(promises)]),
    resolves: () => all.push(['resolves', pick(functions), below(5) ? some() : null]),
    waits: () => all.push(['waits', pick(generators), some(), below(3)]),
    ends: () => all.push(['ends', pick(promises), below(5) ? some() : null]),
    runsWith: () => all.push(['runsWith', generators.filter(() => below(3)), some()]),
    goesOn: () => all.push(['goesOn', below(3) ? null : pick(generators), below(3), some()]),
    then: () => {
      const given = Array.from({ length: below(4) }, () => (below(4) ? pick(functions) : some()));
      all.push(['called', pick(['then', 'then', 'catch', 'finally', 'thenAll']), some(), given, pick(promises), []]);
    },
    class: () => {
      const name = pick(['resolve', 'reject', 'all', 'allSettled', 'race', 'any', 'withResolvers']);
      all.push(['called', name, below(5) ? Promise : Other, list().slice(0, 1), pick(promises), list()]);
    },
    has: () => all.push(['has', below(4)]),
    reaction: () => {
      all.push(['reaction', below(4), some()]);
      reactions++;
    },
    gives: () => all.push(['gives', below(reactions + 1), some()]),
    settled: () => all.push(['settled', pick(promises)]),
  };
  const often = ['then', 'then', 'then', 'reaction', 'reaction', 'gives', 'waits', 'waits', 'goesOn', 'settled'];
  for (let n = 10 + below(70); n > 0; n--) make[pick([...Object.keys(make), ...often])]();
  for (const one of promises) all.push(['settled', one]);
  return { part: 'promises', do: all };
}

test('what comes out of promises that are settled in random ways is the same in Rust', { skip }, () => {
  const random = Array.from({ length: COUNT * 5 }, (_, n) => ({
    about: `promises ${n}`,
    line: randomPromises(SEED + n),
  }));
  // Promises in one another, as deep as they are looked through and one deeper
  const deep = [999, 1000].map((count) => {
    const nodes = Array.from({ length: count }, (_, n) => ['node', [n + 1, 'promise']]);
    const ends = nodes.map((_, n) => ['ends', n, n + 1]);
    return { about: `${count}`, line: { part: 'promises', do: [...nodes, ['node', 7], ...ends, ['settled', 0]] } };
  });
  const says = compare([...random, ...deep], promisesFromJavaScript, (one) => one);
  assert.deepEqual(says.slice(-2), [[999], [null]]);
  const told = says.flat().map((one) => str(one));
  for (const what of ['some', 'entries', 'parts', 'maker'])
    assert.ok(told.filter((one) => one.startsWith(`["${what}"`)).length > COUNT / 10, what);
  assert.ok(told.filter((one) => /^\[\[\d+,\d+.*\],\d+\]$/.test(one)).length > COUNT / 20, 'several can be it');
});
