// Functions of a script that a program hands to others, in Rust beside src/named-functions.js: the text of each, and
// whether it does the same wherever it stands. C1_SCRIPTS=<folder> takes the scripts of a folder too.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { functionTexts, isClosed } from '../src/named-functions.js';
import { isFunction, parse, walk } from '../src/scopes.js';
import { programOf, skip } from './built-core.js';

const OWN = ['../src', '.'].map((folder) => new URL(`${folder}/`, import.meta.url));
// Each way to write a function, and what one can use of the place it stands in
const FORMS = [
  'f = function (x) { return x + 1; }; g = function named(x) { return x ? named(x - 1) : 0; };' +
    ' h = function*(a) { yield a; }',
  'f = async function (x) { return await x; }; async function* g() { yield 1; }',
  'function h({ a }, [b] = []) { return a + b; }',
  'f = x => x * 2; g = async x => x; h = async (x) => { await x; }; i = ({ a, ...b }) => [a, b]; j = () => ({})',
  'o = { m(x) { return x; }, get a() { return 1; }, set a(v) { v.x = 1; }, async b() { return 1;' +
    ' }, *c() { yield 2; } }',
  "o = { async *d() { yield 3; }, 'two words'(x) { return x; }, 7(x) { return x; }, get(x) { return x;" +
    ' }, set(x) { return x; } }',
  'o = { get get() { return 1; }, async(x) { return x; }, static(x) { return x; }, function(x) { return x; } }',
  'class A { m(x) { return this.n + x; } static s(x) { return x; } #p(x) { return x;' +
    ' } constructor(x) { this.x = x; } }',
  'class B extends A { m(x) { return super.m(x); } f = (x) => this.n + x;' +
    ' static { (function () { return this; })(); } }',
  'f = function () { return this.n; }; g = function () { return this; }; h = () => this.n;' +
    ' i = function () { return () => this.n; }',
  'f = function () { return new.target; }; g = function () { return arguments.length; };' +
    ' h = (x) => eval(x); i = () => import.meta',
  'let v = 1; f = (x) => x + v; g = (x) => { let v = 2; return x + v; };' +
    ' h = (x) => Math.max(x, innerWidth); i = () => undefined',
  'f = (x) => { const y = (z) => z + x; return y(1); }; g = (a = b, b) => a;' +
    ' h = (x) => window.name + NaN + `${x}`; i = () => stopped',
  'f = function ()\n{ return "\\n" + /x/g.source; }; g = /* a */ function /* b */ (x) { return x; };' +
    ' h = x /* => */ => x',
  'f = (x) => { switch (x) { case 1: return typeof w; } }; g = (x) => { for (const k in x) return k;' +
    ' }; h = (x) => class { y = x; }',
];
// Names that the JavaScript takes for a word of the language, and names that are worked out: Rust has both right
const MISREAD =
  /(?:\*\/|\b(?:async|function)[\w$]+|\]|\b(?:async|get|set)\s+(?:#[\w$]+|'[^']*'|"[^"]*")|\*\s*(?:#[\w$]+|'[^']*'|"[^"]*"))\s*$/;

function* scripts() {
  yield* FORMS.map((text, n) => [`form ${n}`, text]);
  for (const folder of [...OWN, ...(process.env.C1_SCRIPTS ? [process.env.C1_SCRIPTS] : [])])
    for (const name of readdirSync(folder).filter((file) => file.endsWith('.js')))
      yield [name, readFileSync(typeof folder === 'string' ? path.join(folder, name) : new URL(name, folder), 'utf8')];
}
// Where V8 has the functions of a script begin and end: at the parameters, and a method there as well
function placesIn(source) {
  const places = new Map();
  const ast = parse(source);
  for (const node of walk(ast)) {
    if (!isFunction(node)) continue;
    const isArrow = node.type === 'ArrowFunctionExpression';
    const from = node.params[0]?.start ?? node.body.start;
    // An arrow function can have its one parameter without brackets, and a body that begins with some.
    const isEmpty = isArrow && !node.params.length;
    const bracket = isEmpty ? source.indexOf('(', node.start) : source.lastIndexOf('(', from);
    const start = isArrow && !/^\s*(?:async\s*)?\(/.test(source.slice(node.start, from + 1)) ? from : bracket;
    places.set(start, node.end);
  }
  return [...places];
}

test('functions of a script are told in the same way', { skip }, (t) => {
  const all = [];
  for (const [name, source] of scripts()) {
    let places;
    try {
      places = placesIn(source);
    } catch {
      continue; // No script
    }
    if (places.length) all.push({ name, source, places });
  }
  const folder = mkdtempSync(path.join(tmpdir(), 'c1-functions-'));
  let out;
  try {
    const file = path.join(folder, 'lines');
    writeFileSync(file, all.map(({ source, places }) => JSON.stringify([source, places])).join('\n'));
    out = execFileSync(programOf('c1-compare'), ['functions', file], { encoding: 'utf8', maxBuffer: 1 << 29 });
  } finally {
    rmSync(folder, { recursive: true });
  }
  const said = out.trim().split('\n').map((line) => JSON.parse(line)); // prettier-ignore
  const differ = [];
  const count = { scripts: all.length, functions: 0, closed: 0, misread: 0 };
  for (const [n, { name, source, places }] of all.entries()) {
    const codes = new Map(places.map(([start, end], k) => [k, { start, end }]));
    const textOf = functionTexts([{ kind: 'ScriptCompiled', fields: { source } }], codes);
    for (const [k, [start]] of places.entries()) {
      const text = textOf('', start);
      const mine = JSON.stringify([text, isClosed(text)]);
      const other = JSON.stringify(said[n][k]);
      count.functions++;
      count.closed += Number(said[n][k]?.[1] ?? 0);
      if (mine === other) continue;
      if (MISREAD.test(source.slice(0, start))) count.misread++;
      else differ.push([name, start, mine.slice(0, 300), other.slice(0, 300)]);
    }
  }
  t.diagnostic(JSON.stringify(count));
  assert.deepEqual(differ.slice(0, 5), []);
  assert.ok(count.closed > 50);
});

test('a name that only looks like a word of the language', { skip }, () => {
  const source =
    'o = { asyncName(x) { return x; }, functionName(x) { return x; }, async [k](x) { return x; },' +
    ' *[k]() { yield 1; }, get ["a]"]() { return 1; }, async *[k[0]](x) { yield x; }, async "two words"(x) { return x; } }';
  const places = placesIn(source);
  const folder = mkdtempSync(path.join(tmpdir(), 'c1-functions-'));
  try {
    const file = path.join(folder, 'lines');
    writeFileSync(file, JSON.stringify([source, places]));
    const out = execFileSync(programOf('c1-compare'), ['functions', file], { encoding: 'utf8' });
    assert.deepEqual(
      JSON.parse(out).map((told) => told && told[0]),
      [
        '({ asyncName(x) { return x; } }).asyncName',
        '({ functionName(x) { return x; } }).functionName',
        '({ async method(x) { return x; } }).method',
        '({ *method() { yield 1; } }).method',
        null, // Nobody knows which bracket is in the text
        '({ async *method(x) { yield x; } }).method',
        '({ async method(x) { return x; } }).method',
      ],
    );
  } finally {
    rmSync(folder, { recursive: true });
  }
});
