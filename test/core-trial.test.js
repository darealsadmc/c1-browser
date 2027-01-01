// What a trial puts into a script and the inputs it chooses are the same in Rust as in src/trial-source.js and
// src/trial-inputs.js: for random scripts, for our own, and for inputs of every kind. C1_COUNT=<n> makes so many,
// C1_SEED=<n> others.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import { isFunction, parse, walk } from '../src/scopes.js';
import { takesMemory } from '../src/takes-memory.js';
import { changesFor, comparedIn, valueAt } from '../src/trial-inputs.js';
import { withEntry } from '../src/trial-source.js';
import { answersOf, skip } from './core.js';
import { randomScript } from './random-scripts.js';
import { FOUND, NOT_FOUND } from './takes-memory-texts.js';

const COUNT = Number(process.env.C1_COUNT ?? 3000);
let state = Number(process.env.C1_SEED ?? 1);
const random = (most) => {
  state = (Math.imul(state, 1103515245) + 12345) >>> 0;
  return (state >>> 8) % most;
};
const one = (list) => list[random(list.length)];
const UNREADABLE = 'the script could not be read';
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
const entryOf = (text, asked) => {
  try {
    const { why, source, bare } = withEntry(text, { ...asked, head: asked.head ?? undefined });
    return why ?? [source, bare];
  } catch {
    return UNREADABLE;
  }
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
];
test('another input goes into a script in the same way', { skip }, () => {
  const own = fs.readdirSync(new URL('../src', import.meta.url)).filter((name) => name.endsWith('.js'));
  const files = own.slice(0, 60).map((name) => fs.readFileSync(new URL(`../src/${name}`, import.meta.url), 'utf8'));
  const inClassic = files.map((text) => text.replace(/^(import [^;]*;|export )/gm, ''));
  const texts = Array.from({ length: COUNT }, () => randomScript(random));
  const cases = [...WRITTEN.flatMap((text) => Array(40).fill(text)), ...inClassic.flatMap((t) => [t, t, t]), ...texts];
  const all = cases.flatMap((text) => {
    try {
      const asked = askedOf(text);
      return asked ? [[text, asked]] : [];
    } catch {
      return []; // No script: what both parsers refuse is asked in test/core-source.test.js
    }
  });
  const answers = answersOf(
    'trial',
    all.map(([text, asked]) => entryLine(text, asked)),
  );
  const kinds = new Map();
  all.forEach(([text, asked], n) => {
    const mine = entryOf(text, asked);
    // A script that imports something may be refused for another reason as well, and that one can be named first.
    if (mine === UNREADABLE) assert.equal(typeof answers[n], 'string', text);
    else assert.deepEqual(answers[n], mine, `${JSON.stringify(asked)}\n${text}`);
    const kind = Array.isArray(mine) ? 'made' : mine;
    kinds.set(kind, (kinds.get(kind) ?? 0) + 1);
  });
  assert.ok(kinds.get('made') > all.length / 3, JSON.stringify([...kinds]));
  assert.equal(kinds.size, 5, JSON.stringify([...kinds]));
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
const inLetters = (text) => text.replace(/[^ -~]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);
const literal = (v) => {
  if (typeof v === 'string') return inLetters(JSON.stringify(v));
  return typeof v === 'bigint' ? `${v}n` : spelled(v)[1];
};
const said = (v) => `${spelled(v)[0]} ${literal(v)}`;
const show = (path) => path.map((name) => JSON.stringify(String(name))).join('.');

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
function chosenFrom({ inputs, lists, code, largest, most, paths }) {
  const compared = comparedIn(code);
  const all = changesFor({ inputs, lists, compared, largest }, most).map((changes) => {
    const does = changes.map(({ path, value, length }) =>
      length === undefined ? `${show(path)} = ${said(value)}` : `${show(path)} long ${length}`,
    );
    const there = inputs.map(({ path, value }) => said(valueAt(path, value, changes)));
    const others = paths.map((path) => said(valueAt(path, undefined, changes)));
    return `${does.join('; ')} | ${[...there, ...others].join('; ')}`;
  });
  return [compared.map(said).join('; '), ...all].join('\n');
}
test('the same inputs are chosen', { skip }, () => {
  const all = Array.from({ length: Math.ceil(COUNT / 10) }, randomInputs);
  const answers = answersOf('trial', all.map(inputsLine));
  all.forEach((asked, n) => assert.equal(answers[n], chosenFrom(asked), JSON.stringify(inputsLine(asked))));
});

test('code that makes something as large as a value says', { skip }, () => {
  const texts = [...FOUND, ...NOT_FOUND];
  const lines = texts.map((text) => ['memory', text]);
  assert.deepEqual(answersOf('trial', lines), [...FOUND.map(() => true), ...NOT_FOUND.map(() => false)]);
  // The text in Rust is read and not searched, so it finds no call in a comment or a text, but never another one.
  const scripts = Array.from({ length: COUNT }, () => randomScript(random)).filter((text) => !takesMemory(text));
  // What is no script at all is taken for one that does.
  const trees = answersOf(
    'trees',
    scripts.map((text) => ['', text]),
  );
  const readable = scripts.filter((_, n) => !trees[n].startsWith('wrong'));
  assert.ok(readable.length > COUNT / 10);
  const answers = answersOf(
    'trial',
    readable.map((text) => ['memory', text]),
  );
  readable.forEach((text, n) => assert.equal(answers[n], false, text));
});
