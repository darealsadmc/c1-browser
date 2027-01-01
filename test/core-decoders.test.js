// The search for functions that decode texts, in Rust and in JavaScript: both find the same, or the core says why not.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { decodersFrom, searchedBy } from '../src/core.js';
import { inJavaScript } from '../src/decoders.js';
import { Ref } from '../src/shadow.js';
import { traceOf } from '../src/step-traces.js';
import { statementsOf } from '../bench/mixed/index.js';
import { skip as noCore } from './built-core.js';
import { INSIDE } from './frame-forms.js';
import { skip as noHook } from './hook.js';
import { KINDS } from './one-instruction.js';

const skip = noCore || noHook;
const NEWEST = 100_000; // No object of these programs has a higher number
const plain = (v) => {
  if (v instanceof Ref) return { object: v.id };
  if (v instanceof Map) return [...v].map(plain);
  if (Array.isArray(v)) return v.map(plain);
  return v?.constants ? { code: v.number } : v;
};
const byText = (all) => [...all].map(String).sort();
// All that anybody asks an answer for. The order counts where one is taken before another.
const shown = ({ numbers, tables, calls, definitions, lists, answers, own, isWhole, left }) => ({
  numbers: [...numbers],
  tables: [...tables].map(([key, t]) => [key, { ...t, texts: [...t.texts], earlier: plain(t.earlier) }]),
  calls: [...calls].map(([at, { list, ...call }]) => [at, { ...call, isGhost: !!call.isGhost, list: list?.id }]),
  definitions: Array.from(definitions),
  lists: byText(lists),
  answers: byText(answers),
  places: byText(own.places),
  objects: Array.from({ length: NEWEST }, (_, id) => own.objects.get(id)).flatMap((step, id) =>
    step === undefined ? [] : [[id, step]],
  ),
  isWhole,
  left,
});
let fewer = 0; // Objects that only the JavaScript takes for constants
// Each side reads the trace anew, since a walk leaves something for the next one through the same records.
async function both(source, most) {
  const [mine, theirs] = await Promise.all([traceOf(source), traceOf(source)]);
  const found = decodersFrom(mine[0], most);
  assert.equal(searchedBy(mine[0]), 'Rust');
  const [answer, old] = [shown(found), shown(inJavaScript(theirs[0], most))];
  // A write at a place that is calculated can make a list longer. Only Rust says then that it is no constant.
  const isOld = new Set(old.objects.map(String));
  assert.deepEqual(answer.objects.filter((one) => !isOld.has(String(one))), []); // prettier-ignore
  fewer += old.objects.length - answer.objects.length;
  assert.deepEqual({ ...answer, objects: null }, { ...old, objects: null });
  return found;
}

const coded = (words, key) => JSON.stringify(words.map((word) => Array.from(word, (c) => c.charCodeAt(0) ^ key)));
const WORDS = ['charCodeAt', 'constructor', 'prototype', 'toString', 'push', 'the end', '', 'ä€😀'];
const decoder = (name, key) => `
  const T${name} = ${coded(WORDS, key)};
  const ${name} = (at, shift = 0) => { let s = ''; for (const c of T${name}[at - shift]) s += String.fromCharCode(c ^ ${key}); return s; };`;
const often = (name) => `for (let n = 0; n < 40; n++) seen.add(${name}(n % ${WORDS.length}));`;
const PROGRAMS = {
  'one that runs often and a copy of it that hardly runs': `const seen = new Set(); ${decoder('a', 7)} ${decoder('b', 9)}
    ${often('a')} seen.add(b(2)); [...seen].join()`,
  // The list gets its order first, so the same numbers gave other texts before.
  'a list that is turned round first': `const seen = new Set(); ${decoder('a', 7)}
    while (a(0) !== 'push') Ta.push(Ta.shift()); ${often('a')} [...seen].join()`,
  'texts that are remembered': `const seen = new Set(), known = {}; ${decoder('a', 7)}
    const kept = (at) => (known[at] ??= a(at)); ${often('kept')} [...seen].join()`,
  'one that changes what others read': `let count = 0; const seen = new Set(); ${decoder('a', 7)}
    const counted = (at) => { count++; return a(at); }; ${often('counted')} [...seen].join() + count`,
  'lists of constants': `const box = { x: { y: 1 }, z: 'z' }, L = [5, 3, 8, 1, 9, 2, 7, 4, 6, 0]; let sum = 0;
    const p = (i) => L[i], q = (i) => L[i + 1], r = (i) => L[i + 2];
    for (let i = 0; i < 8; i++) sum += p(i) * q(i) - r(i) + box.x.y; const no = [1, 2]; no[sum % 2] = sum; sum + box.z`,
  'what a call was given and what a branch chose': `const seed = (t) => { let h = 7; for (const c of t) h = (h * 31 + c.charCodeAt(0)) | 0; return h; };
    const k = seed('abc'), box = {}; let way; try { way = k > 3 ? { a: 1 } : { a: 2 }; if (way.a > 1) throw 1; } catch { way = null; }
    box.k = k; box.t = 'ab'.repeat(3); (function (m, v) { box.v = v ? m.abs(v) : 0; })(Math, k); [box.k, box.t, box.v, way?.a].join()`,
};
for (const [name, source] of Object.entries(PROGRAMS))
  test(`the core finds the same as JavaScript: ${name}`, { skip }, async () => {
    const { numbers } = await both(source);
    if (source.includes('Ta')) assert.ok(numbers.size > 0, 'the program has a decoder, and none was found');
    // A part of the trace, also one that is too short and makes the search look on.
    for (const most of [50, 400, 1500]) await both(source, most);
  });

// The list of frames of the inner program is made where the one of the outer program is, and never changes.
for (const [name, source] of Object.entries(INSIDE))
  test(`the core finds the same constants where a program runs inside of another one, ${name}`, { skip }, async () => {
    const whole = `${source}\nf(7);`;
    for (const most of [undefined, 300, 900]) await both(whole, most);
  });

test('the core finds the same as JavaScript in random programs', { skip }, async () => {
  const kinds = Object.values(KINDS);
  for (let seed = 40; seed < 48; seed++) {
    const { lines, end } = statementsOf(seed);
    const beside = `const seen = new Set(); ${decoder('textAt', seed)} ${often('textAt')}`;
    await both(`${kinds[seed % 2]([...lines, end].join(' '), beside)}([5, 12, 7, 30], 6, 11)`);
  }
});

test('without the core JavaScript answers, and the reason is told', { skip }, async (t) => {
  const { C1_CORE } = process.env;
  t.after(() => (C1_CORE === undefined ? delete process.env.C1_CORE : (process.env.C1_CORE = C1_CORE)));
  const [records] = await traceOf('1 + 1');
  process.env.C1_CORE = 'no such folder';
  assert.equal(decodersFrom(records), null);
  assert.equal(searchedBy(records), 'JavaScript, because there is no c1-core.wasm');
});

test('a list that a calculated place can make longer is no constant', { skip }, async () => {
  const before = fewer;
  await both('const no = [1, 2]; let sum = 0; for (let i = 0; i < 9; i++) sum += i; no[sum % 2] = sum; no.length');
  assert.equal(fewer - before, 0, 'the last entry was not written');
  await both('const no = [1, 2]; let sum = 1; for (let i = 0; i < 9; i++) sum += i; no[sum % 2] = sum; no.length');
  assert.equal(fewer - before, 1);
});
