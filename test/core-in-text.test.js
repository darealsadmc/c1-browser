// What the text of a script says of its functions, in Rust and in src/made-functions.js: on random scripts that ran,
// and on the handlers of test/made-bodies.js. C1_COUNT=<n> takes so many scripts, C1_SEED=<n> others.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import vm from 'node:vm';
import { randomFrom } from '../src/chosen-inputs.js';
import { Writer, writeCode, writeScripts } from '../src/core.js';
import { MadeFunctions } from '../src/made-functions.js';
import { codesOf } from '../src/shadow.js';
import { traceOf } from '../src/step-traces.js';
import { answersOf, skip as notBuilt } from './core.js';
import { skip as noEngine } from './hook.js';
import { REST, RIGHT } from './made-bodies.js';
import { KINDS } from './one-instruction.js';
import { randomFunctions } from './random-functions.js';

const COUNT = Number(process.env.C1_COUNT ?? 60);
const SEED = Number(process.env.C1_SEED ?? 1);
const skip = notBuilt || noEngine;

export function inJavaScript(records) {
  const codes = codesOf(records);
  const functions = new MadeFunctions(records);
  functions.watch(codes);
  return [...codes.values()].map((code) => {
    const known = functions.read(code);
    const takes = known?.takes.map((t) => [t.name, t.level, t.slot, t.isWritten, t.isFixed]);
    return [functions.isClosed(code), known && [takes, known.isAtOnce, known.isWhole, known.text]];
  });
}
/** The same for several recordings */
export function inRust(all) {
  const folder = mkdtempSync(path.join(tmpdir(), 'c1-in-text-'));
  try {
    const files = all.map((records, n) => {
      const to = new Writer();
      writeCode(to, records);
      writeScripts(to, records);
      const file = path.join(folder, `${n}`);
      writeFileSync(file, to.all());
      return file;
    });
    return answersOf('in-text', files);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}
const isScript = (text) => {
  try {
    new vm.Script(text);
    return true;
  } catch {
    return false;
  }
};
async function recorded(sources) {
  const all = [];
  for (const source of sources) all.push((await traceOf(source))[0]);
  return all;
}
function compare(sources, all) {
  const seen = { functions: 0, known: 0, takes: 0, written: 0, closed: 0 };
  inRust(all).forEach((rust, n) => {
    const script = inJavaScript(all[n]);
    assert.equal(rust.length, script.length);
    rust.forEach((one, k) => {
      assert.deepEqual(one, script[k], sources[n]);
      const [isClosed, known] = one;
      seen.functions++;
      seen.closed += isClosed;
      if (!known) return;
      assert.ok(isScript(`(${known[3]})`), known[3]);
      seen.known++;
      seen.takes += known[0].length;
      seen.written += known[0].filter((take) => take[3]).length;
    });
  });
  return seen;
}

test('functions of random scripts', { skip }, async () => {
  const sources = [];
  for (let seed = SEED; sources.length < COUNT; seed++) {
    const source = randomFunctions(randomFrom(seed));
    if (isScript(source)) sources.push(source);
  }
  const seen = compare(sources, await recorded(sources));
  if (process.env.C1_TELL) console.log(JSON.stringify(seen));
  for (const [what, count] of Object.entries(seen)) assert.ok(count > 0, `no ${what}`);
});

test('functions that handlers make', { skip }, async () => {
  const bodies = [...Object.values(RIGHT).map((body) => [body, '']), ...Object.values(REST)];
  const sources = Object.values(KINDS).flatMap((kind) =>
    bodies.map(([body, own = '']) => `${kind(body, own)}([5, 12, 7, 30], 6, 11)`),
  );
  compare(sources, await recorded(sources));
});

// What random scripts seldom have
export const SELDOM = {
  'an async arrow function': '(function (y) { const f = async (one) => one + y; return f(1); })(3)',
  'a class inside that uses the variable for the name of a method':
    '(function (y) { let z = y; [1].forEach((one) => { class K { [z]() {} } z += one; }); return z; })(3)',
  'a class inside that does not': '(function (y) { return [1].map((one) => { class K {} return one + y; }); })(3)',
  'a class beside it': '{ let k = "m", y = 3; class K { [k]() {} } [1].map((one) => one + y); }',
  'a method of a class': '{ let y = 3; class K { m(one) { return one + y; } } new K().m(1); }',
  'a method of a class that uses nothing': 'class K { m(one) { return one + 2; } } new K().m(1);',
  'a loop around the function around it':
    '(function (y) { let z = y; for (const k of [1, 2]) (() => { [1].forEach((one) => { z += one; }); })(); })(3)',
  'a function in the same block':
    '(function () { { let q = 1; function g() { return q; } g(); return [1].map((one) => one + q); } })()',
  'a script with variables that nobody can know': 'with ({ b: 1 }) { b; } [1].map((a) => a * 2);',
  'nothing but a function': '(one) => one + 1',
  'the arguments of nobody': 'try { ((one) => [one].map(() => arguments.length))(1); } catch {}',
  'what stands above a method': '({ m(one) { return super.toString === one; } }).m(1)',
  'a change that never runs':
    '(function (y) { let z = y; [1].forEach((one) => { return z + one; z = 3; }); return z; })(3)',
  'a changed variable that is called':
    '(function () { let z = () => 1; [1].forEach((one) => { z(); z = () => one; }); return z(); })()',
  'a field with the name of the box':
    '(function (y) { let z = y; [{ box: 1 }].forEach((one) => { z += one.box; }); return z; })(3)',
  'what a function was called with':
    '[1].map(function () { return new.target; }); (function () { return () => this; })()',
  'an arrow function with an object of its own around it':
    'try { [1].map((one) => [one].map(() => this.x)); } catch {}',
  'a value for what is missing, with a name that the body has too':
    'var q = 2; (function (x = () => q) { var q = 1; return x() + q; })()',
  'the variable of a loop': '(function () { for (let i = 0; i < 3; i++) [1].forEach((one) => { i += one; }); })()',
  'a variable that is handed over as well':
    '(function (y) { let z = y; [z, 1].forEach((one) => { z += one; }); return z; })(3)',
  'a variable that a function inside reads later':
    '(function (y) { let z = y; z++; const all = [1].map((one) => () => z + one); z++; return all[0](); })(3)',
  'a function in the head of a loop':
    '(function () { const all = []; for (let i = 0; i < 2; i++, all.push((one) => one + i)); return all[0](1); })()',
};
test('functions in places that are seldom', { skip }, async () => {
  const sources = Object.values(SELDOM);
  compare(sources, await recorded(sources));
});

// JavaScript reads the text in front of a method, and Rust its place in the tree. What the first one says of these is
// wrong.
const ONLY_IN_RUST = {
  'a method whose name begins with a word of the language': [
    'const o = { asyncAdd(one) { return one + y; } }; return [1, 2].map(o.asyncAdd)',
    '(y) => ({ asyncAdd(one) { return one + y; } }).asyncAdd',
  ],
  'a method with a name that is worked out': [
    'const k = "m", o = { async [k](one) { return one + y; } }; return o.m(1)',
    '(y) => ({ async method(one) { return one + y; } }).method',
  ],
  'a method with a number for a name': [
    'const o = { 5(one) { return one + y; } }; return o[5](1)',
    '(y) => ({ method(one) { return one + y; } }).method',
  ],
  'a pattern that gives a variable a value of its own': [
    'let z = y; [1].forEach((one) => { ({ z = 4 } = { k: z + one }); }); return z',
    '(box) => (one) => { ({ z: box.z = 4 } = { k: box.z + one }); }',
  ],
  'a list whose function is looked up by a variable with the name of one': [
    'let z = y; const map = "push", all = []; all[map]((one) => { z += one; }); return z',
    null,
  ],
};
for (const [name, [body, text]] of Object.entries(ONLY_IN_RUST))
  test(name, { skip }, async () => {
    const [records] = await recorded([`(function (x, y) { ${body}; })([1, 2], 3)`]);
    const texts = inRust([records])[0].flatMap(([, known]) => (known ? [known[3]] : []));
    if (text) assert.ok(texts.includes(text), texts.join('\n'));
    else assert.ok(!texts.some((one) => one.startsWith('(box')), texts.join('\n'));
  });

// A function that the script gives the name of one of the language
test('a function that uses a name of the language for its own variable', { skip }, async () => {
  const source = '(function (x) { const escape = (n) => n + x; const f = (one) => escape(one); return f(1); })(3)';
  const [records] = await recorded([source]);
  const start = source.indexOf('(one) =>');
  const n = [...codesOf(records).values()].findIndex((code) => code.start === start);
  assert.equal(inRust([records])[0][n][0], false);
});

// The script that was run has no number in a recording of the V8 test program, and what `eval` made is not in its text.
test('a function that eval made where the script has another one', { skip }, async () => {
  const source = '[5].map((a) => a * 2); (0, eval)("[5].map((a) => a + 3)");';
  const [records] = await recorded([source]);
  const start = source.indexOf('(a) =>');
  const codes = [...codesOf(records).values()];
  const said = inRust([records])[0].filter((_, n) => codes[n].start === start);
  assert.deepEqual(
    said.map(([isClosed, known]) => [isClosed, known?.[3]]),
    [
      [true, '() => (a) => a * 2'],
      [false, undefined],
    ],
  );
});
