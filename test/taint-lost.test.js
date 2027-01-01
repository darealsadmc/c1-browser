// What a script can do to a reading before it hands it out. An answer may be coarse, it may say "unknown", but it must
// never take the reading for a constant. And constants must not become readings either.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { Worker } from 'node:worker_threads';
import { Shadow, stepsOf } from '../src/shadow.js';
import { doubts, follow } from '../src/taint.js';
import { run, skip } from './hook.js';

// The test program has no browser. Symbol.for() stands for a way out: it is a built-in this tool has no rule for.
async function said(source, more = []) {
  const { recording } = await run(source, true, undefined, ['--steps', ...more]);
  assert.deepEqual(recording.problems, []);
  const { handed, calls, unhandled } = follow(recording.records);
  assert.deepEqual(unhandled, {});
  assert.ok(calls, 'something was handed out');
  const names = handed
    .filter(({ to }) => /\bfor$/.test(to))
    .flatMap((h) => h.pieces.flatMap((p) => [...p.from.keys()]));
  return [...new Set(names)].join(' + ');
}

// Each hands out the clock, if not said otherwise below.
const LOST = {
  'variable by its other name': `globalThis.T = Date.now(); Symbol.for(T);`,
  'property by its other name': `var T = Date.now(); Symbol.for(globalThis.T);`,
  'variable through this': `T = Date.now(); Symbol.for(this.T);`,
  'variable by a name that was worked out': `var T; (() => { globalThis[['T'][0]] = Date.now(); })(); Symbol.for(T);`,
  'field of a literal': `const o = { a: Date.now() }; Symbol.for(o.a);`,
  'JSON of a literal': `Symbol.for(JSON.stringify({ a: Date.now() }));`,
  'spread text': `Symbol.for([...('k' + Date.now())].join(''));`,
  arguments: `function f() { return arguments[0]; } Symbol.for(f(Date.now()));`,
  'strict arguments': `function f() { 'use strict'; return arguments[1]; } Symbol.for(f(1, Date.now()));`,
  'more arguments': `function f(a) { return arguments[2]; } Symbol.for(f(1, 2, Date.now()));`,
  rest: `function f(a, ...b) { return b[1]; } Symbol.for(f(1, 2, Date.now()));`,
  'apply arguments': `function f() { return Math.max.apply(null, arguments); } Symbol.for(f(1, Date.now()));`,
  'field name': `Symbol.for(Object.keys({ [Date.now()]: 1 }).join());`,
  'field name json': `Symbol.for(JSON.stringify({ [Date.now()]: 1 }));`,
  'for in': `for (const k in { [Date.now()]: 1 }) Symbol.for(k);`,
  thrown: `try { throw Date.now(); } catch (e) { Symbol.for(e); }`,
  'thrown closure': `function f() { throw 'x' + Date.now(); } try { f(); } catch (e) { (() => Symbol.for(e))(); }`,
  'thrown error': `try { throw new Error('x' + Date.now()); } catch (e) { Symbol.for(e.message); }`,
  generator: `function* g() { yield Date.now(); } Symbol.for(g().next().value);`,
  'generator argument': `function* g(a) { yield 1; yield a; } const i = g(Date.now()); i.next(); Symbol.for(i.next().value);`,
  'generator variable': `function* g() { const a = Date.now(); yield 1; yield a + 1; } const i = g(); i.next(); Symbol.for(i.next().value);`,
  'generator send': `function* g() { const a = yield 1; Symbol.for(a); } const i = g(); i.next(); i.next(Date.now());`,
  'generator spread': `function* g() { yield 'a' + Date.now(); } Symbol.for([...g()].join());`,
  getter: `const o = { get a() { return Date.now(); } }; Symbol.for(o.a);`,
  'getter json': `const o = { get a() { return Date.now(); } }; Symbol.for(JSON.stringify(o));`,
  toJSON: `const o = { toJSON() { return Date.now(); } }; Symbol.for(JSON.stringify(o));`,
  toString: `const o = { toString() { return 'a' + Date.now(); } }; Symbol.for('' + o);`,
  template: `const o = { toString() { return 'a' + Date.now(); } }; Symbol.for(\`\${o}\`);`,
  valueOf: `const o = { valueOf() { return Date.now(); } }; Symbol.for(o * 2);`,
  'define getter': `const o = {}; Object.defineProperty(o, 'a', { get() { return Date.now(); } }); Symbol.for(o.a);`,
  'define value': `const o = {}; Object.defineProperty(o, 'a', { value: Date.now() }); Symbol.for(o.a);`,
  private: `class A { #p = Date.now(); get() { return this.#p; } } Symbol.for(new A().get());`,
  'private set': `class A { #p; set(v) { this.#p = v; } get() { return this.#p; } } const a = new A(); a.set(Date.now()); Symbol.for(a.get());`,
  symbol: `const s = Symbol(), o = {}; o[s] = Date.now(); Symbol.for(o[s]);`,
  static: `class A { static t = Date.now(); } Symbol.for(A.t);`,
  'static inherited': `class A { static t = Date.now(); } class B extends A {} Symbol.for(B.t);`,
  prototype: `function A() {} A.prototype.t = Date.now(); Symbol.for(new A().t);`,
  'object create': `const p = { t: Date.now() }; Symbol.for(Object.create(p).t);`,
  super: `class A { t() { return Date.now(); } } class B extends A { t() { return super.t(); } } Symbol.for(new B().t());`,
  'Date.now.call': `Symbol.for(Date.now.call(Date));`,
  'Reflect.apply': `Symbol.for(Reflect.apply(Date.now, Date, []));`,
  bound: `const n = Date.now.bind(Date); Symbol.for(n());`,
  'callback result': `Symbol.for([1].map(() => Date.now()).join());`,
  'callback native': `Symbol.for([1].map(Date.now).join());`,
  'callback param': `[Date.now()].forEach((x) => Symbol.for(x));`,
  replace: `Symbol.for('abc'.replace('b', () => Date.now()));`,
  'array from': `Symbol.for(Array.from({ length: 2 }, () => Date.now()).join());`,
  'float bits': `const f = new Float64Array(1), b = new Uint8Array(f.buffer); f[0] = Date.now(); Symbol.for(b[5] + ',' + b[4]);`,
  'buffer first': `const u = new ArrayBuffer(8), f = new Float64Array(u), b = new Uint8Array(u); f[0] = Date.now(); Symbol.for(b[5]);`,
  dataview: `const u = new ArrayBuffer(8), v = new DataView(u), b = new Uint8Array(u); v.setFloat64(0, Date.now()); Symbol.for(b[1]);`,
  'dataview get': `const v = new DataView(new ArrayBuffer(8)); v.setFloat64(0, Date.now()); Symbol.for(v.getUint8(1));`,
  subarray: `const b = new Uint32Array(4), c = b.subarray(1); c[0] = Date.now(); Symbol.for(b[1]);`,
  'typed set': `const b = new Uint8Array(4); b.set([1, 2], 1); b.set([Date.now() & 255]); Symbol.for(b.join());`,
  'nested parse': `Symbol.for(JSON.parse(JSON.stringify({ a: { b: Date.now() } })).a.b);`,
  'later nested': `const i = {}, l = [i]; const c = l.slice(); i.x = Date.now(); Symbol.for(JSON.stringify(c));`,
  'map object': `const i = {}, m = new Map(); m.set(1, i); m.set(2, {}); i.x = Date.now(); Symbol.for(JSON.stringify([...m.values()]));`,
  'grown while read': `const l = [1]; for (const x of l) { if (x === 1) l.push('t' + Date.now()); else Symbol.for(x); }`,
  assign: `Symbol.for(JSON.stringify(Object.assign({}, { a: Date.now() })));`,
  'spread object': `const o = { ...{ a: Date.now() } }; Symbol.for(o);`,
  'rest object': `const { a, ...o } = { a: 1, b: Date.now() }; Symbol.for(o.b);`,
  destructuring: `const [a, { b }] = [1, { b: Date.now() }]; Symbol.for(b);`,
  default: `function f(a = Date.now()) { return a; } Symbol.for(f());`,
  tagged: `const t = (s, x) => x; Symbol.for(t\`a\${Date.now()}\`);`,
  eval: `const t = Date.now(); Symbol.for(eval('t + 1'));`,
  'eval variable': `eval('var q = Date.now()'); Symbol.for(q);`,
  with: `const o = { q: Date.now() }; with (o) { Symbol.for(q); }`,
  Function: `Symbol.for(new Function('return Date.now()')());`,
  sort: `Symbol.for([3, Date.now()].sort().join());`,
  unshift: `const l = [1]; l.unshift(Date.now()); Symbol.for(l[0]);`,
  splice: `const l = [1, 2]; l.splice(0, 1, Date.now()); Symbol.for(l[0]);`,
  stack: `Symbol.for(new Error('x').stack);`,
  bigint: `Symbol.for((BigInt(Date.now()) * 2n).toString());`,
  long: `Symbol.for('x'.repeat(1500) + Date.now());`,
  proxy: `const p = new Proxy({}, { get: () => Date.now() }); Symbol.for(p.x);`,
  'proxy native': `const p = new Proxy({ x: Date.now() }, {}); Symbol.for(p.x);`,
  async: `(async () => { const t = Date.now(); await 1; Symbol.for(t); })();`,
  'await value': `(async () => { Symbol.for(await (async () => Date.now())()); })();`,
  then: `Promise.resolve(Date.now()).then((t) => Symbol.for(t));`,
  'reflect get': `Symbol.for(Reflect.get({ a: Date.now() }, 'a'));`,
  'date zone': `Symbol.for(new Date(5).toString());`,
  'optional chain': `const o = { a: { b: Date.now() } }; Symbol.for(o?.a?.b);`,
  'logical assign': `const o = {}; o.a ??= Date.now(); Symbol.for(o.a);`,
  'label in list name': `const l = []; l[Date.now() % 3] = 1; Symbol.for(JSON.stringify(l));`,
  'regexp groups': `Symbol.for(('x' + Date.now()).match(/x(?<a>\\d+)/).groups.a);`,
  'RegExp.$1': `/(\\d+)/.exec('x' + Date.now()); Symbol.for(RegExp.$1);`,
  'reflect construct': `Symbol.for(Reflect.construct(Date, []).getTime());`,
  'weak ref': `const o = { t: 0 }; const w = new WeakRef(o); o.t = Date.now(); Symbol.for(w.deref().t);`,
  setter: `let k; const o = { set a(v) { k = v; } }; o.a = Date.now(); Symbol.for(k);`,
  'class extends': `class A { constructor() { this.t = Date.now(); } } class B extends A {} Symbol.for(new B().t);`,
  'extends Array': ` class B extends Array {} const b = new B(); b.push(Date.now()); Symbol.for(b[0]);`,
  'array length': `const l = []; l.length = Date.now() % 9 + 1; Symbol.for(l.length);`,
};
// What these hand out has a name of its own.
const NAMED = {
  stack: /^Error\.stack$/,
  'callback native': /^now$/,
  'date zone': /^Date\.toString$/,
  'eval variable': /^global\.q$/,
  'RegExp.$1': /^RegExp\.\$1$/,
  'reflect construct': /getTime/,
};
const FIXED = {
  literal: `Symbol.for(JSON.stringify({ a: [1, 2, { b: 'c' }], d: null }));`,
  table: `const t = [1, 2, [3]]; Symbol.for(t[1] + t[2][0]);`,
  math: `Symbol.for(Math.PI * Math.floor(2.5));`,
  text: `Symbol.for('a'.repeat(3) + 'b'.charCodeAt(0) + [1, 2].map((x) => 1).length);`,
  class: `class A { constructor() { this.a = 1; } b() { return this.a; } } Symbol.for(new A().b());`,
  map: `const m = new Map([[1, 2]]); Symbol.for(m.get(1));`,
  regexp: `Symbol.for('abc'.replace(/b/g, 'c'));`,
  closure: `const f = () => { let n = 0; return () => ++n; }; const g = f(); g(); Symbol.for(g());`,
  long: `Symbol.for('${'x'.repeat(1500)}' + 1);`,
  big: `Symbol.for((5n + 1n).toString());`,
  arguments: `function f() { return arguments[0] + arguments.length; } Symbol.for(f(1));`,
  bytes: `const f = new Float64Array(1), b = new Uint8Array(f.buffer); f[0] = 1.5; Symbol.for(b[7]);`,
  iterate: `let h = 0; for (const x of [1, 2]) h += x; for (const k in { a: 1 }) h += k; Symbol.for(h);`,
  generator: `function* g() { yield 1; } Symbol.for(g().next().value);`,
  getter: `const o = { get a() { return 5; } }; Symbol.for(o.a);`,
  apply: `Symbol.for(String.fromCharCode.apply(null, [65, 66]));`,
  thrown: `try { throw 5; } catch (e) { Symbol.for(e); }`,
};

