// Places that look like a dispatcher by what they do: one of them calls many functions, and a number tells which.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BIT_VMS, bitVm } from './bit-vms.js';
import { saidOf, skip as noCore } from './built-core.js';
import { skip as noHook } from './hook.js';
import { randomFrom } from '../src/chosen-inputs.js';
import { wholeQuestion } from '../src/core.js';
import { stepsOf } from '../src/shadow.js';
import { traceOf } from '../src/step-traces.js';
import { sameAsStored } from './stored.js';

const [SEED, COUNT] = [3160, 40];
const skip = noCore || noHook;

const placesIn = (records) => saidOf('calls', { question: wholeQuestion(records), steps: stepsOf(records) });

test('the call that runs the handlers of VMs that read bits', { skip }, async () => {
  for (const kind of BIT_VMS) {
    const [records] = await traceOf(bitVm(kind)([3, 7, 1, 9, 4, 12, 5, 8, 2]));
    const [places, text] = placesIn(records);
    assert.ok(
      places.some((place) => place.position),
      kind,
    );
    assert.ok(text, kind);
  }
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
/** What is said of these programs stays as it was stored. Gives how many of them have a place with a position. */
async function asStored(name, programOf, count) {
  const sources = Array.from({ length: count }, (_, n) => programOf(SEED + n));
  const answers = [];
  for (const source of sources) answers.push(placesIn((await traceOf(source))[0]));
  sameAsStored(name, sources, answers);
  return answers.filter(([places]) => places.some((place) => place.position)).length;
}
test('random programs that call many functions', { skip }, async () => {
  const found = await asStored('calls-random', programOfCalls, COUNT);
  assert.ok(found > COUNT / 8, `${found} had a position`);
});
test('random programs with a number that tells more later', { skip }, async () => {
  const count = COUNT / 4;
  const found = await asStored('calls-late-numbers', programOfLateNumbers, count);
  assert.ok(found > count / 4, `${found} had a position`);
});

test('a field with a name of the page does not stand in the text about a place', { skip }, async () => {
  const source = programOfCalls(3166).replaceAll(/m\[7\]|m\['7'\]/g, 'm.pc');
  const [places, text] = placesIn((await traceOf(source))[0]);
  assert.match(places.find((place) => place.position).position.place, /\.pc$/);
  assert.match(text, / a field with a name tells which one/);
});
