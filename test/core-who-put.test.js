// Who put a value into an object: core/src/walk/who_put.rs. The judges are scripts whose right answer was set by hand,
// here and in test/link-traps.js, and a walk that knows nothing of it, test/link-judge.js, which has what V8 read and
// wrote.
// `C1_SEED` and `C1_COUNT` choose other random programs, `C1_CASES` other VMs of the benchmark, with commas between
// their names.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { programOf, skip as noCore } from './built-core.js';
import { run, skip as noHook } from './hook.js';
import { Judge, written } from './link-judge.js';
import { TRAPS } from './link-traps.js';
import { handlersOf } from './walk-programs.js';
import { caseNamed } from '../bench/benchmark/cases.js';
import { functionVms } from '../bench/function-vms.js';
import { yes } from '../bench/lookalikes.js';
import { wholeQuestion } from '../src/core.js';
import { codesOf, stepsOf } from '../src/shadow.js';
import { traceOf } from '../src/step-traces.js';

const skip = noHook || noCore;

const [COUNT, SEED] = [Number(process.env.C1_COUNT ?? 12), Number(process.env.C1_SEED ?? 1)];
const NAMED = process.env.C1_CASES?.split(',');

/** What Rust says to these questions, or to those of the VM in the trace: see core/src/bin/c1-compare/puts.rs */
function inRust(records, asked) {
  const folder = mkdtempSync(path.join(tmpdir(), 'c1-who-put-'));
  try {
    const [question, steps, lines] = ['question', 'steps', 'lines'].map((name) => path.join(folder, name));
    writeFileSync(question, wholeQuestion(records));
    writeFileSync(steps, stepsOf(records));
    writeFileSync(lines, JSON.stringify({ question, steps, asked, time: process.env.C1_TIME }));
    const options = { encoding: 'utf8', maxBuffer: 1 << 29, env: { ...process.env, RUST_BACKTRACE: '1' } };
    const stdio = ['ignore', 'pipe', process.env.C1_TIME ? 'inherit' : 'pipe'];
    return JSON.parse(execFileSync(programOf('c1-compare'), ['put', lines], { ...options, stdio }));
  } finally {
    rmSync(folder, { recursive: true });
  }
}
const askedOf = ({ object, key, step, v }) => [object, key, step, step, written(v)];

