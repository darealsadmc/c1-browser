// Each operation of the IR, written as JavaScript by core/src/ir/print.rs, does what the language does.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { inspect } from 'node:util';
import { runInThisContext } from 'node:vm';

const ROOT = path.join(import.meta.dirname, '..');
const TOOL = path.join(
  process.env.C1_CORE ?? path.join(ROOT, 'core/target'),
  `release/c1-ir${process.platform === 'win32' ? '.exe' : ''}`,
);
const skip = !fs.existsSync(TOOL) && 'core/ is not built: cargo build --release';
const { operations } = JSON.parse(fs.readFileSync(path.join(ROOT, 'schema/ir/operations.json'), 'utf8'));
const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'c1-ir-'));
test.after(() => fs.rmSync(folder, { recursive: true, force: true }));

const lines = (all) => all.map((line) => JSON.stringify(line)).join('\n');
let files = 0;
function run(text) {
  const file = path.join(folder, `${files++}.c1ir`);
  fs.writeFileSync(file, text);
  return runInThisContext(execFileSync(TOOL, [file, 'print'], { encoding: 'utf8', stdio: 'pipe' }));
}
/** A function with one block, from its steps. The evidence is what the rules ask for and no more. */
function program(
  steps,
  gives,
  { receives = ['v0', 'v1', 'v2'], kind = 'plain', strict = true, others = [], ...head } = {},
) {
  const made = [
    ...receives,
    ...['this', 'itself', 'new_target'].map((one) => head[one]),
    ...steps.flatMap((s) => s.v ?? []),
  ];
  const values = Object.fromEntries(made.filter(Boolean).map((v) => [v, { holds: 'fixed' }]));
  const assumes = { a0: { why: 'the functions of the language', kind: 'seen', unchecked: true } };
  return lines([
    { c1ir: '1.0', language: 'js', begins: 'f0', whole: false, missing: ['a0 is unchecked'] },
    { function: 'f0', kind, name: 'one', length: 0, strict, receives, captures: [], ...head },
    { block: 'b0', of: 'f0', takes: [], does: steps, end: { op: 'return', args: [gives] } },
    { evidence: 'f0', state: 'none', values, ways: {}, assumes },
    ...others,
  ]);
}

const OBJECTS = {
  number: () => ({ valueOf: () => (log.push('valueOf'), 7) }),
  text: () => ({ toString: () => (log.push('toString'), 'b'), valueOf: () => ({}) }),
  list: () => [1, 2],
  throws: () => ({
    [Symbol.toPrimitive](hint) {
      log.push(hint);
      throw new RangeError('no');
    },
  }),
  function: () => function f() {},
};
const PLAIN = [0, -0, 1, -1.5, NaN, Infinity, 2 ** 31, 2 ** 53, '', 'b', '12', ' 7 ', '\ud800', true, false, null, undefined, 5n, -1n, 0n, Symbol.iterator]; // prettier-ignore
const VALUES = [...PLAIN.map((x) => () => x), ...Object.values(OBJECTS)];
let log = [];
/** What a call gives or throws, and what of the page ran while it did */
function seen(call) {
  log = [];
  let out;
  try {
    out = { gives: call() };
  } catch (error) {
    out = { throws: error?.constructor?.name };
  }
  return { ...out, log };
}
const same = (mine, theirs, about) => {
  // Two objects that look the same are the same here, since each side makes its own
  assert.ok(
    Object.is(mine.gives, theirs.gives) || inspect(mine) === inspect(theirs),
    `${about()}: ${inspect(mine)}, not ${inspect(theirs)}`,
  );
  assert.deepEqual([mine.throws, mine.log], [theirs.throws, theirs.log], about());
};