test('a reading is never taken for a constant', { skip, concurrency: 4 }, async (t) => {
  const all = Object.entries(LOST).map(([name, source]) =>
    t.test(name, async () =>
      assert.match(await said(source), (Object.hasOwn(NAMED, name) && NAMED[name]) || /Date\.now|unknown/),
    ),
  );
  await Promise.all(all);
});

test('a constant is never taken for a reading', { skip, concurrency: 4 }, async (t) => {
  const all = Object.entries(FIXED).map(([name, source]) =>
    t.test(name, async () => assert.equal(await said(source), '')),
  );
  await Promise.all(all);
});

// V8 begins the constructor of a class and the function that fills its fields at the same place. Before build 52 the
// recorder took them for one function.
test('private methods', { skip }, async () => {
  const source = `class A { #m() { return Date.now(); } get() { return this.#m(); } } Symbol.for(new A().get());`;
  assert.match(await said(source), /Date\.now/);
});

// Every page that calls Math.random once also calculates with Math.
for (const [name, code] of Object.entries({
  'Math.abs(560)': 'String(Math.abs(560))',
  'Math.PI': 'String(Math.PI)',
})) {
  test(`${name} does not come from an earlier Math.random()`, { skip }, async () =>
    assert.equal(await said(`Math.random(); Symbol.for('a' + ${code});`), ''),
  );
}

