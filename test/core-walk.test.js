// The Rust walk hears the same as `Shadow` of src/shadow.js in every call of an eye, or refuses with a reason.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { caseNamed } from '../bench/benchmark/cases.js';
import { statementsOf } from '../bench/mixed/index.js';
import { Shadow, stepsOf } from '../src/shadow.js';
import { traceOf } from '../src/step-traces.js';
import { skip as noCore } from './core.js';
import { compared, PRECISE, PROGRAM, WAYS } from './core-walk.js';
import { skip as noHook } from './hook.js';
import { MIXED } from './mixed-program.js';
import { KINDS } from './one-instruction.js';

const skip = noCore || noHook;
const recordsOf = async (source) => (await traceOf(source))[0];
const same = (records, ways = Object.keys(WAYS), steps = stepsOf(records)) =>
  ways.map((name) => {
    const found = compared(records, WAYS[name], { steps });
    assert.ok(found.isEqual, `${name}: ${found.eye} in step ${found.step}\n${JSON.stringify(found.lines, null, 1)}`);
    return found;
  });

for (const name of ['plain/fnv1a', 'merged/sort', 'text/murmur3', 'functions/closures', 'hard/3', 'forms/bound'])
  test(`the core walks as JavaScript does: ${name}`, { skip }, async () => {
    const { script, seen } = caseNamed(name);
    for (const { core } of same(await recordsOf(script(seen)))) assert.ok(core.events > 10 && !core.fault);
  });

// Each line is a way in which a value can come somewhere that no other line has.
const LANGUAGE = `
  class A { #at = 1; static made = 0; #next() { return ++this.#at; } constructor(v) { this.v = v; A.made++; }
    get twice() { return this.v * 2; } set twice(v) { this.v = v / 2; } step(o) { return this.#next() + (#at in o); } }
  class B extends A { constructor(v) { super(v + 1); } step(o) { return super.step(o) + 1; } }
  const b = new B(3); b.twice = b.twice + 4; let out = [b.step(b), b.step({}), A.made, b instanceof A];
  (function () { var k = 1; eval('k = k + 1; var late = k * 2'); out.push(k, late); })();
  Function('o', 'with (o) { a = a + b; } return o.a')({ a: 1, b: 2 });
  const f = function (a, ...more) { return a + more.length + arguments.length + (this ? this.n : 0); };
  out.push(f(...out), f.call({ n: 5 }, 1, 2), f.apply({ n: 6 }, [1, 2, 3]), f.bind({ n: 7 }, 1)(2), Reflect.apply(f, null, [4]));
  const bytes = new Uint8Array([1, 2, 300]), view = new DataView(bytes.buffer); bytes[1] = -1; view.setUint8(0, 9);
  out.push(bytes[1], view.getUint16(0), bytes.subarray(1)[0], new Float32Array([0.1])[0]);
  const map = new Map([[1, 'a']]); map.set(2, 'b'); out.push(map.get(2), map.has(3), [...map.keys()].length);
  const list = [5, 1, 4]; list.push(2, 3); list.pop(); list.splice(1, 1, 7, 8); list.length = 3; list[5] = 1; out.push(list.at(-1), list.length);
  const text = 'program', letters = { ['x' + 1]: text.charCodeAt(2), y: text[3], z: text.at(-1), w: text.slice(1, 3) };
  out.push(\`\${letters.x1}\${[1, 2]}\` + list, letters?.y, delete letters.y, 'y' in letters, typeof letters, void 0 ?? null);
  label: for (const [k, v] of Object.entries(letters)) { for (const i in v) { if (i > 1) continue label; out.push(k + i); } }
  try { try { throw { e: 1 }; } finally { out.push(1); } } catch ({ e }) { out.push(e); }
  out.push(/r(o)/.exec(text)[1], text.replace(/[aeiou]/g, (c) => c.toUpperCase()), NaN, -0, 1e21, 7 % -3, -7 >>> 28);
  (async () => { out.push(await 1); for await (const v of [1, 2]) out.push(v); })();
  switch (out.length) { case 1: out = 0; break; default: globalThis.answer = out.join(); } answer = answer + globalThis['answer'];`;