const BYTES = 'const a = new Uint8Array([1, 2, 3, 4]);';
const w = (n, does) => `function w${n}() { ${does} } w${n}();`;
// What has to be certain
const MORE = {
  'the length of an object that is no list': { does: `const o = {}; ${w(1, 'o[0] = 4')} ${w(2, 'o.length = 1')}`, read: 'o[0]', by: 'w1' },
  'the length that was written': { does: `const a = [1, 2, 3]; ${w(1, 'a.length = 2')}`, read: 'a.length', by: 'w1' },
  'a name of a list, and its length': { does: `const a = []; ${w(1, 'a[0] = 4')} ${w(2, 'a.top = 1')}`, read: 'a.length', by: 'w1' },
  'a list from after an unknown call': { does: `const f = [].fill.bind([]); f(1); const a = []; ${w(1, 'a[0] = 4')} ${w(2, 'a.shift(); a[0] = 4')}`, read: 'a[0]', by: 'w2' },
  'nobody in a list from after an unknown call': { does: `const f = [].fill.bind([]); f(1); const a = [7, 8];`, read: 'a[1]', by: 'nobody' },
  'entries that are passed one by one': { does: `const a = [], more = []; function w1() { more[0] = 5; more[1] = 6; } w1(); ${w(2, 'a.push(...more)')}`, read: 'a[1]', by: 'w2' },
  'an object that lies under the name `proxy`': { does: `const p = {}, o = { proxy: p }; ${w(1, 'o.proxy.a = 1')}`, read: 'p.a', by: 'w1' },
  'a list beside a prototype without entries': { does: `const p = {}, o = Object.create(p); p.a = 1; const a = []; ${w(1, 'a[0] = 1; a[1] = 2')} a.shift();`, read: 'a[0]', by: 'w1' },
  'many values for a function that changes nothing': { does: `const o = {}; ${w(1, 'o.a = 1')} Math.max.apply(null, new Uint8Array(400));`, read: 'o.a', by: 'w1' },
  'the same value through a part': { does: `${BYTES} const b = a.subarray(1); ${w(1, 'a[1] = 5')} ${w(2, 'b[0] = 5')}`, read: 'a[1]', by: 'w2' },
  'bytes of which another array shows two, and a name': { does: `${BYTES} const b = new Uint16Array(a.buffer); ${w(1, 'b[0] = 5')} a.tag = 1;`, read: 'b[0]', by: 'w1' },
  'an entry far behind the others, once more, and then a push': { does: `const a = []; ${w(1, 'a[200] = 5')} ${w(2, 'a[200] = 5')} a.push(1);`, read: 'a[200]', by: 'w2' },
  'the same value through the first array': { does: `${BYTES} const b = a.subarray(1); ${w(1, 'b[0] = 5')} ${w(2, 'a[1] = 5')}`, read: 'b[0]', by: 'w2' },
  'an object that became a number': { does: `const o = {}; ${w(1, 'o.a = 2')} Number(o);`, read: 'o.a', by: 'w1' },
  'the prototype of a new object': { does: `const o = {}; ${w(1, 'o.a = 2')} Object.create(o);`, read: 'o.a', by: 'w1' },
  'eval code without `with`': { does: `const o = {}; ${w(1, 'o.a = 1')} eval('var q = 2; q = 3');`, read: 'o.a', by: 'w1' },
  'a bound function of the script': { does: `const o = {}; ${w(1, 'o.a = 1')} const g = (function () { return 1; }).bind(null); g(); [1].forEach(g);`, read: 'o.a', by: 'w1' },
}; // prettier-ignore
// Where somebody else is named easily, and where the value alone would not tell
const TRUE = {
  'the lastIndex of a pattern that was tested': { does: `const p = /x/g; ${w(1, 'p.lastIndex = 0')} ${w(2, "p.test('axb')")}`, read: 'p.lastIndex', by: 'w2' },
  'what was taken out of a list that something changed': { does: `const a = []; function w1() { a[0] = 1; a[1] = 2; } w1(); ${w(2, 'Reflect.set(a, 1, 2)')} a.length; const b = a.splice(0, 2);`, read: 'b[1]', by: 'w2' },
  'entries that a function of the language gets one by one': { does: `const o = {}; ${w(1, 'o.a = 5')} ${w(2, "const all = [o, 'a', 5]; Reflect.set(...all)")}`, read: 'o.a', by: 'w2' },
  'a write behind a getter': { does: `const o = {}; ${w(2, 'Object.assign(o, { get b() { w1(); return 1; }, a: 5 })')} function w1() { o.a = 5; }`, read: 'o.a', by: 'w2' },
  'a getter of a literal': { does: `const o = { get a() { return 4; } };`, read: 'o.a', by: 'uncertain' },
  'an entry without a value that was cut off': { does: `const a = [1]; ${w(1, 'a[1] = undefined')} ${w(3, 'a.length = 1; a.length = 3')}`, read: 'a[1]', by: 'w3' },
  'sorted, and frozen afterwards': { does: `const a = []; ${w(1, 'a[0] = 2; a[1] = 1')} a.sort(); Object.freeze(a); ${w(2, 'a[0] = 1')}`, read: 'a[0]', by: 'w1' },
  'the same value through a Proxy': { does: `const o = {}, { proxy: p } = Proxy.revocable(o, {}); ${w(1, 'o.a = 1')} ${w(2, 'p.a = 1')}`, read: 'o.a', by: 'w2' },
  'the same value behind a Proxy': { does: `const o = {}, { proxy: p } = Proxy.revocable(o, {}); ${w(1, 'p.a = 1')} ${w(2, 'o.a = 1')}`, read: 'p.a', by: 'w2' },
  'a function of the language without an object': { does: `const o = {}, { assign } = Object; ${w(1, 'o.a = 5')} ${w(2, 'assign(o, { a: 5 }, {})')}`, read: 'o.a', by: 'w2' },
  'sort that ends with an error': { does: `const a = []; ${w(1, 'a[0] = 2; a[1] = 1')} function w2() { a.sort(() => { throw 1; }); } try { w2(); } catch {}`, read: 'a[0]', by: 'w1' },
  'eval code that writes a variable of the page': { does: `${w(1, 'globalThis.zz = 2')} ${w(2, "eval('zz = 2')")}`, read: 'globalThis.zz', by: 'w2' },
  'a part that begins at an unknown place': { does: `${BYTES} ${w(1, 'a[1] = 5')} const b = a.subarray(-3);`, read: 'b[0]', by: 'w1' },
  'a name of a part': { does: `${BYTES} const b = a.subarray(1); ${w(1, 'b.x = 5')} ${w(2, 'a.x = 5')}`, read: 'b.x', by: 'w1' },
  'two buffers that are one': { does: `${BYTES} const b = a.subarray(1), c = new Uint8Array(Reflect.get(a, 'buffer')); ${w(1, 'a[1] = 5')} ${w(2, 'c[1] = 5')} a.buffer;`, read: 'a[1]', by: 'w2' },
  'an object as a name in a prototype': { does: `const p = {}, o = Object.create(p), k = { toString: () => 'a' }; ${w(1, 'p[k] = 1')}`, read: 'o.a', by: 'w1' },
  'an object as a name of what is deleted': { does: `const p = { a: 4 }, o = Object.create(p), k = { toString: () => 'a' }; ${w(1, 'o.a = 4')} ${w(2, 'delete o[k]')}`, read: 'o.a', by: 'nobody' },
  'a hole that shift fills from the prototype': { does: `const a = [1, , 3]; ${w(1, 'Array.prototype[1] = 7')} a.shift();`, read: 'a[0]', by: 'w1' },
}; // prettier-ignore
/** What is said of the last read in `inside`: 'right', 'uncertain' or who else is named, null if it reads no field */
async function saysOf(name, { does, read, by, inside = 'read' }) {
  const isPlain = inside === 'read' && !/function read|const read/.test(does);
  const end = isPlain ? `function read() { return ${read}; } return read();` : `return ${read};`;
  const { records } = (await run(`(function () { ${does} ${end} })()`, true, null, ['--steps'])).recording;
  const codes = codesOf(records);
  const last = new Judge(records).reads.findLast(({ code }) => codes.get(code).name === inside);
  if (!last) return null;
  // Nothing else is asked, so all that is kept is what this answer needs.
  const [[, , , answer]] = inRust(records, [askedOf(last)]);
  const { code, isCertain } = answer ?? {};
  if (isCertain === undefined) return 'no answer';
  const named = code === null ? 'nobody' : codes.get(code).name;
  if (!isCertain) return 'uncertain';
  return named === by ? 'right' : `named ${named}`;
}
test('no trap makes it name a wrong writer', { skip }, async () => {
  const [wrong, others] = [[], []];
  for (const [name, trap] of Object.entries({ ...TRAPS, ...TRUE })) {
    const says = await saysOf(name, trap);
    if (says === null) others.push(name);
    else if (says !== 'right' && (trap.sure || says !== 'uncertain')) wrong.push(`${name}: ${says}`);
  }
  assert.deepEqual(wrong, []);
  // Variables, and names that no question has
  assert.deepEqual(others, [
    'read by an object as a name',
    'two symbols',
    'two private names',
    'a variable',
    'a variable that eval code writes',
    'a parameter behind arguments',
  ]);
});
test('a value that was not read there has no answer', { skip }, async () => {
  const { records } = (await run("const o = { a: 5 }; o.b = '5'; o.a; o.b;", true, null, ['--steps'])).recording;
  const [five, text] = new Judge(records).reads.map(askedOf);
  const others = [null, '5', { u: 0 }, { x: 0 }, { object: five[0] }, { cut: five[0] }, 6];
  const asked = [...others.map((v) => [...five.slice(0, 4), v]), five, [...text.slice(0, 4), 5], text];
  const found = inRust(records, asked).map(([, , , answer]) => answer?.isCertain ?? null);
  assert.deepEqual(found, [...others.map(() => null), true, null, true]);
});
test('what is certain now', { skip }, async () => {
  for (const [name, trap] of Object.entries(MORE)) assert.equal(await saysOf(name, trap), 'right', name);
});