test('an answer of nothing beside a request is doubted', () => {
  const at = { process: 1, stream: 1 };
  const records = [
    { ...at, kind: 'FunctionCode', fields: { script: 7, function: 0 } },
    { ...at, kind: 'RequestStart', fields: { url: 'http://a/', stack: [{ script: 7 }] } },
    { ...at, kind: 'RequestStart', fields: { url: 'http://b/', stack: [{ script: 8 }] } },
  ];
  const run = { thread: '1:1', handed: [], odd: 0, unhandled: {} };
  assert.match(doubts(records, [run]).join(), /^the script made 1 requests, and no reading/);
  assert.deepEqual(doubts(records, [{ ...run, handed: [{}] }]), []);
  assert.deepEqual(doubts(records.slice(0, 1), [run]), [], 'nothing was sent either');
  assert.equal(doubts(records, [{ ...run, handed: [{}], odd: 2, unhandled: { New: 1 } }]).length, 2);
});

// A view and its buffer are each a reason for the other. Followed in a thread with a small heap, so that only the
// thread ends if this never does.
test('a part of a typed array can be followed', { skip, timeout: 600_000 }, async () => {
  const { recording } = await run('Symbol.for(new Uint8Array(8).subarray(1, 4).join())', true, undefined, ['--steps']);
  const follower = `const { workerData: w } = require('node:worker_threads');
    import(w.taint).then(({ follow }) => follow(w.records));`;
  const thread = new Worker(follower, {
    eval: true,
    workerData: { taint: new URL('../src/taint.js', import.meta.url).href, records: recording.records },
    resourceLimits: { maxOldGenerationSizeMb: 200 },
  });
  const failed = await new Promise((resolve) => thread.once('error', resolve).once('exit', () => resolve(null)));
  assert.equal(failed, null);
});

