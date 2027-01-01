// What a trial puts into a script and the inputs it chooses for random scripts and for inputs of
// every kind.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isFunction, parse, walk } from '../src/scopes.js';
import { answersOf, skip } from './built-core.js';
import { randomScript } from './random-scripts.js';
import { sameAsStored } from './stored.js';
import { FOUND, NOT_FOUND } from './takes-memory-texts.js';

const COUNT = 1000;
let state = 1;
const random = (most) => {
  state = (Math.imul(state, 1103515245) + 12345) >>> 0;
  return (state >>> 8) % most;
};
const one = (list) => list[random(list.length)];
const LOOP = /^(For|ForIn|ForOf|While|DoWhile)Statement$/;

// Any two functions of a script, as if one took the input and the other one was the interpreter
function askedOf(text) {
  const nodes = [...walk(parse(text))];
  const functions = nodes.filter(isFunction);
  if (!functions.length) return null;
  const spanOf = (f) => ({ start: one([f.start, f.start, f.body.start]), end: f.end });
  const [f, g] = [one(functions), one(functions)];
  const loops = nodes.filter((n) => LOOP.test(n.type) && n.start >= g.start && n.end <= g.end).length;
  const heads = Array.from({ length: random(3) ? loops : random(4) }, (_, n) => 10 + n * 4);
  const head = random(4) ? (one(heads) ?? null) : null;
  return { frame: { code: spanOf(f), given: Array(1 + random(4)).fill(0) }, loop: { code: spanOf(g) }, heads, head };
}
const entryLine = (text, { frame, loop, heads, head }) => {
  const [a, b] = [frame.code, loop.code];
  return ['entry', text, [a.start, a.end], frame.given.length - 1, [b.start, b.end], heads, head];
};

const WRITTEN = [
  'const f = (a, b = 2) => /* => */ (a + b); f(1)',
  'const f = a // => no\n => a; f(1)',
  'const f = (a) => { "use strict"; for (;;) return arguments; }; f(1)',
  'function f(a) { "use strict"; const g = () => arguments[1]; while (a) a--; return; }',
  'function f({ a }, b) { do b--; while (b); return b }',
  'function f(a) { function a() {} return a }',
  'function f(a) { { function a() {} } for (const x of a) for (const y in x) { return y } }',
  'async function f(a) { await a } function* g(b) { yield b }',
  'class A { m(a, ...rest) { return function () { return arguments } } get x() { return 1 } }',
  'function f() { if (1) return\n else return (2, 3) }',
  '(function (a) { return a })(1)\n// the end',
  'export const f = (a) => a;',
  "function f(a) {\n  'use strict'\n  while (a) a--\n  return a\n}",
];
test('another input goes into a script as it did', { skip }, () => {
  const texts = Array.from({ length: COUNT }, () => randomScript(random));
  const lines = [...WRITTEN.flatMap((text) => Array(20).fill(text)), ...texts].flatMap((text) => {
    try {
      const asked = askedOf(text);
      return asked ? [entryLine(text, asked)] : [];
    } catch {
      return []; // No script: what the parser refuses is asked in test/core-source.test.js
    }
  });
  const answers = answersOf('trial', lines, { C1_REPAIRED: '1' });
  const kinds = new Map();
  for (const one of answers) {
    const kind = Array.isArray(one) ? 'made' : one;
    kinds.set(kind, (kinds.get(kind) ?? 0) + 1);
    if (Array.isArray(one)) for (const source of one.filter(Boolean)) parse(source);
  }
  assert.ok(kinds.get('made') > lines.length / 3, JSON.stringify([...kinds]));
  sameAsStored('trial-entries', lines, answers);
});

const VALUES = [
  ...[0, 1, -1, 7, 300, 65536, 2 ** 40, 1e21, 0.1, -0, NaN, Infinity, -Infinity, '', 'a', 'b', 'bcd', 'häß'],
  ...['a😀b', '\ud800x', 'x\udc00\ud800', '12', 'longer than that', true, false, null, undefined],
  ...[0n, 5n, -7n, 1n << 70n, -(1n << 64n)],
];
const CODES = [
  '',
  'if (r0 === 5) return; if ("a\\"b" !== r1) r2 = r1 < -3.5 ? 1 : 0x20 >= r3;',
  'if (r0 === 5 + 1 || r0 > 7 || 1e3 <= r2 || r1 == "x") return r4 !== 9',
  Array.from({ length: 40 }, (_, n) => `r${n} === ${n * 3}`).join(' || '),
  'o.a1 < 5 && "5" < a; 0 === b; -1 === c; 1.5.x === d; 12n === e',
];
const spelled = (v) => [v === null ? 'object' : typeof v, Object.is(v, -0) ? '-0' : String(v)];