// Programs in which the judge knows who wrote what each read gave: how many were asked about, and how many are certain
async function held(name, script, wanted) {
  const [records] = await traceOf(script);
  const judge = new Judge(records);
  const answers = (wanted === 'every read' ? inRust(records, judge.reads.map(askedOf)) : inRust(records)) ?? [];
  const asked = answers.map(([object, key, , answer, from, to, v]) => ({
    ...{ object, key, answer, from, to: to ?? Infinity, v },
    about: JSON.stringify(answer),
  }));
  const { wrong, lost } = judge.hold(asked);
  assert.deepEqual([wrong, lost], [[], []], name);
  return [asked.length, asked.filter(({ answer }) => answer?.isCertain).length];
}
// How much of what is asked in these programs has a certain answer
async function certainIn(programs, wanted) {
  let [asked, certain] = [0, 0];
  for (const [name, script] of programs) {
    const [all, sure] = await held(name, script, wanted);
    [asked, certain] = [asked + all, certain + sure];
  }
  return certain / asked;
}
const lists = `
  const list = [];
  const table = { a: 1 };
  let sum = 0;
  function put(object, key, v) { object[key] = v; }
  function get(object, key) { return object[key]; }
  for (let i = 0; i < 40; i++) {
    put(list, i % 7, i * 3);
    put(table, 'k' + (i % 5), get(list, i % 7) ^ i);
    if (i % 9 === 0) list.push(i);
    if (i % 11 === 0) list.reverse();
    if (i % 13 === 5) sum += list.pop() + list.length;
    if (i === 30) list.length = 2;
    sum = (sum + get(table, 'k' + (i % 3)) + (get(list, i % 6) ?? 0)) | 0;
  }
  sum;`;