// The function lets the object through first and replaces its field afterwards.
test('a field replaced while JSON is written', { skip }, async () => {
  const source = `const d = 'k' + Date.now(); Symbol.for(JSON.stringify({ a: 1 }, (k, v) => (k ? d : v)));`;
  const { recording } = await run(source, true, undefined, ['--steps']);
  const names = follow(recording.records).handed.flatMap((h) => h.pieces.flatMap((p) => [...p.from.keys()]));
  assert.match(names.join(), /Date\.now|unknown/);
});

// Objects that hold what was made of them: each must have the sources of all, whichever is asked for first.
const CIRCLES = {
  'a list that holds its own text': "const o = [d, 'x']; o[1] = o.join(); o[2] = o.join(); Symbol.for(o[2] + o.length)",
  'two objects that hold each other':
    'const a = { n: 1 }, b = { n: 2 }; a.b = b; b.a = a; b.n = d; Object.assign(a, b); Symbol.for(String(Object.keys(a)) + a.n)',
  'a view and its buffer':
    'const b = new Uint8Array(8), v = b.subarray(1, 4); v[0] = d.charCodeAt(1); v.set(b.subarray(0, 2)); Symbol.for(b.join())',
  'views of views':
    'let v = new Uint8Array(64); v[9] = d.charCodeAt(1); for (let i = 0; i < 40; i++) v = v.subarray(0); Symbol.for(v.join())',
  'lists sorted into each other':
    'const l = [[d], [1]]; for (let i = 0; i < 30; i++) l[i % 2].push(l[(i + 1) % 2].slice().join()); Symbol.for(l[1].join())',
};
for (const [name, code] of Object.entries(CIRCLES)) {
  test(`${name} ends, and the reading is there`, { skip, timeout: 600_000 }, async () => {
    const { recording } = await run(`const d = 'k' + Date.now(); ${code};`, true, undefined, ['--steps']);
    const { handed, stopped } = follow(recording.records);
    assert.equal(stopped, false);
    const names = handed.flatMap((h) => h.pieces.flatMap((p) => [...p.from.keys()]));
    assert.match(names.join(), /Date\.now/);
  });
}

