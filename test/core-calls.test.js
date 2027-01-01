// Places that look like a dispatcher by what they do are the same in Rust as those of src/call-sites.js. `C1_SEED` and
// `C1_COUNT` choose other random programs.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import vm from 'node:vm';
import { BIT_VMS, bitVm } from './bit-vms.js';
import { answersOf, skip as noCore, tablesOf } from './core.js';
import { skip as noHook } from './hook.js';
import { randomFunctions } from './random-functions.js';
import { both, differences } from './whole-lifts.js';
import { callSites } from '../src/call-sites.js';
import { randomFrom } from '../src/chosen-inputs.js';
import { wholeQuestion, Writer, writeCode } from '../src/core.js';
import { stepsOf } from '../src/shadow.js';
import { traceOf } from '../src/step-traces.js';

const [SEED, COUNT] = [Number(process.env.C1_SEED ?? 3160), Number(process.env.C1_COUNT ?? 40)];
const skip = noCore || noHook;
const isScript = (text) => {
  try {
    new vm.Script(text);
    return true;
  } catch {
    return false;
  }
};

// What c1-compare says when it gets files with these contents
function saidOf(what, contents) {
  const folder = mkdtempSync(path.join(tmpdir(), 'c1-calls-'));
  try {
    const files = Object.entries(contents).map(([name, bytes]) => {
      const file = path.join(folder, name);
      writeFileSync(file, bytes);
      return [name, file];
    });
    return answersOf(what, [Object.fromEntries(files)])[0];
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}
export const placesInRust = (records) => saidOf('calls', { question: wholeQuestion(records), steps: stepsOf(records) });
/** The bytecodes that the core makes for the reader of each step: [functions, those in JavaScript, what differs] */
export function programsIn(records) {
  const code = new Writer();
  writeCode(code, records);
  return saidOf('step-programs', { code: code.all(), tables: tablesOf(records) });
}
export const placesOf = (records) =>
  callSites(records).map(({ code, offset, calls, targets, common, runs, known, handlers, position: at, program }) => [
    ...[code, offset, calls, targets, common, runs, Object.values(known), handlers && [...handlers]],
    at && [at.place, at.addresses, at.seen, at.wrong, at.again, at.rivals],
    program && [
      ...[Number(program.list.slice(1)), program.kind, program.tried, program.calls, program.addresses],
      ...[program.first, program.last, program.unit, program.fits],
    ],
  ]);
/** The places, and whether there was a lift from one of them. All of it is the same on both sides. */
async function compare(source) {
  const [records] = await traceOf(source);
  const places = placesOf(records);
  assert.deepEqual(placesInRust(records), places);
  const { mine, other } = both(records, { isByCalls: true });
  const [first] = differences(mine, other);
  assert.equal(first && `${first[0]}: ${JSON.stringify(first.slice(1)).slice(0, 600)}`, undefined);
  return { places, isLifted: !!mine };
}

for (const kind of BIT_VMS)
  test(`the call that runs the handlers of a VM that reads bits: ${kind}`, { skip }, async () => {
    const { isLifted } = await compare(bitVm(kind)([3, 7, 1, 9, 4, 12, 5, 8, 2]));
    assert.ok(isLifted);
  });

// Interpreters that keep their position and their handlers in every kind of place, run once or more, start themselves
// again, and call functions of lists beside that. A few have no position at all.
export function programOfCalls(seed) {
  const next = randomFrom(seed);
  const below = (n) => next() % n;
  const any = (all) => all[below(all.length)];
  const [count, unit] = [any([5 + below(6), 5 + below(6), 9 + below(8)]), any([1, 1, 2, 4, 8])];
  const size = 20 + below(40);
  const isFresh = below(3) === 0;
  // How it says where the position is: what is made for it, and what reads it
  const [make, at] = any([
    ['let p = 0;', 'p'],
    ['const m = { p: 0 };', 'm.p'],
    ['const m = {}; m[39] = 0;', 'm[39]'],
    ["const m = {}; m['7'] = 0;", 'm[7]'],
    ['const m = [0, 0]; m[2] = 0;', 'm[2]'],
    ['const m = { "a b": 0, "1.5": 0 };', any(['m["a b"]', 'm[1.5]', 'm["1.5"]'])],
    ['const m = new Map([[0, 0]]); let p = 0;', 'p'],
    ['P = 0;', 'P'],
    ['globalThis.where = 0;', 'globalThis.where'],
  ]);
  const own = () =>
    any([
      'sum += x',
      'sum ^= x',
      'sum = sum * 3 | 0',
      'list.push(x)',
      'sum -= list.length',
      'held.k = x',
      'held[x & 3] = sum',
    ]);
  const handler = () =>
    any([
      () => `(x) => { ${own()}; }`,
      () => `function (x) { ${own()}; ${own()}; }`,
      () => `two((a, b) => a ${any(['+', '^', '-', '&'])} b)`,
      () => `two((a, b) => a ${any(['+', '^', '-', '&'])} b)`,
      () => `(x) => { ${at} += ${any([unit, unit, unit * 2, 0])}; ${own()}; }`,
      () => `(x) => { if (budget % ${2 + below(4)}) ${at} = ${unit} * (x % ${size}); }`,
      () =>
        `(x) => { if (depth < ${below(3)}) { const back = ${at}; ${at} = ${unit} * (x % ${size}); run(${3 + below(8)}); ${at} = back; } }`,
      () => `(x) => { for (const f of others) f(x); }`,
      () => `plain.bind(null, ${below(3)})`,
      () => `plain.bind(null, ${below(3)})`,
      () => `(x) => { for (let n = 0; n < ${any([5, 30, 60])}; n++) grid[n] = x + n; }`,
      () => `(x) => { if (sum % 9 === 1) for (let n = 0; n < ${any([900, 4300])}; n++) held.far = n; }`,
      () => `Math.abs`,
    ])();
  const handlers = Array.from({ length: count }, handler);
  const read =
    unit === 1
      ? any([
          'code[AT]',
          'code[AT] ^ 0',
          '(() => { let out = 0; for (let n = 0; n < 8; n++) out = out << 1 | code[AT] >> 7 - n & 1; return out; })()',
        ])
      : any([
          `code[AT / ${unit} | 0]`,
          `(() => { let out = 0; for (let n = 0; n < ${unit}; n++) out = out << 1 | code[(AT + n) / ${unit} | 0] >> n & 1; return out; })()`,
        ]);
  const op = read.replaceAll('AT', at);
  const step = `${any(['', '', '', 'if (budget % 5) '])}${at} += ${unit}${any(['', '', ' + (budget % 7 ? 0 : 1)'])};${any(
    ['', '', ` held.tag = 'k' + ${at} % 23;`, ` held.last = ${at} > 9 ? 9 : ${at};`, ` held.slow = ${at} >> 1;`],
  )}`;
  const other = 'for (let k = 0; k < 2; k++) sum ^= k;'; // A loop that has nothing to do with the calls
  const rounds = any([
    `while (left-- > 0 && budget-- > 0) { const op = ${op}; ${step} const f = H[(op >>> 0) % H.length]; f(op); }`,
    `while (left-- > 0 && budget-- > 0) { const op = ${op}; ${step} H[(op >>> 0) % H.length](op); }`,
    `while (left-- > 0 && budget-- > 0) { const op = ${op}; ${step} held.now = H[(op >>> 0) % H.length]; held.now(op); }`,
    `while (left-- > 0 && budget-- > 0) { const op = ${op}; ${step} gives[(op >>> 0) % H.length]()(op); }`,
    `${other} while (left-- > 0 && budget-- > 0) { ${other} const op = ${op}; ${step} H[(op >>> 0) % H.length](op); ${other} }`,
    `let f = H[(${op} >>> 0) % H.length]; while (left-- > 0 && budget-- > 0) { f(3); ${step} f = H[(${op} >>> 0) % H.length]; }`,
    `for (let n = 0; n < left && budget-- > 0; n++) { ${at} = ${at} % ${size * unit}; H[(${op} >>> 0) % H.length].call(null, n); ${step} }`,
    `for (let n = 0; n < left && budget-- > 0; n++) for (const f of H) f(n);`,
    `for (let n = 0; n < left && budget-- > 0; n++) H[Math.imul(n + ${below(9)}, 40503) >>> 5 & 7 % H.length](n);`,
  ]);
  const made = `const two = (f) => (x) => { sum = f(sum, x) | 0; };
    const plain = (n, x) => { sum += n * x; }, grid = [];
    const others = [(x) => x + 1, (x) => x * 2, (x) => x - 3, (x) => x ^ 5, (x) => x | 1];
    const H = [${handlers.join(', ')}];
    const gives = H.map((f) => Reflect.get.bind(null, [f], 0));`;
  const bytes = Array.from({ length: size + 90 }, () => below(any([256, 40])));
  const begins = `${isFresh ? made : ''} ${make} let depth = 0, sum = 0; const list = [], held = {};
    const run = (left) => { depth++; ${rounds} depth--; }; run(${any([40, 90, 200, 300])}); return sum;`;
  // The handlers that all runs share have a memory that they share as well.
  const all = isFresh ? begins : `${made} ${begins}`;
  const calls = any([1, 1, 2, 5]);
  return `let P = 0, budget = ${any([200, 400, 900])}; const code = ${any(['', 'new Uint8Array('])}[${bytes}]${''};
    const vm = () => { ${all} }; for (let n = 0; n < ${calls}; n++) vm();`.replace(
    /(new Uint8Array\(\[[\d,]+\]);/,
    '$1);',
  );
}
// Interpreters that keep their position as a text, so only what they write beside it can tell which function comes: a
// number that is wrong or missing at first and right later, one that only counts, or one behind thousands of others.
export function programOfLateNumbers(seed) {
  const next = randomFrom(seed);
  const below = (n) => next() % n;
  const any = (all) => all[below(all.length)];
  const [count, runs, calls] = [6 + below(5), any([1, 1, 4]), any([300, 420])];
  const perRun = Math.ceil(calls / runs);
  // In some programs each function stands at one address only.
  const size = any([count, 24 + below(20), 24 + below(20), 24 + below(20)]);
  const many = (when, all) => `if (n === ${when}) for (let k = 0; k < ${all}; k++) grid[k] = k;`;
  const late = (name) => {
    const [until, seldom, wrong] = [any([0, 20, 64, 65, 90]), any([1, 1, 2, 3, 4]), any([2, 3, 5, 9, 60, 60])];
    const isWrong = `${wrong === 60 ? 'true' : `n < ${until}`} && n % ${wrong} === 1`;
    return `if (n >= ${until} || n % ${seldom} === 0) held.${name} = ${isWrong} ? ${any([1, 'n'])} : p;`;
  };
  const counts = `held.c = n === ${calls} ? 0 : Math.max(n, 3);`;
  const writes = [late('a'), any([late('b'), '', counts]), any([counts, '', '', late('d')])];
  const more = any(['', '', many(any([1, 150]), any([50, 4500, 9000]))]);
  const all = any([
    [more, ...writes],
    [...writes, more],
  ]).join(' ');
  const signs = ['+', '-', '^', '|', '&'];
  const handlers = Array.from({ length: count }, (_, k) =>
    any([
      `(x) => { sum = sum ${any(signs)} ${k}; }`,
      `(x) => { sum = sum ${any(signs)} ${k}; }`,
      `two((a, b) => a ${any(signs)} b)`,
      `BOUND[${below(3)}]`,
    ]),
  );
  const code = Array.from({ length: size }, (_, k) => (size === count ? k : below(count)));
  return `const code = [${code}], held = {}, grid = []; let n = 0, sum = 0;
    const plain = (k, x) => { sum += k; }, BOUND = [1, 2, 3].map((k) => ${any(['plain', 'Math.max'])}.bind(null, k));
    const two = (f) => (x) => { sum = f(sum, x) | 0; };
    const makes = () => [${handlers.join(', ')}]; const shared = makes();
    const vm = () => { const H = ${any(['shared', 'makes()', 'makes()'])}, m = { p: 'x0' };
      const choose = () => { const p = Number(m.p.slice(1)); n++; ${all}
        m.p = 'x' + (n % 7 ? (p + 1) % ${size} : n % ${size}); return H[code[p]]; };
      let left = 'l'.repeat(${perRun}); while (left) { left = left.slice(1); choose()('x'); } };
    for (let k = 0; k < ${runs}; k++) vm();`;
}
async function compareAll(programOf, count) {
  let [found, lifted] = [0, 0];
  for (let seed = SEED; seed < SEED + count; seed++) {
    let one;
    try {
      one = await compare(programOf(seed));
    } catch (error) {
      error.message = `program ${seed}: ${error.message}`;
      throw error;
    }
    if (one.places.some((place) => place.at(-2))) found++;
    if (one.isLifted) lifted++;
  }
  return [found, lifted];
}
test('random programs that call many functions', { skip }, async () => {
  const [found, lifted] = await compareAll(programOfCalls, COUNT);
  assert.ok(found > COUNT / 8 && lifted > COUNT / 20, `${found} had a position, and ${lifted} were lifted`);
});
test('random programs with a number that tells more later', { skip }, async () => {
  const count = Math.ceil(COUNT / 4);
  const [found] = await compareAll(programOfLateNumbers, count);
  assert.ok(found > count / 4, `${found} had a position`);
});

// Bytecodes that random scripts seldom have
export const KINDS = `
  const o = { a: 1, get b() { return super.toString; }, [String(1)]: 2, 'c d': 3, ...{ e: 4 } };
  class A { #x = 1; static s = 2; constructor(...all) { this.all = all; } get x() { return this.#x; } set x(v) { this.#x += v; } }
  class B extends A { constructor() { super(1, ...[2, 3]); super.x; } m() { return super.x + new.target; } }
  class C extends A {}
  new B().m(); new C(1, 2); const b = new B(); b.x = 3; delete b.all;
  function* g(x) { try { const y = yield x; yield* [y, 1]; } finally { x = 2; } }
  const it = g(1); it.next(); it.next(5); it.return(7);
  async function f(x) { for await (const y of [x, 1n, 2]) await y; return -x; }
  f(3);
  function old(a, b) { arguments[0] = 5; var t = typeof a; for (var k in { p: 1, q: 2 }) t += k; return t + arguments.length; }
  old(1, 2); old.call(null, 1); old.apply(o, [1, 2]); old(...[1, 2, 3]);
  function open(w) { with (w) { a = 1; var z = a + typeof nobody; } eval('var q = 1; q++'); return z + q; }
  open({ a: 2 });
  let [u, , v = 3, ...rest] = [1, 2, undefined, 4, 5], { a: i, ...others } = o;
  u **= 2; v <<= 1; u >>>= 1; v = ~v; u = -u; u--; v++; u ||= 1; v &&= 2; u ??= 3;
  const text = \`\${u}\${v}\` + 'x', tag = (s, ...w) => s.raw[0] + w; tag\`a\${1}b\`;
  if (u == null || v === undefined || !text || text != 'a' && u <= 2 || v >= 3 || 'a' in o || o instanceof A) u = 7;
  switch (u) { case 1: v = 1; break; case 2: v = 2; break; case 3: v = 3; break; case 4: v = 4; break; case 7: v = null; }
  label: for (let n = 0; n < 3; n++) { for (const m of [1, 2]) { if (m % 2) continue label; keep = () => n + m; } }
  var keep; try { null.x; } catch (e) { v = e instanceof TypeError; } finally { u = 0; }
  try { later; let later = 1; } catch {} try { throw 1; } catch ({ message = 3 }) { u = message; }
  /a(b)/gi.exec('ab'); o?.a?.b; o.zz?.(1); void 0; [1, , 2].length; [...'abc']; Reflect.ownKeys(o);
  const sure = (x) => [+x, !x, !!x, !(x > 1), x === undefined, x === null, typeof x === 'number', x == null];
  const not = (x) => !x, number = (x) => +x, is = (x) => !!x, all = []; sure(1); not(1); number('1'); is(o);
  for (const k in o) all.push(o[k]); function inside(w) { with (w) { return call(1, 2); } } inside({ call: Math.max });
  globalThis.page1 = 1; page1++; page1 = typeof page1; (function self(n) { return n ? self(n - 1) : n; })(2);
  (() => { const s = Symbol(); o[s] = 1; o[u]--; o.a += 2; return [o[s], 2.5, 300, 70000, 1e300, 'long', 12345678901234567890n]; })();
`;
test('the bytecodes for the reader of each step', { skip }, async () => {
  const sources = [KINDS, ...BIT_VMS.map((kind) => bitVm(kind)([3, 7, 1]))];
  for (let seed = SEED; seed < SEED + COUNT; seed++)
    sources.push(programOfCalls(seed), randomFunctions(randomFrom(seed)));
  assert.ok(isScript(KINDS));
  let count = 0;
  for (const source of sources.filter(isScript)) {
    const [records] = await traceOf(source);
    const [mine, theirs, differ] = programsIn(records);
    assert.deepEqual([mine, differ], [theirs, []], source);
    count += mine;
  }
  assert.ok(count > COUNT * 5, `${count} functions`);
});