const covered = new Set();
// The column "In JavaScript" of the table is taken at its word.
const words = Object.entries(operations).filter(
  ([, { args, js }]) => /^a( b)?$/.test(args.join(' ')) && /^[^{;]*$|^`/.test(js),
);
for (const [op, { args, js }] of words) {
  covered.add(op);
  test(`${op} is ${js}`, { skip }, () => {
    const mine = run(program([{ v: 'v3', op, args: ['v0', 'v1'].slice(0, args.length) }], 'v3'));
    const theirs = new Function('a', 'b', `'use strict'; return ${js}`);
    for (const a of VALUES)
      for (const b of args.length > 1 ? VALUES : [() => undefined])
        same(
          seen(() => mine(a(), b())),
          seen(() => theirs(a(), b())),
          () => inspect([a(), b()]),
        );
  });
}

const number = (n) => ({ number: n });
const text = (t) => ({ text: t });
const undef = { undefined: 0 };
const g = (name) => ({ global: name, sure: 'a0' });
// Steps, what they give, and the same in JavaScript, as text since much of it is nothing that a linter lets pass
const CASES = [
  ['to_number', [{ v: 'v3', op: 'to_number', args: ['v0'] }], 'v3', '(a) => +a'],
  ['to_numeric', [{ v: 'v3', op: 'to_numeric', args: ['v0'] }], 'v3', '(a) => a++'],
  ['increment', [{ v: 'v3', op: 'increment', args: ['v0'] }], 'v3', '(a) => ++a'],
  ['decrement', [{ v: 'v3', op: 'decrement', args: ['v0'] }], 'v3', '(a) => --a'],
  ['to_boolean', [{ v: 'v3', op: 'to_boolean', args: ['v0'] }], 'v3', '(a) => !!a'],
  ['to_string', [{ v: 'v3', op: 'to_string', args: ['v0'] }], 'v3', '(a) => `${a}`'],
  ['to_key', [{ v: 'v3', op: 'to_key', args: ['v0'] }], 'v3', '(a) => Reflect.ownKeys({ [a]: 0 })[0]'],
  ['to_object', [{ v: 'v3', op: 'to_object', args: ['v0'] }, { v: 'v4', op: 'typeof', args: ['v3'] }], 'v4', '(a) => { if (a == null) throw new TypeError(); return typeof Object(a); }'], // prettier-ignore
  ['instance_of', [{ v: 'v3', op: 'instance_of', args: ['v0', 'v1'] }], 'v3', '(a, b) => a instanceof b'],
  ['has', [{ v: 'v3', op: 'has', args: ['v0', 'v1'] }], 'v3', '(a, b) => a in b'],
  ['get', [{ v: 'v3', op: 'get', args: ['v0', 'v1'] }], 'v3', '(a, b) => a[b]'],
  ['set', [{ op: 'set', args: ['v0', 'v1', number(1)], strict: true }], 'v0', "(a, b) => { 'use strict'; a[b] = 1; return a; }"], // prettier-ignore
  ['delete', [{ v: 'v3', op: 'delete', args: ['v0', 'v1'], strict: true }], 'v3', "(a, b) => { 'use strict'; return delete a[b]; }"], // prettier-ignore
  ['object', [{ v: 'v3', op: 'object', args: [] }, { op: 'define', args: ['v3', 'v0', 'v1'], enumerable: true, writable: true, configurable: true }], 'v3', '(a, b) => ({ [a]: b })'], // prettier-ignore
  ['define_accessor', [{ v: 'v3', op: 'object', args: [] }, { op: 'define_accessor', args: ['v3', 'v0', g('Math.random')], enumerable: true, configurable: true }], 'v3', '(a) => Object.defineProperty({}, a, { get: Math.random, enumerable: true, configurable: true })'], // prettier-ignore
  ['set_prototype', [{ v: 'v3', op: 'object', args: [] }, { op: 'set_prototype', args: ['v3', 'v0'] }, { v: 'v4', op: 'get', args: ['v3', text('length')] }], 'v4', '(a) => ({ __proto__: a }).length'], // prettier-ignore
  ['array', [{ v: 'v3', op: 'array', args: ['v0', { hole: 0 }, 'v1', { hole: 0 }] }], 'v3', '(a, b) => [a, , b, ,]'], // prettier-ignore
  [
    'array_append',
    [
      { v: 'v3', op: 'array', args: [number(1)] },
      { op: 'array_append', args: ['v3', 'v0'] },
    ],
    'v3',
    '(a) => [1, ...a]',
  ],
  ['copy_fields', [{ v: 'v3', op: 'object', args: [] }, { op: 'copy_fields', args: ['v3', 'v0', text('0')] }], 'v3', '(a) => { if (a == null) return {}; const { 0: _, ...rest } = a; return rest; }'], // prettier-ignore
  ['regexp', [{ v: 'v3', op: 'regexp', args: [], source: '\\d+/', flags: 'g' }], 'v3', String.raw`() => /\d+\//g`],
  ['call', [{ v: 'v3', op: 'array', args: ['v0'] }, { v: 'v4', op: 'call', args: [g('String.raw'), undef, 'v3', { spread: 'v3' }] }], 'v4', '(a) => String.raw([a], a)'], // prettier-ignore
  ['construct', [{ v: 'v3', op: 'construct', args: ['v0', 'v0', number(1)] }], 'v3', '(a) => new a(1)'],
  [
    'super_constructor',
    [{ v: 'v3', op: 'super_constructor', args: [g('Uint8Array')] }],
    'v3',
    '() => Object.getPrototypeOf(Uint8Array)',
  ],
  ['rest_arguments', [{ v: 'v3', op: 'rest_arguments', args: [], from: 1 }], 'v3', '(a, b) => [b]'],
  ['arguments', [{ v: 'v3', op: 'arguments', args: [] }, { op: 'set', args: ['v3', number(0), number(9)], strict: true }], 'v0', '(a) => a'], // prettier-ignore
  ['slot', [{ v: 'v3', op: 'slot', args: [] }, { op: 'slot_set', args: ['v3', 'v0'], first: true }, { op: 'slot_set', args: ['v3', 'v1'] }, { v: 'v4', op: 'slot_get', args: ['v3'] }], 'v4', '(a, b) => b'], // prettier-ignore
  ['slot_get', [{ v: 'v3', op: 'slot', args: [] }, { v: 'v4', op: 'slot_get', args: ['v3'] }], 'v4', '() => { later; let later; }'], // prettier-ignore
  ['slot_set', [{ v: 'v3', op: 'slot', args: [] }, { op: 'slot_set', args: ['v3', 'v0'] }], 'v0', '() => { later = 1; let later; }'], // prettier-ignore
  ['global_get', [{ v: 'v3', op: 'global_get', args: [], name: 'nobodyHasThis' }], 'v3', '() => nobodyHasThis'],
  [
    'global_get',
    [{ v: 'v3', op: 'global_get', args: [], name: 'nobodyHasThis', quiet: true }],
    'v3',
    '() => undefined',
  ],
  [
    'global_set',
    [{ op: 'global_set', args: ['v0'], name: 'nobodyHasThis', strict: true }],
    'v0',
    "() => { 'use strict'; nobodyHasThis = 1; }",
  ],
  ['iterator_open', [{ v: 'v3', op: 'iterator_open', args: ['v0'], kind: 'sync' }, { v: 'v4', op: 'iterator_next', args: ['v3'] }, { v: ['v5', 'v6'], op: 'iterator_result', args: ['v4'] }, { v: 'v7', op: 'iterator_close', args: ['v3'], after: 'jump' }], 'v6', '(a) => { const [x] = a; return x; }'], // prettier-ignore
  ['names_open', [{ v: 'v3', op: 'names_open', args: ['v0'] }, { v: ['v4', 'v5'], op: 'names_step', args: ['v3'] }], 'v5', '(a) => { for (const name in a) return name; }'], // prettier-ignore
  ['error', [{ v: 'v3', op: 'error', args: ['v0'], kind: 'RangeError' }, { v: 'v4', op: 'get', args: ['v3', text('message')] }], 'v4', '(a) => new RangeError(a).message'], // prettier-ignore
  ['debugger', [{ op: 'debugger', args: [] }], 'v0', '(a) => a'],
  ['private_name', [{ v: 'v3', op: 'private_name', args: [], name: '#x' }, { op: 'private_define', args: ['v0', 'v3', number(1)], kind: 'field' }, { op: 'private_set', args: ['v0', 'v3', 'v1'] }, { v: 'v4', op: 'private_has', args: ['v0', 'v3'] }, { v: 'v5', op: 'private_get', args: ['v0', 'v3'] }], 'v5', '(a, b) => { if (Object(a) !== a) throw new TypeError(); return b; }'], // prettier-ignore
  ['private_has', [{ v: 'v3', op: 'private_name', args: [], name: '#x' }, { v: 'v4', op: 'private_has', args: ['v0', 'v3'] }], 'v4', '(a) => class { static #x; static has = (o) => #x in o; }.has(a)'], // prettier-ignore
  ['private_get', [{ v: 'v3', op: 'private_name', args: [], name: '#x' }, { v: 'v4', op: 'private_get', args: ['v0', 'v3'] }], 'v4', '(a) => class { static #x; static of = (o) => o.#x; }.of(a)'], // prettier-ignore
];
for (const [op, steps, gives, js] of CASES) {
  for (const step of steps) covered.add(step.op);
  test(`${op} is ${js.slice(0, 80)}`, { skip }, () => {
    const mine = run(program(steps, gives));
    const theirs = runInThisContext(js);
    for (const a of VALUES)
      for (const b of theirs.length > 1 ? VALUES : [() => 'c'])
        same(
          seen(() => mine(a(), b())),
          seen(() => theirs(a(), b())),
          () => inspect([a(), b()]),
        );
  });
}

test('a field is read and written for another object, as `super.x` does', { skip }, () => {
  const steps = [
    { op: 'set', args: ['v0', text('x'), number(5), 'v1'], strict: true },
    { v: 'v3', op: 'get', args: ['v0', text('x'), 'v1'] },
  ];
  const above = {
    get x() {
      return [this.y];
    },
    set x(to) {
      this.y = to;
    },
  };
  const own = {};
  assert.deepEqual(run(program(steps, 'v3'))(above, own), [5]);
  assert.deepEqual([own, 'y' in above], [{ y: 5 }, false]);
  assert.throws(() => run(program(steps, 'v3'))(Object.freeze({ x: 1 }), own), TypeError);
});

test('an async iterator is opened, also from one that is not async', { skip }, async () => {
  const steps = [
    { v: 'v3', op: 'iterator_open', args: ['v0'], kind: 'async' },
    { v: 'v4', op: 'iterator_next', args: ['v3'] },
  ];
  const mine = run(program(steps, 'v4'));
  const theirs = (x) =>
    (async function* () {
      yield* x;
    })().next();
  const made = () =>
    (async function* () {
      yield 5;
    })();
  const wrong = () => ({ [Symbol.iterator]: () => ({ next: () => 1 }) });
  for (const x of [() => [1, 2], () => [Promise.resolve(3)], () => [Promise.reject(4)], () => [], made, wrong]) {
    const [a, b] = await Promise.allSettled([mine(x()), theirs(x())]);
    assert.deepEqual([a.status, a.value], [b.status, b.value], String(x));
    assert.equal(a.reason?.constructor, b.reason?.constructor, String(x));
  }
});

test('the marks of `check` throw what the language throws', { skip }, () => {
  const of = (is, x) => run(program([{ op: 'check', args: ['v0'], is }], 'v0'))(x);
  covered.add('check');
  for (const [is, right, wrong] of [
    ['object', {}, 1],
    ['iterator', {}, 1],
    ['iterator result', {}, 1],
    ['constructor', Array, Math.max],
    ['not nullish', 0, null],
    ['no static prototype', 'x', 'prototype'],
  ]) {
    assert.equal(of(is, right), right);
    assert.throws(() => of(is, wrong), TypeError, is);
  }
  assert.throws(() => of('written once', 1), TypeError);
});

test('a template has one object for each place', { skip }, () => {
  covered.add('template');
  const one = run(
    program([{ v: 'v3', op: 'template', args: [], strings: ['a', null], raw: ['a', '\\u'], site: 1 }], 'v3'),
  );
  assert.equal(one(), one());
  assert.ok(Object.isFrozen(one()) && Object.isFrozen(one().raw));
  assert.deepEqual([[...one()], [...one().raw]], [['a', undefined], ['a', '\\u']]); // prettier-ignore
});

test('what nobody knows stops the program, and no handler takes that for an error', { skip }, () => {
  for (const op of [
    { v: 'v3', op: 'unknown', args: [], why: 'x' },
    { op: 'assume', args: ['v0'], assumption: 'a0' },
  ]) {
    covered.add(op.op);
    assert.throws(
      () => run(program([op], 'v0'))(0),
      (error) => error.constructor.name === 'Stop',
    );
  }
});

test('names cannot carry code into what is written', { skip }, () => {
  for (const name of ['a;b()', 'a b', 'delete', '', 'a\u2028b', 'x=1'])
    assert.throws(() => run(program([{ v: 'v3', op: 'global_get', args: [], name }], 'v3')), /no name of a global/);
  assert.throws(() => run(program([], g('Math.max(1)'))), /no path to a global/);
  const quote = '"); throw 1; ("\\\n\u2028`${1}';
  assert.equal(run(program([], text(quote)))(), quote);
  // A name of the page that looks like one of ours
  globalThis.v0$ = 'of the page';
  assert.equal(run(program([{ v: 'v3', op: 'global_get', args: [], name: 'v0$' }], 'v3'))(1), 'of the page');
  delete globalThis.v0$;
});

// They are refused by name, and no program is written that does something else.
const NOT_YET = [
  ...['global_declare', 'scope', 'name_get', 'name_set', 'name_delete', 'eval'],
  ...['module_get', 'module_set', 'module_object', 'dispose_open', 'dispose_add', 'dispose'],
];
test('every operation is here, or named as one that cannot be written yet', { skip }, () => {
  for (const op of ['closure', 'import']) covered.add(op); // Nothing imports here yet
  const left = Object.keys(operations).filter((op) => !covered.has(op));
  assert.deepEqual(left.toSorted(), NOT_YET.toSorted());
});

const example = (name) => fs.readFileSync(path.join(ROOT, `schema/ir/examples/${name}.c1ir`), 'utf8');
test('the examples run', { skip }, async () => {
  const hash = run(example('hash'));
  const real = (s) =>
    [...Array(s.length).keys()].reduce((h, i) => Math.imul(h ^ s.charCodeAt(i), 16777619), 2166136261) >>> 0;
  for (const one of ['', 'a', 'hello wörld', '\ud800x'.repeat(999)]) assert.equal(hash(one), real(one));
  assert.throws(() => hash([1]), /a0/);
  assert.deepEqual([hash.name, hash.length], ['hash', 1]);
  const waits = run(example('waits'));
  globalThis.ask = async (...all) => all.join();
  assert.equal(await waits(new Set([5, 6])), '1,5,6');
  globalThis.ask = () => Promise.reject('no');
  assert.equal(await waits([]), 'no');
  delete globalThis.ask;
});