test('too many open values stop the search, and the answer says so', { skip }, async () => {
  const source = 'let h = Date.now(); for (let i = 0; i < 500; i++) h = h * 31 | 0; Symbol.for(String(h))';
  const { recording } = await run(source, true, undefined, ['--steps']);
  const cut = follow(recording.records, undefined, { most: 100 });
  const names = cut.handed.flatMap((h) => h.pieces.flatMap((p) => [...p.from.keys()]));
  assert.deepEqual([cut.stopped, names], [true, ['unknown: stopped, more sources may exist']]);
  assert.match(doubts(recording.records, [cut]).join(), /stopped, more sources may exist/);
  assert.equal(follow(recording.records).stopped, false);
});

// V8's trace shows such a function as if the one before had called it, because it starts deeper in the machine's stack.
test('callbacks that a built-in runs from deeper inside are not callbacks of each other', { skip }, async () => {
  const code = `const seen = [];
    function each(k, v) { seen.push(k); return v; }
    function twice(x) { return JSON.stringify({ x }, each).length * 2; }
    JSON.stringify({ a: { b: [1, 2] }, c: 3 }, each) + [3, 1, 2].map(twice) + seen.length`;
  const { recording, result } = await run(code, true, undefined, ['--steps']);
  const callers = [];
  const enter = (frame, caller) => callers.push(`${caller?.code.name ?? 'nobody'} > ${frame.code.name}`);
  const shadow = new Shadow(recording.records, { enter }).run(stepsOf(recording.records));
  assert.equal(result, '{"a":{"b":[1,2]},"c":3}14,14,1412');
  assert.deepEqual([shadow.odd, shadow.frames.length], [0, 1]);
  const counts = Object.fromEntries([...Map.groupBy(callers, (c) => c)].map(([c, all]) => [c, all.length]));
  assert.deepEqual(counts, { 'nobody > ': 1, ' > each': 6, ' > twice': 3, 'twice > each': 6 });
});