test('the core walks as JavaScript does through the language', { skip }, async () => {
  for (const source of [LANGUAGE, MIXED]) same(await recordsOf(source));
});
const REFUSED = 7; // See core/src/fault.rs
// Since the tracer writes what a BigInt is, src/shadow.js calculates with it and the walk does not.
test('the core says that it does not calculate with a BigInt', { skip }, async () => {
  for (const source of ['var n = 5n; n = n + 2n;', 'var n = BigInt(5); n = n * n;']) {
    const found = compared(await recordsOf(source), WAYS['as one piece']);
    assert.ok(
      found.isEqual || (found.isRefused && found.core.fault.kind === REFUSED),
      `${found.eye} in step ${found.step}`,
    );
  }
});
// Several runs of one function wait at the same time, and each goes on with what it had or with what one of them had.
const WAITING = `const same = (x) => x, later = []; const wait = () => new Promise((ok) => { later.push(ok); });
  async function run(a, b) { let sum = a * 2; const got = await wait(); sum += got + b; const more = await wait(); return same(sum) + more; }
  for (let i = 0; i < 4; i++) run(i % 2, i > 2 ? 1 : 5).then((v) => Symbol.for('sum ' + v));
  let n = 0; const go = () => { const all = later.splice(0); all.reverse().forEach((ok) => ok(++n % 3)); if (all.length) Promise.resolve().then(() => {}).then(go); };
  go(); function* count(a) { for (;;) a += yield a; } const [x, y] = [count(1), count(2)]; x.next(); y.next(); Symbol.for('' + x.next(3).value + y.next(4).value);
  (async () => { for await (const v of [wait(), 5]) Symbol.for('v' + v); })(); try { null.x; } catch (e) { Symbol.for(e.name); }
  const list = [3, 1, 2], at = [0, 1, 1]; let s = 0; for (const n of [0, 1, 2]) s += list[at[n]] + list[n]; Math.max(...list, s); ((...all) => all.length)(1, ...list);`;
test('the core walks as JavaScript does through functions that wait', { skip }, async () => {
  const records = await recordsOf(WAITING);
  same(records);
  const heard = { runsWith: 0, oneOf: 0, caught: 0 };
  const eyes = {
    runsWith: (runs) => (heard.runsWith++, runs),
    oneOf: ([first]) => (heard.oneOf++, first),
    caught: () => heard.caught++,
  };
  new Shadow([...records], eyes).run(stepsOf(records));
  for (const [eye, count] of Object.entries(heard)) assert.ok(count, eye);
});
// Built-in functions that were bound, called where they were bound and later, with what a loop calculated or not.
const BOUND = `const a = [4, 7], out = []; const put = a.push.bind(a), join = a.join.bind(a, '-'), take = a.pop.bind(a);
  const both = put.bind(null, 3), call = Function.prototype.call.bind(a.join), code = String.fromCharCode.bind(null);
  const apply = Function.prototype.apply.bind(Math.max), twice = Function.prototype.call.bind(Function.prototype.call, a.join);
  const own = function (n) { return this.length + n; }.bind(a, 2), none = a.indexOf.bind(a), F = [join, a.at.bind(a, -1)];
  for (let i = 0; i < 5; i++) { put(i); both(i * 2); take(); const late = a.concat.bind(a, i * 3), at = a.at.bind(a);
    out.push(join(), call(a, '+'), call([i]), code(65 + i, 66), apply(null, [i, 2]), twice(a, i), own(), none(i), F[i & 1](), late(1).length, at(i));
    put(...out.slice(0, 2)); Math.max.bind(null, ...a)(i); }
  for (let i = 0, last; i < 4; i++) { if (last) out.push(last(i)); last = a.indexOf.bind(a, i + 3); } out.join();`;
