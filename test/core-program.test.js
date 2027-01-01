// The whole code of random VMs from their lifts in Rust, letter for letter, compared with src/decompile.js: the lines
// with their addresses, what the program takes and rests on, and the listing. random-lifts.js says what can be set.
import { test } from 'node:test';
import { compile } from '../bench/compile.js';
import { caseNamed } from '../bench/benchmark/cases.js';
import { decompile } from '../src/decompile.js';
import { explain } from '../src/explain.js';
import { skip as noCore } from './built-core.js';
import { skip } from './hook.js';
import { FORMS, HOSTILE, INSIDE, TAKEN_APART } from './frame-forms.js';
import { withOther } from './lift-changes.js';
import { compareLifts, OTHER_FUNCTIONS, randomFrom, stackVm } from './random-lifts.js';
import { beforeOf } from './told-before.js';
import { codeOf, functionsIn } from './told-code.js';
import { fresh, liftOf } from './told-lifts.js';
import { readOf } from './whole-lifts.js';

const str = JSON.stringify;
const SEEN = {};
const add = (name, n = 1) => (SEEN[name] = (SEEN[name] ?? 0) + Number(n));

// What the walk says beside the steps: random VMs do none of it.
const BESIDE = [
  { onlyAdded: [3, 'plus'], lacks: new Set(['size', 'at']) },
  { isOwnPicked: true, unfollowed: ['sort', 'a new way'], lacks: new Set() },
  { rewrittenBy: ['TextEncoder.encodeInto'], onlyAdded: [7] },
  {},
];
const varied = (lifted) => {
  const n = lifted.steps.length;
  // Whoever called one of the functions got something else than it gave.
  const runs = lifted.runs.map((run) => (run.parent && (n + run.index) % 5 === 0 ? { ...run, got: 'another' } : run));
  return fresh({ ...lifted, runs, ...BESIDE[n % BESIDE.length] });
};
/** Some have a second recording. */
const othersOf = (lifted) => {
  const n = lifted.steps.length;
  return n % 3 ? [] : [fresh(withOther(lifted, randomFrom(n)))];
};

const lineOf = (given) => {
  const lifted = varied(given);
  const line = liftOf(lifted, {
    ...readOf(lifted),
    others: othersOf(lifted).map((other) => JSON.parse(liftOf(other))),
    before: beforeOf(lifted, true),
  });
  return `${line.slice(0, -1)},"functions":${str(functionsIn(line, lifted))}}`;
};

function foundIn(given) {
  const lifted = varied(given);
  const p = decompile(lifted, explain(lifted), { others: othersOf(lifted) });
  add('programs');
  add('interpreters', p.isInterpreter);
  add('functions', p.functions);
  add('left out', p.leftOut.length);
  add('assumed', p.assumed.length);
  add('rests', p.rests.length);
  add('with parameters', p.params.length > 0);
  add('with frames', p.addresses.length > 0);
  add('algorithms', p.algorithms.length);
  add('functions of the script', p.code.includes('const fn'));
  add('inner functions', /const f\d+ = function/.test(p.code));
  add('not known', p.code.includes('not known where'));
  return codeOf(p);
}

const MORE = [...OTHER_FUNCTIONS];
// Programs with frames of their own, with known algorithms and with a VM inside
for (const [name, source] of Object.entries({ ...FORMS, ...HOSTILE, ...INSIDE, ...TAKEN_APART }))
  MORE.push([`frames ${name}`, `${source}\nf(7);`]);