// The trace has the first 1024 letters of a text. Where nobody saw who gave it, it must not count as a constant.
const LONG = {
  // [program, what is said]. w is made of the clock.
  'spread before others': ['((a, b) => Symbol.for(a))(...[w], 1);', /^Date.now|^unknown/],
  'spread between others': ['((a, b) => Symbol.for(b))(1, ...[w], 2);', /^Date.now|^unknown/],
  'spread into the rest': ['((...a) => Symbol.for(a.join("")))(...[w], ...[1]);', /^Date.now|^unknown/],
  'a constructor': ['new (function (a) { Symbol.for(a); })(...[w], 1);', /^Date.now|^unknown/],
  'Reflect.construct': ['Reflect.construct(function (a) { Symbol.for(a); }, [w]);', /^Date.now|^unknown/],
  'into a generator': [
    'const g = (function* () { Symbol.for(yield 1); })(); g.next(); g.next(w);',
    /^Date.now|^unknown/,
  ],
  'a reviver': ['JSON.parse(JSON.stringify([w]), (k, v) => (k && Symbol.for(v), v));', /^Date.now|^unknown/],
  await: ['(async () => Symbol.for(await w))();', /^Date.now$/],
  'a promise': ['Promise.resolve(w).then((a) => Symbol.for(a));', /^Date.now$/],
  'a Map': ['new Map([[1, w]]).forEach((a) => Symbol.for(a));', /^Date.now$/],
  sort: ['[1, w].sort((a) => (Symbol.for(String(a)), 0));', /^Date.now$/],
  'given as it is': ['((a) => Symbol.for(a))(w);', /^Date.now$/],
  'a long constant': ['Symbol.for("y".repeat(3000)); (async () => Symbol.for(await "y".repeat(3000)))();', /^$/],
  'written in the code': [`((a) => Symbol.for(a))('${'y'.repeat(3000)}');`, /^$/],
};
for (const [name, [code, want]] of Object.entries(LONG))
  test(`a long text: ${name}`, { skip }, async () => {
    assert.match(await said(`const w = String(Date.now()).repeat(100); ${code}`), want);
  });

// In a page the script finds window there and did not make it, and the trace does not say what it is.
test('window, which was there before the script', { skip }, async (t) => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'c1-window-')), 'before.js');
  t.after(() => fs.rmSync(path.dirname(file), { recursive: true }));
  fs.writeFileSync(file, 'globalThis.window = globalThis.self = globalThis; globalThis.other = { T: 1 };');
  const before = [`--setup=${file}`];
  assert.equal(await said(`(() => { window.T = Date.now(); Symbol.for('t=' + T); })()`, before), 'Date.now');
  assert.equal(await said(`(() => { T = Date.now(); Symbol.for('t=' + window.T); })()`, before), 'Date.now');
  assert.equal(await said(`(() => { self.T = Date.now(); Symbol.for('t=' + T); })()`, before), 'Date.now');
  // Any other object has fields of its own.
  assert.equal(
    await said(`(() => { T = 1; other.S = Date.now(); Symbol.for('t=' + other.T + T); })()`, before),
    'global.other',
  );
});