function randomInputs() {
  const lists = Array.from({ length: random(3) }, (_, n) => ({
    path: one([[n], [n, 'of'], ['page', `l${n}`]]),
    length: random(5),
  }));
  const beside = Array.from({ length: one([0, 1, 2, 3, 5, 14]) }, (_, n) => ({
    path: one([[n + 3], ['page', `v${n}`]]),
  }));
  const inside = lists.flatMap(({ path, length }) =>
    [...Array(length).keys(), one(['length', 'name', '0.5'])].map((key) => ({ path: [...path, String(key)] })),
  );
  const inputs = [...beside, ...inside].map((each) => ({ ...each, value: one(VALUES) }));
  const code = one(CODES);
  const paths = lists.flatMap(({ path }) => [
    [...path, '3'],
    [...path, 'length'],
    [...path, '0', 'x'],
  ]);
  return { inputs, lists, code, largest: one([Infinity, Infinity, 65535]), most: one([5, 100, 240, 9999]), paths };
}
const textPath = (path) => path.map(String);
const inputsLine = ({ inputs, lists, code, largest, most, paths }) => [
  'inputs',
  inputs.map(({ path, value }) => [textPath(path), spelled(value)]),
  lists.map(({ path, length }) => [textPath(path), length]),
  code,
  String(largest),
  most,
  paths.map(textPath),
];
test('the inputs are chosen as they were', { skip }, () => {
  const all = Array.from({ length: COUNT }, () => inputsLine(randomInputs()));
  sameAsStored('trial-inputs', all, answersOf('trial', all));
});

// Worked out by hand. The first line names what the program compares with, the others say what each trial changes.
const answerTo = (inputs, code, most) =>
  answersOf('trial', [inputsLine({ inputs, lists: [], code, largest: Infinity, most, paths: [] })])[0].split('\n');
test('the numbers and texts that a program compares with are tried', { skip }, () => {
  const code =
    'if (r1 === 3) { v = r2 < 0x10; } if ("a b" == r3) return x + 5;\nreturn q <= 7 ? "no" : r4 !== "\\u000b";';
  const inputs = [{ path: [0], value: 'ab' }];
  const [compared, ...changes] = answerTo(inputs, code, 240);
  const numbers = (...all) => all.map((n) => `number ${n}`);
  const found = [...numbers(3, 4, 2, 16, 17, 15), 'string "a b"', ...numbers(7, 8, 6), 'string "\\u000b"'];
  assert.equal(compared, found.join('; '));
  for (const one of found)
    assert.ok(
      changes.some((change) => change.endsWith(`| ${one}`)),
      one,
    );
  assert.equal(answerTo(inputs, 'return stopped("never went another way at 8") + 5 >> 3;', 240)[0], '');
});
test('of very many missing inputs only some are tried, and the others stay as they were', { skip }, () => {
  const inputs = Array.from({ length: 20 }, (_, n) => ({ path: [n], value: undefined }));
  const [, ...changes] = answerTo(inputs, '', 240);
  const changed = changes.map((change) => change.split(' | ')[0].split('; ').filter(Boolean));
  assert.ok(changed.every((some) => some.length <= 1));
  const places = new Set(changed.flat().map((one) => Number(one.split(' = ')[0].replaceAll('"', ''))));
  assert.deepEqual([...places].sort((a, b) => a - b), [...Array(12).keys()]); // prettier-ignore
});

test('code that makes something as large as a value says', { skip }, () => {
  const texts = [...FOUND, ...NOT_FOUND];
  const lines = texts.map((text) => ['memory', text]);
  assert.deepEqual(answersOf('trial', lines), [...FOUND.map(() => true), ...NOT_FOUND.map(() => false)]);
});
