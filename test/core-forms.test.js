// What the walk does only for whoever makes a program of its formulas stays as it was stored:
// forms.rs, classes.rs, accessors.rs and closures.rs of core/src/walk. Each
// program has one form of the language that the trace says little about.
import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { statementsOf } from '../bench/mixed/index.js';
import { traceOf } from '../src/step-traces.js';
import { skip as noCore } from './built-core.js';
import { FOR_PROGRAMS, Kept, walked } from './core-walk.js';
import { skip as noHook } from './hook.js';
import { KINDS } from './one-instruction.js';

const skip = noCore || noHook;
const kept = new Kept('forms');
after(() => skip || kept.compare());
async function walk(source) {
  const [records] = await traceOf(source);
  for (const [name, way] of Object.entries(FOR_PROGRAMS)) {
    const said = walked(records, way);
    // How deep that one gets depends on how much room the stack has.
    const { events, fault } = source.includes('f(n + 1) + 1') ? said : kept.add(`${name}: ${source}`, said);
    assert.ok(events > 10 && !fault, name);
  }
}

const FORMS = {
  'spread of a list': `const f = (a) => [...a, 1].length; let s = 0; for (let i = 0; i < 4; i++) s += f([i, 2]); s;`,
  'spread into a call': `const g = (a, b, c) => a + b + c; const f = (l) => g(1, ...l); let s = 0; for (let i = 0;
    i < 4; i++) s += f([i, 2]) + Math.max(...[i, 3]) + Math.max(4, ...[i, 3]); s;`,
  copies: `let s = 0; for (let i = 0; i < 4; i++) { const o = { ...{ a: i, b: 2 } }; const p = { c: 3, ...o };
    const { a, ...rest } = p; s += a + rest.b + rest.c + p.a; } s;`,
  iterators: `let s = 0; function* g(n) { yield n; yield 2; } for (let i = 0; i < 4; i++) { const [a, b] = [i, 5];
    for (const x of [a, b]) s += x; for (const y of g(i)) s += y; const [p, ...q] = [i, 6, 7]; s += p + q[1]; } s;`,
  rest: `const f = (a, ...m) => a + m.length + (m[0] ?? 0); let s = 0; for (let i = 0; i < 4; i++) s += f(1, i) +
    f(...[i, 2, 3]) + f(1) + f.apply(null, [i, 4]) + ((...all) => all[1])(i, 9); s;`,
  'rest behind a spread': `const f = (a, ...m) => m[0] + m.length; let s = 0; for (let i = 0; i < 4; i++) s += f(1,
    2, ...[i, 3]) + f(...[i, 3]) + ((a, b, c, ...m) => m.length)(1, ...[i, 2, 3, 4]); s;`,
  'arguments are written': `function f(a, b) { arguments[0] = b; arguments[1]++; delete arguments[1]; b = 3;
    return a + b + (arguments[1] ?? 7); } let s = 0; for (let i = 0; i < 4; i++) s += f(i, 2) + f(i, 2, 5); s;`,
  names: `let s = ''; const o = { a: 1, b: 2, c: 3 }; for (let i = 0; i < 4; i++) { for (const k in o) {
    if (k === 'b') continue; s += k + o[k]; } for (const k in 'ab') s += k; for (const k in [1, 2]) s += k;
    for (const k in null) s += k; for (const k in {}) s += k; } s;`,
  'names that go': `let s = ''; for (let i = 0; i < 4; i++) { const o = { a: 1, b: 2, c: 3 }; for (const k in o) {
    if (i > 1) delete o.b; s += k; } } s;`,
  'regular expressions': `let s = 0; for (let i = 0; i < 4; i++) { const r = /b(.)/g; r.exec('abcbd' + i);
    s += r.lastIndex + 'x1y2'.replace(/\\d/g, 'z').length + 'a-b'.split(/-/u).length; } s;`,
  templates: `const t = (l, ...v) => l[0] + v[0] + l.raw[1] + l.length; let s = ''; for (let i = 0; i < 4;
    i++) s += t\`a\${i}b\\n\` + \`\${[i]}\` + \`\${{}}\`; s;`,
  'functions that are made': `let s = 0; for (let i = 0; i < 4; i++) { const f = (x) => x + i; s += f(1) + [1,
    2].map((x) => x * i)[1]; } s;`,
  'a throw': `let s = 0; for (let i = 0; i < 4; i++) { try { if (i % 2) throw { a: i }; null.x; } catch (e) {
    s += e.a ?? 7; } } s;`,
  'literals in literals': `let s = 0; for (let i = 0; i < 6; i++) { const o = { a: { b: [1, 2, { c: 3 }], d: 'x' },
    e: [[i], [5, 6]] }; s += o.a.b[2].c + o.a.b[i % 2] + o.e[1][1] + o.a.d.length; o.a.b[2].c = i; s += o.a.b[2].c;
    const p = [[1, 2], [3, 4]]; p[0] = [i]; s += p[0][0] + p[1][0] + p[1].length; } s;`,
  'literals that nobody reads': `let s = 0; for (let i = 0; i < 6; i++) { const o = { a: { b: 1 }, l: [[1], [2]] };
    o.a = i; o.l[1] = 4; s += o.a + o.l[1] + JSON.stringify(o).length + Object.keys(o).length; } s;`,
  'names of new objects': `let s = 0; for (let i = 0; i < 6; i++) { const o = {}; o.m = i; o['n' + (i % 2)] = 2;
    s += ('m' in o) + ('n0' in o) + ('z' in o) + ('1' in [1, 2]); delete o.m; s += 'm' in o; const l = []; l[0] = i;
    s += (0 in l) + ('0' in l); } s;`,
  'names of new objects in a condition': `let s = 0; for (let i = 0; i < 6; i++) { const o = {}; if (i % 2) o.a = 1;
    o.b = i; s += ('a' in o) + ('b' in o) + o.b; const p = { q: 1 }; s += 'q' in p; } s;`,
  'views of buffers': `const b = new ArrayBuffer(16); let s = 0; for (let i = 0; i < 6; i++) {
    const u = new Uint8Array(b, i); const d = new DataView(b, 2); u[0] = i; s += u.length + d.getUint8(0) +
    d.getUint16(0, true) + u.subarray(1).length + u.subarray(i % 2, 4)[0] + u.buffer.byteLength + new Uint8Array([1,
    i]).length; } s;`,
  counts: `let s = 0; let n = 0; const o = { c: 0 }; const l = [0, 0]; for (let i = 0; i < 6; i++) { n++; o.c++;
    l[i % 2]++; let k = i; k++; ++k; k--; s += n + o.c + l[0] + k + -i + +'3'; let t = '4'; t++; s += t; } s;`,
  'entries by input': `let s = 0; const l = [1, 2, 3, 4, 5]; const t = 'abcde'; for (let i = 0; i < 12; i++) {
    const at = i % 5; s += l[at] + t.charCodeAt(at) + t[at].length + l.at(-1) + l.at(at - 1) + t.charAt(at).length;
    } s;`,
  'functions chosen': `const all = [Math.max, Math.min, (a, b) => a - b]; const by = { add: (a, b) => a + b, mul: (a,
    b) => a * b }; let s = 0; for (let i = 0; i < 9; i++) { s += all[i % 3](i, 4); s += by[i % 2 ? 'add' : 'mul'](i,
    2); s += all[0].call(null, i, 1) + all[1].apply(null, [i, 3]); } s;`,
  'an iterator of its own': `let s = 0; for (let i = 0; i < 4; i++) { const it = { [Symbol.iterator]() { let n = i;
    return { next: () => ({ done: n > 4, value: n++ }) }; } }; for (const v of it) s += v; s += [...it].length; } s;`,
  'a copy over what is there': `let s = 0; for (let i = 0; i < 4; i++) { const q = { a: i, c: 3 }; const p = { a: i,
    b: 1, ...q }; s += p.a + p.b + p.c; p.a = i; s += p.a; } s;`,
  'arguments of a call by the language': `let s = 0; for (let i = 0; i < 4; i++) { s += [i, 7].map(function (x, y) {
    return arguments[0] + arguments[1] + arguments.length + x; })[1]; s += [3, i].reduce(function (a, b) { return a +
    arguments[1] + b; }); } s;`,
  'arguments under strict rules': `function f(a, b) { 'use strict'; const g = () => a + b; a = 5; arguments[1] = 9;
    return arguments[0] + g() + arguments[1]; } let s = 0; for (let i = 0; i < 4; i++) s += f(i, 2) + f(i, 3, 4); s;`,
  'arguments that functions share': `function f(a, b) { const g = () => a + b; arguments[0] = 7; let t = a;
    delete arguments[0]; arguments[0] = 9; b = 4; return g() + t + arguments[0] + arguments[1]; } let s = 0;
    for (let i = 0; i < 4; i++) s += f(i, 2) + f(i, 3, 4); s;`,
  'names that a function of the language wrote again': `let s = 0; for (let i = 0; i < 6; i++) { const o = {};
    o.m = i; Object.assign(o, { m: 2 }); s += ('m' in o) + o.m; const p = {}; p.q = 1; Object.freeze(p);
    s += 'q' in p; } s;`,
  'names and a function of the language': `let s = ''; for (let i = 0; i < 4; i++) { const o = { a: 1, b: i, c: 3 };
    for (const k in o) { if (i > 1) Reflect.deleteProperty(o, 'b'); s += k + JSON.stringify(o).length; } } s;`,
  'names of a list that gets shorter': `let s = ''; for (let i = 0; i < 4; i++) { const l = [1, 2, 3, 4];
    for (const k in l) { l.length = 3; s += k; } const m = [5, 6, 7]; for (const k in m) { m['length'] = 2; s += k;
    const key = 'len' + 'gth'; m[key] = 2; } } s;`,
  'errors of many functions': `const f1 = (a) => { throw a + 1; }, f2 = (a) => { throw a + 2; }, f3 = (a) => {
    throw a + 3; }, f4 = (a) => { throw a + 4; }, f5 = (a) => { throw a + 5; }, f6 = (a) => { throw a + 6; },
    f7 = (a) => { throw a + 7; }; const t = (f, i) => { try { f(i); } catch (e) { return e; } }; let s = 0;
    for (let i = 0; i < 3; i++) for (const f of [f1, f2, f3, f4, f5, f6, f7]) { s += t(f, i); try { f(i);
    } catch (e) { s += e; } } s;`,
  'objects with a name that never change': `const C = { ...{ a: 1, b: 2 } }, L = [...[1, 2], 3], R = ((a,
    ...r) => r)(...[1, 2, 3]), M = [], N = [], O = { p: [1, 2], q: { z: 4 } }; M[0] = 4; M[1] = 5; N.push(...[1, 2]);
    const f = (i) => C.a + C.b + L.length + R.length + M.length + N.length + O.p.length + O.q.z + i; let s = 0;
    for (let i = 0; i < 6; i++) s += f(i); s;`,
  'arguments of a function that the language calls with what nobody knows': `let s = 0; for (let i = 0; i < 4; i++) {
    s += 'ab1'.replace(/./g, function (m, at) { return arguments[0].length + arguments[1] + arguments.length + i;
    }).length; [3, i, 2].sort(function (a, b) { s += arguments[0]; return a - arguments[1]; }); JSON.parse('{"a":1}',
    function (k, v) { s += arguments[1] === v; return v; }); } s;`,
  'arguments of a strict function that the language calls': `let s = 0; for (let i = 0; i < 4; i++) { [3, i,
    2].sort(function (a, b) { 'use strict'; s += arguments[0]; return a - arguments[1]; }); s += 'ab1'.replace(/./g,
    function (m, at) { 'use strict'; return arguments[0].length + arguments[1] + i; }).length; } s;`,
  'rest behind bind and a spread': `const g = ((...all) => all.length + (all[1] ?? 0)).bind(null, 1); let s = 0;
    for (let i = 0; i < 4; i++) { const l = [i, 2]; s += g(...l) + g(3, ...l) + g.call(null, ...l) + g.apply(null, l);
    } s;`,
};
const CLASSES = {
  'spread into new': `function P(a, b) { this.v = a - b; } let s = 0; for (let i = 0; i < 4; i++) { s += new P(...[i,
    2]).v + new P(...[i], 2).v; s += new Array(...[i, 1]).length; } s;`,
  classes: `class A { constructor(x) { this.x = x; } get() { return this.x; } } class B extends A {
    constructor(x) { super(x + 1); this.y = 2; } get() { return super.get() * this.y; } } let s = 0; for (let i = 0;
    i < 6; i++) s += new B(i).get(); s;`,
  'classes of the language': `class E extends Error { constructor(m) { super(m); this.n = m.length;
    } } class M extends Map {} class O extends Object { constructor() { super(); this.a = 1; } } let s = 0;
    for (let i = 0; i < 5; i++) { s += new E('ab' + i).n + new M().size + new O().a; } s;`,
  'a class that nobody ran': `let s = 0; class A {} class B extends A { constructor(a) { super(); this.a = a;
    } } for (let i = 0; i < 5; i++) { const b = new B(i); s += b.a; b.c = 1; s += b.c; } s;`,
  'classes in a loop': `let s = 0; for (let i = 0; i < 5; i++) { const K = class extends (i % 2 ? Object : Map) {
    constructor() { super(); this.i = i; } }; s += new K().i; const L = class extends K { m() { return super.m2?.() ??
    1; } }; s += new L().m(); } s;`,
  'functions as constructors': `function F(a) { this.a = a; } function G(a) { return { a };
    } F.prototype.m = function () { return this.a; }; let s = 0; for (let i = 0; i < 4; i++) s += new F(i).m() +
    new G(i).a + new (F.bind(null, i))().a; s;`,
  'a parent out of a list': `class A { m() { return 1; } } class B { m() { return 2; } } const all = [A, B];
    let s = 0; for (let i = 0; i < 6; i++) { class K extends all[i % 2] { constructor(x) { super(); this.x = x;
    } n() { return super.m() + this.x; } } s += new K(i).n(); } s;`,
  'a constructor that nobody wrote and a spread': `class A { constructor(a, b, c) { this.v = a + b * c;
    } } class B extends A {} class C extends B {} let s = 0; for (let i = 0; i < 6; i++) s += new B(1, ...[i, 2]).v +
    new C(i, 2, ...[3]).v + new C(...[i, 2, 3]).v; s;`,
  'an object that is passed on before it has a number': `const seen = []; const add = (o, n) => { seen.push(o);
    return n; }; class A {} class B extends A { constructor(i) { super(); this.i = add(this, i);
    } } class C extends A { constructor(i) { super(); add(this, i); this.j = i; } } let s = 0; for (let i = 0; i < 6;
    i++) { s += new B(i).i + new C(i).j; } s + seen.length;`,
};
const ACCESSORS = {
  'classes without constructors': `class A { constructor(...x) { this.x = x.length;
    } } class B extends A {} class C extends B { z = 3; } let s = 0; for (let i = 0; i < 6; i++) s += new C(i, 2).x +
    new C(...[i]).z; s;`,
  fields: `class B { q = 1; static s = 4; } class C extends B { #p = 2; constructor() { super(); this.r = this.q +
    this.#p; } has(o) { return #p in o; } } let s = 0; for (let i = 0; i < 6; i++) { const c = new C(); s += c.r +
    C.s + c.has(c) + c.has({}); } s;`,
  'getters and setters': `let s = 0; for (let i = 0; i < 4; i++) { let v = i; const o = { get v() { return v + 1; },
    set v(w) { v = w * 2; }, b: 1 }; s += o.v; o.v = 5; o.v += 1; s += o.v + o.b; } s;`,
  'getters with names that are worked out': `let s = 0; for (let i = 0; i < 4; i++) { let v = i; const k = 'v' +
    (i % 2); const o = { get [k]() { return v + 1; }, set [k](w) { v = w; } }; s += o[k]; o[k] = 7; s += o.v0 ?? o.v1;
    } s;`,
  'accessors that are defined': `let s = 0; for (let i = 0; i < 4; i++) { const o = { p: i };
    Object.defineProperty(o, 'v', { configurable: true, get() { return this.p; }, set(w) { this.p = w; } });
    o.v = o.v + 1; o.__defineGetter__('w', () => 3); o.__defineSetter__('w', function (x) { this.p += x; }); o.w = 2;
    s += o.v + o.w; Object.defineProperty(o, 'v', { value: 9, configurable: true }); } s;`,
  'accessors that go': `let s = 0; for (let i = 0; i < 4; i++) { const o = { get v() { return 1; }, get w() {
    return 2; }, get w2() { return this.v; } }; s += o.v + o.w2; delete o.v; s += o.v ?? 5; const p = { get a() {
    return 1; }, a: 3 }; s += p.a; } s;`,
  'accessors of the language': `let s = 0; const m = new Map([[1, 2]]);
    const get = Object.getOwnPropertyDescriptor(Map.prototype, 'size').get; for (let i = 0; i < 4; i++) {
    const o = Object.defineProperty(new Map([[i, 1]]), 'n', { get, set: Map.prototype.clear }); s += o.n; o.n = 3;
    s += o.size; } s;`,
  'accessors of a class': `class A { #p; constructor(p) { this.#p = p; } get p() { return this.#p; } set p(v) {
    this.#p = v; } static of(x) { return new this(x); } } class B extends A { #q = 5; sum() { return super.p +
    this.#q; } } let s = 0; for (let i = 0; i < 6; i++) { const b = B.of(i); b.p = i * 2; s += b.sum() + b.p; } s;`,
  'a value over an accessor': `let s = 0; for (let i = 0; i < 6; i++) { const o = {}; Object.defineProperty(o, 'v', {
    get: () => i, configurable: true }); s += o.v; Object.defineProperty(o, 'v', { value: 3, writable: true,
    configurable: true }); s += o.v; o.v = 4; s += o.v; } s;`,
  'a field over an accessor': `class A { constructor(i) { Object.defineProperty(this, 'v', { get: () => i,
    configurable: true }); this.w = this.v; } } class B extends A { v = 5; } let s = 0; for (let i = 0; i < 6; i++) {
    const b = new B(i); s += b.v + b.w; b.v = 6; s += b.v; } s;`,
  'a list that grows at its end': `let s = 0; for (let i = 0; i < 6; i++) { const l = []; l[l.length] = i;
    l[l.length] = 2; s += l.length + l[0]; l.push(3); l.push(4, 5); l[l.length] = 6; s += l.length + l.pop() +
    l.pop() + l.length; } s;`,
  'a trap that has the object itself': `let s = 0; for (let i = 0; i < 4; i++) { const h = { get(t, k) {
    return k.length + i; } }; Object.setPrototypeOf(h, new Proxy({}, h)); s += h.zzz + h.abcd; const k = {
    toString() { return 'at'; } }; k.at = i; s += k[k]; } s;`,
  'lists that are classes': `class L extends Array { constructor(i) { super(); this.length = 2; this.k = i;
    } } class M extends Array { constructor(i) { super(); this[0] = i; this[1] = 4; this[this.length] = 7;
    } } let s = 0; for (let i = 0; i < 6; i++) { const l = new L(i), m = new M(i); s += l.length + l.k + m.length +
    m[0] + m[2]; l.push(i); m.push(3); s += l.length + m.length + m.pop(); } s;`,
};
const CLOSURES = {
  'closures over variables': `let s = 0; for (let i = 0; i < 6; i++) { const a = i + 1; let b = 2;
    const f = (x) => x + a; const g = (x) => x * b + a; s += f(1) + g(2) + [1, 2].map(f)[1] + [3,
    4].filter((x) => x > a).length; b = 3; s += g(1); } s;`,
  'closures that change variables': `let s = 0; for (let i = 0; i < 6; i++) { let sum = i, n = 0; [1, 2,
    3].forEach((x) => { sum += x; n++; }); s += sum + n; const h = () => { n++; }; h(); [4].forEach(h); s += n; } s;`,
  'two that change them': `let s = 0; for (let i = 0; i < 6; i++) { let n = i; const t = [1, 2].map((x) => { n += x;
    return n; }).reduce((a, b) => { n = a; return a + b; }, 0); s += t + n; s += 'abc'.replace(/b/, () => { n = 7;
    return 'z'; }).length + n; } s;`,
  'functions made early': `let s = 0; for (let i = 0; i < 6; i++) { s += f(1); const a = i; s += g(2);
    function g(x) { return x + a; } let c = 5; function f(x) { return x + 1; } const l = [g]; s += l[0](3) +
    [1].map(g)[0] + c; } s;`,
  'functions made early and called late': `function m(i) { const q = h; const a = i * 2; const b = a + 1;
    return q(1) + h(2) + [5].map(h)[0]; function h(x) { return x + a + b; } } let s = 0; for (let i = 0; i < 6;
    i++) s += m(i); s;`,
  'functions in functions': `const mk = (a) => { let c = a; return { up: () => ++c, get: () => c, both: () => {
    const d = c; return () => d + c; } }; }; let s = 0; for (let i = 0; i < 6; i++) { const o = mk(i); o.up(); o.up();
    s += o.get() + o.both()(); } s;`,
  'scopes in loops': `let s = 0; const all = []; for (let i = 0; i < 5; i++) { for (let j = 0; j < 2; j++) {
    const k = i * j; { const m = k + 1; all.push(() => m + k + j + i); } } } for (const f of all) s += f(); s;`,
  'what is caught in a closure': `let s = 0; for (let i = 0; i < 6; i++) { try { throw i; } catch (e) {
    const f = () => e + 1; s += f() + [1].map((x) => x + e)[0]; e = 3; s += e; } } s;`,
  'functions that are the same': `function k() { return 1; } let s = 0; for (let i = 0; i < 6; i++) {
    const f = () => 4; const g = function () { return k(); }; s += f() + g() + [1].map(f)[0] + (f === g ? 1 : 0); } s;`,
  'generators in closures': `let s = 0; for (let i = 0; i < 5; i++) { const g = function* () { let q = i;
    while (q < 7) yield q++; }; for (const v of g()) s += v; s += [...g()].length; } s;`,
  'with and eval scopes': `let s = 0; for (let i = 0; i < 5; i++) { const o = { a: i }; s += new Function('o',
    'with (o) { const f = () => a + 1; return f() + a; }')(o); s += (0, eval)('((x) => () => x)')(i)(); } s;`,
  'functions made early, many of them': `function m(i) { const q = [h, k, l]; const a = i * 2; const b = a + 1;
    const c = b + a; return q[0](1) + h(2) + k(3) + l(4) + [5].map(h)[0] + [6].map(k)[0]; function h(x) { return x +
    a + b; } function k(x) { return x * b; } function l(x) { return x - c; } } let s = 0; for (let i = 0; i < 14;
    i++) s += m(i); s;`,
  'early functions with constants': `function run(i) { { const w = use; const a = 3; let b = i; b++; s += use(1) +
    w(2) + [b].map(use)[0]; function use(x) { return x + a; } } } let s = 0; for (let i = 0; i < 14; i++) run(i); s;`,
  'long calls that change variables': `let s = 0; const all = Array.from({ length: 40 }, (_, n) => n);
    for (let i = 0; i < 6; i++) { let sum = i, n = 0; all.forEach((x) => { sum += x; n++; }); s += sum + n;
    all.forEach((x) => { n -= x; }); s += n; } class A { constructor(l) { this.v = 0; for (const x of l) this.v += x;
    } } class B extends A { constructor(l) { super(l); this.w = this.v; } } class C extends B {} s += new C(all).w; s;`,
  'objects with a name that are made of what changes': `const mk = (k) => { const C = { ...{ a: k, b: 2 } },
    L = [...[k, 2], 3], R = ((a, ...r) => r)(...[1, k, 3]), N = []; N.push(...L); return () => C.a + C.b + L.length +
    R.length + N.length; }; const fs = [mk(1), mk(2)]; let s = 0; for (let i = 0; i < 6; i++) s += fs[i % 2](); s;`,
  'early functions that are kept first': `let s = 0; const seen = []; function m(i) { const q = [h, k];
    const a = i * 2; const b = a + 1; seen.push(h); const o = { f: null }; Reflect.set(o, 'f', k); return o.f(1) +
    seen.length + q[0](2) + String(k).length; function h(x) { return x + a + b; } function k(x) { return x * b;
    } } for (let i = 0; i < 14; i++) s += m(i); s;`,
  'early functions of many places': `let s = 0; const seen = []; function m(i) { const o = {}; const q = [a1, a2, a3,
    a4, a5, a6, a7, a8]; const a = i * 2; const b = a + 1; Reflect.set(o, 'a', a1); Reflect.set(o, 'b', a2);
    Reflect.set(o, 'c', a3); Reflect.set(o, 'd', a4); Reflect.set(o, 'e', a5); Reflect.set(o, 'f', a6); Reflect.set(o,
    'g', a7); Reflect.set(o, 'h', a8); return q[i % 8](1) + o.b(2) + o.c(3) + o.g(1); function a1(x) { return x + a;
    } function a2(x) { return x + b; } function a3(x) { return x + a + b; } function a4(x) { return x * a + b;
    } function a5(x) { return x - a - b; } function a6(x) { return x * b; } function a7(x) { return a - x;
    } function a8(x) { return b - x; } } for (let i = 0; i < 9; i++) s += m(i); s;`,
};
// An operation that fails is a step, and what it gives is the error.
const FAILS = {
  'what fails': `let s = 0; const t = (f) => { try { return f(); } catch (e) { return e.name.length +
    e.message.length; } }; for (let i = 0; i < 6; i++) { const o = [[1], null][i & 1]; s += t(() => o[0]);
    s += t(() => o.length + 1); s += t(() => o.join()); s += t(() => 0 in o); s += t(() => [] instanceof (i & 1 ? 5 :
    Array)); s += t(() => nobody); s += t(() => new (i & 1 ? 5 : Set)([1]).size); s += t(() => [...(i & 1 ? 5 : [1,
    2])].length); } s;`,
  'what fails where it is caught': `let s = 0; for (let i = 0; i < 6; i++) { const o = [[1], null][i & 1]; try {
    s += o[0]; } catch (e) { s += e.message.length; } try { s += o[i]; } catch (e) { s += e.name.length; } try {
    for (const v of (i & 1 ? 5 : [1])) s += v; } catch (e) { s += e.message.length; } try { const [a, b] = o; s += a;
    } catch { s++; } try { nobody; } catch (e) { s += e.message.length; } } s;`,
  'symbols that fail': `let s = 0; const y = Symbol('a'); for (let i = 0; i < 6; i++) { const v = i & 1 ? y : 3;
    try { s += v + 1; } catch (e) { s += e.message.length; } try { s += -v; } catch (e) { s++; } try {
    s += \`\${v}\`.length; } catch (e) { s += 2; } try { let w = v; w++; s += w; } catch (e) { s += 3; } try {
    s += v & 1; } catch (e) { s += 4; } try { s += +v; } catch (e) { s += 5; } } s;`,
  'values that fail when they become numbers': `let s = 0; for (let i = 0; i < 6; i++) { const o = { valueOf() {
    if (i & 1) throw i; return 2; } }; try { s += o + 1; } catch (e) { s += e; } try { s += o * i; } catch (e) {
    s += e; } try { s += -o; } catch (e) { s += e; } try { s += Math.max(o, 1); } catch (e) { s += e; } } s;`,
  'accessors that fail': `let s = 0; for (let i = 0; i < 6; i++) { const o = { get v() { if (i & 1) throw { i };
    return 1; }, set v(w) { null.x; } }; try { s += o.v; } catch (e) { s += e.i; } try { o.v = 3; } catch (e) {
    s += e.message.length; } try { null.q = i; } catch (e) { s++; } try { delete null.q; } catch (e) { s++; } } s;`,
  'functions of the language that fail': `let s = 0; for (let i = 0; i < 6; i++) { try { s += JSON.parse(['[1]',
    '[1,'][i & 1])[0]; } catch (e) { s += e.name.length; } try { s += new Array(i - 3).length; } catch (e) {
    s += e.message.length; } try { s += 'a'.repeat(2 - i).length; } catch (e) { s++; } try { s += [1, 2].map((x) => {
    if (x > i) throw x; return x; }).length; } catch (e) { s += e; } try { [].reduce((a, b) => a); } catch (e) {
    s += e.message.length; } } s;`,
  'functions that fail many levels up': `let s = 0; const a = (o) => o.x.y, b = (o) => a(o) + 1, c = (o) => { try {
    return b(o); } finally { s++; } }; for (let i = 0; i < 6; i++) { try { s += c(i & 1 ? {} : { x: { y: i } });
    } catch (e) { s += e.message.length; } } s;`,
  'too many calls': `let s = 0; const f = (n) => f(n + 1) + 1; for (let i = 0; i < 1; i++) { try { f(0);
    } catch (e) { s += e.name.length; } } s;`,
  'an error thrown again': `let s = 0; for (let i = 0; i < 6; i++) { try { try { if (i & 1) null.x; s++;
    } catch (e) { s += e.message.length; throw e; } finally { s += 2; } } catch (e) { s += e.name.length; } try {
    try { throw { i }; } finally { s++; } } catch (e) { s += e.i; } } s;`,
  'generators that fail': `let s = 0; function* g(i) { try { yield 1; yield null.x; } catch (e) {
    yield e.message.length; } if (i & 1) throw i; yield 5; } for (let i = 0; i < 6; i++) { try {
    for (const v of g(i)) s += v; } catch (e) { s += e; } const h = g(i); h.next(); try { h.throw(new Error('a'));
    s++; h.throw(4); } catch (e) { s += e; } } s;`,
  'classes that fail': `class A { constructor(i) { if (i & 1) null.x; this.i = i; } } class B extends A {
    constructor(i) { super(i); this.j = i; } } class C extends A { constructor(i) { if (i > 3) super(i);
    } } let s = 0; for (let i = 0; i < 6; i++) { try { s += new B(i).j; } catch (e) { s += e.message.length; } try {
    s += new C(i).i; } catch (e) { s += e.name.length; } try { A(); } catch (e) { s += e.message.length; } } s;`,
  'constants that are not there yet': `let s = 0; for (let i = 0; i < 4; i++) { try { s += late; } catch (e) {
    s += e.name.length; } const late = i; s += late; try { const k = 1; k = i; } catch (e) { s += e.message.length;
    } } s;`,
};
// How long a list is in the middle of an instruction hangs on what it was before.
const LENGTHS = {
  'own lists that are moved from their end': `let s = 0; for (let i = 0; i < 40; i++) { const l = [i, i + 1, i + 2];
    if (i % 2 === 0) { const x = [i]; s += x[0]; } l.reverse(); s += l[0] * 3 + l[2]; } for (let i = 0; i < 40; i++) {
    const l = [i, i + 1, i + 2]; if (i % 2 === 0) { const x = [i]; s += x[0]; } l.fill(i * 2, -2);
    s += l[2] + l[1] + l[0]; } for (let i = 0; i < 40; i++) { const l = [i, i + 1, i + 2]; if (i % 2 === 0) {
    const x = [i]; s += x[0]; } const u = l.splice(-2, 1, 5, i); s += u[0] + l[1] + l[0] + l[3] + l.shift(); } s;`,
  'the length of another list': `const a = [[1, 2], [3], [4, 5, 6]], b = [[1, 2, 3], [7, 8], [9, 9, 9, 9]]; let s = 0;
    for (let i = 0; i < 12; i++) { const l = a[i % 3], m = b[i % 3]; l[m.length] = i; s += l.length;
    l[m.length + 1] = 2; s += l.length; l.length = 1 + i % 2; m[l.length + 3] = 1; s += m.length; m.length = 3; } s;`,
  'less than nothing': `const all = [[1], [2, 3], [4]]; let s = 0; for (let i = 0; i < 12; i++) { const l = all[i % 3];
    l.pop(); l.pop(); l.pop(); s += l.length; l.push(1); s += l.length; l.length = 0; l.push(2); l.push(3); l.pop();
    l.pop(); l.pop(); s += l.length; l.push(4); s += l[0] + l.length; } s;`,
  'splice with counts': `let s = 0; for (let i = 0; i < 6; i++) { const l = [1, 2, 3, 4, i]; const t = l.splice(1,
    i % 3); s += t.length + l.length; const u = l.splice(-1); s += u[0]; l.splice(0, 1, 9, 8); s += l[0];
    const n = l.length; s += l.splice(n - 1, 1).length; } s;`,
  arguments: `function f(a, b) { a = a + 1; return arguments[0] + arguments[1] + arguments.length;
    } function g(a) { "use strict"; a = 5; return arguments[0] + arguments[1]; } let s = 0; for (let i = 0; i < 4;
    i++) s += f(i, 2, 3) + g(i, 7) + f(...[i, 2]) + f.call(null, i, 1); s;`,
  'lists that are filled': `let s = 0; for (let i = 0; i < 6; i++) { const l = []; for (let j = 0; j < i;
    j++) l[j] = j * 2; s += l.length + (l[1] ?? 0); const m = [7, 8]; m[i % 2] = i; s += m[0] + m.length; } s;`,
  'variables that a text of code uses': `const all = []; function f(t) { let n = 0; const g = function () {
    all[n] = eval(t); n++; return typeof n; }; g(); return g(); } f('1'); f('n + all.length'); f('all[0]');
    f('var late = n; late + 1'); all.length;`,
  'a stack over instructions': `const st = []; let s = 0; for (let i = 0; i < 9; i++) { switch (i % 3) { case 0:
    st.push(i); st.push(i + 1); break; case 1: st.push(st.pop() + st.pop()); st[st.length] = 1; break; default:
    s += st.pop() + st.pop(); s += st.length; } } s;`,
  'splice of a spread': `let s = 0; for (let i = 0; i < 4; i++) { const l = [1, 2, 3, i]; l.splice(...[0, 1]);
    s += l.length + l[0]; l.push(8); s += l.length + l[3]; const n = [4, 5]; n.push(...[i, 2]); s += n.length + n[2];
    n.push(1); s += n.length; } s;`,
  'splice that takes as many as somebody says': `let s = 0; for (let i = 0; i < 9; i++) { const st = [i, 1, 2, 3, 4,
    5]; const n = i % 4 + 1; const got = st.splice(st.length - n, n); s += got.length + got[0] + st.length;
    const m = st.splice(-n, n); s += m.length; } s;`,
  'literals of many functions': `const f1 = (a) => ({ x: [[a, 1], [2, 3]] }), f2 = (a) => ({ x: [[a, 1], [2, 3]] }),
    f3 = (a) => ({ x: [[a, 1], [2, 3]] }), f4 = (a) => ({ x: [[a, 1], [2, 3]] }), f5 = (a) => ({ x: [[a, 1], [2,
    3]] }), f6 = (a) => ({ x: [[a, 1], [2, 3]] }), f7 = (a) => ({ x: [[a, 1], [2, 3]] }); let s = 0; for (let i = 0;
    i < 3; i++) for (const f of [f1, f2, f3, f4, f5, f6, f7]) { const o = f(i); s += o.x[1][0] + o.x[0][1] +
    o.x.length; } s;`,
  'splice in the middle': `let s = 0; for (let i = 0; i < 9; i++) { const st = [i, 1, 2, 3, 4, 5]; const n = i % 3 +
    1; const got = st.splice(st.length - 4, n, 9); s += got.length + got[0] + st.length + st[st.length - 1]; } s;`,
  'lists inside of a literal that change once they have a number': `const f1 = (a) => ({ x: [a, 1], y: [2] }),
    f2 = (a) => ({ x: [a, 1], y: [2] }), f3 = (a) => ({ x: [a, 1], y: [2] }), f4 = (a) => ({ x: [a, 1], y: [2] }),
    f5 = (a) => ({ x: [a, 1], y: [2] }), f6 = (a) => ({ x: [a, 1], y: [2] }); let s = 0; for (let i = 0; i < 4;
    i++) for (const f of [f1, f2, f3, f4, f5, f6]) { const o = f(i); const l = o.x; l[l.length] = 7; l.push(i);
    s += l.length + l.pop() + l.length; o.y.push(i); o.y.push(4); s += o.y.length + o.y[1] + o.y.pop(); l.length = 1;
    s += l.length; } s;`,
  'arguments behind a spread': `function f(a, b) { let t = arguments[0] + arguments[1] + arguments.length; a = 3;
    return t + a + arguments[0]; } function g(a, b) { 'use strict'; return arguments[0] * 2 + arguments[1] + a;
    } let s = 0; for (let i = 0; i < 6; i++) { const l = [i, 2]; s += f(...l) + g(...l) + f(1, ...l) + g(i, ...l);
    } s;`,
  'rest behind bind of two': `const g = function (a, ...all) { return a + all.length + arguments.length; }.bind(null,
    1, 5); let s = 0; for (let i = 0; i < 4; i++) { const l = [i, 2]; s += g(...l) + new g(...l).constructor.length +
    [i].map(g)[0]; } s;`,
};
for (const [name, source] of Object.entries({ ...FORMS, ...CLASSES, ...ACCESSORS, ...CLOSURES, ...FAILS, ...LENGTHS }))
  test(`the core has the formulas of a program as before: ${name}`, { skip }, () => walk(source));

test('the core has the formulas of random instructions as before', { skip }, async () => {
  const kinds = Object.values(KINDS);
  for (const seed of [1, 2, 3, 5, 7, 8, 9, 10, 11, 12, 13, 15]) {
    const { lines, end } = statementsOf(seed);
    await walk(`${kinds[seed % 2]([...lines, end].join(' '), '')}([5, 12, 7, 30], 6, 11)`);
  }
});