for (const name of [
  'merged/fnv1a',
  'text/murmur3',
  'nested/fnv1a',
  'builds/fields of bits',
  'forms/bound',
  'confuser-vm-light/gcd',
]) {
  const { script, seen } = caseNamed(name).load();
  MORE.push([name, script(seen)]);
}
// What handlers can do and those of random VMs do not: [program, handlers from 11 on, what is there before]
const SUM = '{ let n = C[p++], s = 0; while (n--) s += C[p++]; S.push(s); break; }';
const TAKEN = '{ let n = C[p++]; const t = []; while (n--) t.push(S.pop()); S.push(t[0] * 2 + t[1]); break; }';
const IMUL = '{ const y = S.pop(), x = S.pop(), f = Math.imul; S.push(f ? f(x, y) : x * y); break; }';
const DOES = {
  'constants in a list': [[2, 0, 11, 1, 3, 11, 0, 3, 2, 1, 3, 9], 'S.push(K[C[p++]]); break;', 'const K = [5, 7, 9];'],
  'constants that change': [
    [2, 0, 12, 2, 11, 1, 11, 0, 3, 9],
    'S.push(K[C[p++]]); break; case 12: K[C[p++]] = S.pop(); break;',
    'const K = [5, 7, 9];',
  ],
  'constants that a call gets': [
    [2, 0, 12, 11, 1, 3, 11, 0, 3, 9],
    'S.push(K[C[p++]]); break; case 12: S.push(K.indexOf(S.pop())); break;',
    'const K = [5, 7, 9];',
  ],
  'an alphabet': [[2, 0, 11, 2, 1, 11, 3, 9], 'S.push(A.charCodeAt(S.pop() & 7)); break;', "const A = 'c1-ANY_z';"],
  'two views of the same bytes': [
    [2, 0, 11, 0, 12, 0, 12, 1, 3, 2, 1, 11, 1, 12, 4, 3, 9],
    'W[C[p++]] = S.pop() * 300; break; case 12: S.push(B[C[p++]]); break;',
    'const B = new Uint8Array(8), W = new Uint32Array(B.buffer);',
  ],
  'a method that is always there': [[2, 0, 2, 1, 11, 2, 1, 11, 9], IMUL],
  'a loop in a handler': [[11, 3, 4, 5, 6, 2, 0, 3, 11, 1, 2, 3, 9], SUM],
  'entries taken off one by one': [[1, 4, 2, 0, 2, 1, 11, 2, 3, 9], TAKEN],
  'the same from a stack that others see': [[12, 1, 4, 2, 0, 2, 1, 11, 2, 3, 9], `${TAKEN} case 12: M[1] = S; break;`],
  'numbers below zero': [[11, 2, 0, 3, 11, 9], 'M[0] += -3; M[1] += -0.5; M[0] += -0; S.push(M[0] - 2); break;'],
  'calls for nothing': [
    [2, 0, 11, 2, 1, 11, 9],
    '({ a: S[0] }).hasOwnProperty(S[0]); (function () { return this; })(); S.push(S.pop() + 1); break;',
  ],
  'the program at a fixed place': [[2, 0, 11, 3, 11, 3, 9], 'S.push(C[0] + C[1]); break;'],
};
const SHORT = new Set(['numbers below zero', 'calls for nothing']); // One call is too short to be told from no VM
for (const [name, [code, handlers, begin = '']] of Object.entries(DOES))
  for (const calls of ['run(0, [6, 11])', 'run(0, [6, 11]) + "," + run(0, [7, 2])'].slice(SHORT.has(name) ? 1 : 0))
    MORE.push([
      `${name}${calls.length > 20 ? ', twice' : ''}`,
      stackVm(code, { more: `case 11: ${handlers}`, calls }).replace('const C', `${begin} const C`),
    ]);
// It reads the next opcode before it runs this one.
MORE.push([
  'an opcode read ahead',
  `(() => { const C = [1, 2, 0, 1, 2, 2, 1, 2, 2, 1, 3];
    const run = (a) => { let p = 1, op = C[0]; const R = [a, 7, 0];
      for (;;) switch (op) {
        case 1: R[C[p]] = R[C[p + 1]] + R[C[p + 2]]; p += 3; op = C[p++]; break;
        case 2: R[C[p]] *= 3; p++; op = C[p++]; break;
        case 3: return R[2];
      } };
    return run(6) + run(8) * 3; })()`,
]);
// One side of a choice behind a loop is only in the program.
const HALF = `function f(n, m) { let k = m * 3 - 1;
  for (let i = 0; i < 2; i++) { k = k + i; } if (n > 100) { n = n - 50 * m; k = k + 7; } else { n = n + k; }
  while (n > 40) { n = n - k * 2; if (k < 0) { n = 0; } } return n * 7 + k; }`;
for (const [name, how] of Object.entries({ list: {}, merged: { merged: true }, text: { inText: true } }))
  MORE.push([`half/${name}`, compile(HALF, { seed: 1, ...how }).source([30, 4])]);
// Programs that are interpreters, or nearly: with so many opcodes, whose place moves on in so many ways
const CODES = [1, 0, 2, 0, 3, 4, 1, 9];
const SIDES = ['x = x + 1;', 'x = x * 3;', 'x = x - 7;', 'x = x ^ 5;'];
for (const opcodes of [3, 4, 5])
  for (const moves of [1, 2, 3]) {
    const sides = SIDES.slice(0, opcodes - 1).map((does, n) => {
      return `if (o === ${n + 1}) { ${does} ${n < moves ? 'p = p + 1;' : ''} } else `;
    });
    const source = `function f(C, x) { let p = 0; let o = 0;
      while (p < 9) { o = C[p]; ${sides.join('')} if (o === 9) { return x; } p = p + 1; } return x > 9 ? o : p; }`;
    MORE.push([`${opcodes} opcodes, ${moves} moves`, compile(source, { seed: 1 }).source([CODES, 4])]);
  }

// One list that the lift knows by two names. The JavaScript takes them for two lists, believes that an entry of one
// never changes and says so. The core reads the entry.
const TWO_NAMES = ['10/14'];
// More than 100 conditions inside each other. The core writes them one behind the other, because WASM has a small stack
// (`NESTED` in core/src/flow); the JavaScript does so from 1000 on.
const DEEP = [8, 12, 20].map((n) => `confuser-vm-light/gcd/${n}`);
test('random VMs have the same code in Rust', { skip: skip || noCore }, async (t) => {
  await compareLifts(t, 'program', lineOf, foundIn, { more: MORE, withCopy: true, known: [...TWO_NAMES, ...DEEP] });
  t.diagnostic(str(SEEN));
});