test('the core walks as JavaScript does through functions that were bound', { skip }, async () => {
  same(await recordsOf(BOUND));
});
const CLASSES = {
  'a constructor and a method above': `class A { constructor(x) { this.x = x; } get() { return this.x; } } class B extends A { constructor(x) { super(x + 1); this.y = 2; } get() { return super.get() * this.y; } } let s = 0; for (let i = 0; i < 6; i++) s += new B(i).get(); s;`,
  'constructors that nobody wrote': `class A { constructor(...x) { this.x = x; } } class B extends A {} class C extends B { z = 3; } let s = 0; for (let i = 0; i < 6; i++) s += new C(i, 2).x.length; s;`,
  fields: `class B { q = 1; } class C extends B { constructor() { super(); this.r = this.q + 1; } } let s = 0; for (let i = 0; i < 6; i++) s += new C().r; s;`,
  'classes of the browser': `class E extends Error { constructor(m) { super(m); this.n = m.length; } } class L extends Array { sum() { return this.reduce((a, b) => a + b, 0); } } let s = 0; for (let i = 0; i < 5; i++) { s += new E('ab' + i).n; s += L.of(1, i).sum(); s += new L(3).length; } s;`,
  'entries under text keys': `const a = [1, 2], b = {}, from = [3, 4, 5, 6, 7]; let s = 0; for (const k in from) { a[k] = from[k] * 2; b[k] = a.length; s += a[a.length - 1]; } a['7'] = s; a['08'] = 1; a['-1'] = 2; a[String(s % 3 + 8)] = a.length; s += a.length; a['12'] = 1; a.pop(); s + a.length + a.pop();`,
  'a list of arguments': `class A { constructor(a, b) { this.v = a - b; } } class B extends A { constructor(...x) { super(...x); } } let s = 0; for (let i = 0; i < 6; i++) s += new B(...[i, 1]).v; s;`,
  'private fields, a getter and a setter': `class A { #p; constructor(p) { this.#p = p; } get p() { return this.#p; } set p(v) { this.#p = v; } static of(x) { return new this(x); } } class B extends A { #q = 5; sum() { return super.p + this.#q; } } let s = 0; for (let i = 0; i < 6; i++) { const b = B.of(i); b.p = i * 2; s += b.sum(); } s;`,
  'classes that are made anew': `let s = 0; for (let i = 0; i < 5; i++) { const K = class extends (i % 2 ? Object : Map) { constructor() { super(); this.i = i; } }; s += new K().i; } const mix = (B) => class extends B { m() { return 1; } }; s += new (mix(mix(Object)))().m(); s;`,
  'a constructor that gives another object': `class A { constructor(x) { return { x }; } } class B extends A { constructor(x) { const t = () => super(x); t(); this.k = 1; } } let s = 0; for (let i = 0; i < 5; i++) s += new B(i).x; s;`,
  'a private field with a value that is given': `class A { #p = Date.now(); get() { return this.#p; } } Symbol.for(new A().get());`,
};
for (const [name, source] of Object.entries(CLASSES))
  test(`the core walks as JavaScript does through classes: ${name}`, { skip }, async () => {
    same(await recordsOf(source));
  });
test('the core walks as JavaScript does through random instructions', { skip }, async () => {
  const kinds = Object.values(KINDS);
  for (let seed = 0; seed < 12; seed++) {
    const { lines, end } = statementsOf(seed);
    const source = `${kinds[seed % 2]([...lines, end].join(' '), '')}([5, 12, 7, 30], 6, 11)`;
    same(await recordsOf(source), ['as for a dispatcher', 'cut anywhere']);
  }
});

// The steps without those of the functions with these names, as if their script had not been watched
function stepsWithout(names, records) {
  const [steps, parts] = [stepsOf(records), []];
  let [from, unseen] = [0, null];
  const enter = (f) => {
    if (unseen || !names.includes(f.code.name)) return;
    parts.push(steps.subarray(from, shadow.position));
    unseen = f;
  };
  const at = (step, f) => {
    if (!unseen || names.includes(f.code.name)) return;
    [from, unseen] = [shadow.position, null];
  };
  const shadow = new Shadow([...records], { enter, at });
  shadow.run(steps);
  return Buffer.concat([...parts, steps.subarray(from)]);
}
test('both count the functions that ran without being watched', { skip }, async () => {
  const records = await recordsOf(`const f1 = (x) => x, f2 = (x) => x, Made = function () { this.a = 1; };
    const own = (x) => f1(x) + 1; own(1); f1(2); f2.call(null, 1); f2.apply(null, [1]); f2(...[1, 2]);
    for (let i = 0; i < 4; i++) new Made(); [1, 2].map(f2); own.call(null, 1); f1(3);`);
  const found = same(records, Object.keys(WAYS), stepsWithout(['f1', 'f2', 'Made'], records));
  for (const { core, script } of found) assert.ok(core.unwatched && core.unwatched === script.unwatched && !core.fault);
  for (const { core } of same(records)) assert.equal(core.unwatched, 0);
});