const named = (name) => {
  const { script, seen } = caseNamed(name).load();
  return script(seen);
};
const CASES = ['functions/closures', 'functions/direct', 'functions/captured', 'chosen/subroutine', 'chosen/function'];
const PROGRAMS = {
  lists,
  ...Object.fromEntries(Object.entries(yes).map(([name, script]) => [name, script([9, 14, 3, 27])])),
  ...Object.fromEntries(
    ['registers', 'closures'].map((name) => [name, functionVms[name].source(functionVms[name].seen)]),
  ),
};
const handlers = Array.from({ length: COUNT }, (_, n) => [`handlers ${SEED + n}`, handlersOf(SEED + n)]);

// Where something could have written the same value once more it says so, and with others that is more or less often.
test('every read of a field', { skip }, async (t) => {
  const share = await certainIn([...Object.entries(PROGRAMS), ...handlers], 'every read');
  t.diagnostic(`${share} are certain`);
  assert.ok(share > 0.5, `only ${share} are certain`);
});
test('the questions of VMs', { skip }, async (t) => {
  const all = (NAMED ?? CASES).map((name) => [name, named(name)]);
  const more = NAMED ? [] : [...Object.entries(PROGRAMS), ...handlers];
  const share = await certainIn([...all, ...more], 'of the VM');
  t.diagnostic(`${share} are certain`);
  assert.ok(NAMED || share > 0.4, `only ${share} are certain`);
});