test('a difference is found, with its eye and its step', { skip }, async () => {
  const records = await recordsOf('let n = 0; for (let i = 0; i < 9; i++) n += i * 3; n;');
  const other = records.map((r) => {
    if (r.kind !== 'FunctionCode') return r;
    return { ...r, fields: { ...r.fields, value: r.fields.value.replace('"MulSmi",3', '"MulSmi",4') } };
  });
  const found = compared(records, WAYS['as one piece'], { others: other });
  assert.deepEqual([found.isEqual, found.isRefused, found.eye], [false, false, 'folded']);
  assert.ok(found.step > 5 && found.step < found.script.steps, `step ${found.step}`);
  assert.ok(
    found.lines.core.at(-2).includes('=4') || found.lines.core.at(-1).includes('=4'),
    found.lines.core.join('\n'),
  );
});

// A program can be kept in a text and be read by a pattern that goes on where it stopped.
const READERS = {
  'every number': String.raw`const re = /\d+/g, text = '12 345 6'; let n = 0, m; while ((m = re.exec(text))) n += +m[0]; n;`,
  'names and groups': String.raw`const re = /(?<op>[a-z])(?<at>\d)?(;)|(-)/gy, text = 'a1;b;-c2;'; let m, out = '';
    while ((m = re.exec(text))) out += (m.groups.op ?? 'none') + (m[2] ?? '') + (m[3]?.length ?? 0) + m.index; out;`,
  'from a place of its own': String.raw`const re = /\w/g, text = 'abcdef'; let out = '';
    for (const at of [3, 0, 5]) { re.lastIndex = at; out += re.exec(text)[0] + re.lastIndex; } out;`,
  'match and without a flag': String.raw`const text = 'k=7,j=8'; const all = text.match(/\w=\d/g), one = text.match(/(\w)=(\d)/), re = /j=(\d)/;
    all.join() + one[1] + one[2] + re.exec(text)[1] + re.exec(text)[0].length;`,
  'one that is lost and found again': String.raw`const re = /[a-c]/g, text = 'abcabc'; let out = re.exec(text)[0]; text.replace(re, ''); re.test(text);
    out += re.exec(text)[0]; re.lastIndex = 0; out + re.exec(text)[0] + (re.exec('zz') === null);`,
};
for (const [name, source] of Object.entries(READERS))
  test(`the core reads with a regular expression as JavaScript does: ${name}`, { skip }, async () => {
    same(await recordsOf(source));
  });
test('the core refuses a pattern that it cannot read, by name', { skip }, async () => {
  const records = await recordsOf(
    String.raw`const re = /\p{L}/gu, text = 'abc'; let n = 0; while (re.exec(text)) n++; n;`,
  );
  const found = compared(records, { how: PROGRAM | PRECISE });
  assert.ok(found.isRefused && !found.isEqual, 'it does not answer');
  assert.equal(found.eye, undefined, 'and heard the same until then');
  same(records, ['as for decoders']);
});

const DAMAGE = {
  'the end is gone': (bytes, at) => bytes.subarray(0, at),
  'a piece is gone': (bytes, at, far) => Buffer.concat([bytes.subarray(0, at), bytes.subarray(at + 1 + (far % 400))]),
  'a piece is there twice': (bytes, at, far) => Buffer.concat([bytes.subarray(0, at), bytes.subarray(at - (far % at))]),
  'bytes are others': (bytes, at, far) => {
    const other = Buffer.from(bytes);
    for (const n of [at, far]) other[n] ^= 1 + (at % 255);
    return other;
  },
};
test('a damaged trace is walked the same way or refused', { skip }, async () => {
  const records = await recordsOf(MIXED);
  const whole = stepsOf(records);
  let refused = 0;
  for (const [what, damaged] of Object.entries(DAMAGE))
    for (let n = 1; n < 12; n++) {
      const [at, far] = [n * 7919, n * 104_729].map((x) => 1 + (x % (whole.length - 1)));
      const found = compared(records, WAYS['cut anywhere'], { steps: damaged(whole, at, far) });
      // Where a number is wrong JavaScript goes on or breaks, and the core says what is wrong.
      assert.ok(
        found.isEqual || found.isRefused || found.isBroken,
        `${what}, round ${n}: ${found.eye} in step ${found.step}`,
      );
      refused += found.core.fault ? 1 : 0;
    }
  assert.ok(refused > 0);
});
