// Who put a value into an object: core/src/walk/who_put.rs beside src/links.js, which answers the same for every read
// of a trace. `C1_SEED` and `C1_COUNT` choose other random programs, `C1_CASES` other VMs of the benchmark, with commas
// between their names.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { programOf, skip } from './core.js';
import { run } from './hook.js';
import { heldCertain } from './link-judge.js';
import { TRAPS } from './link-traps.js';
import { scripts } from './random-lifts.js';
import { handlersOf } from './walk-programs.js';
import { caseNamed } from '../bench/benchmark/cases.js';
import { wholeQuestion } from '../src/core.js';
import { Links, MAYBE, NOBODY } from '../src/links.js';
import { findDispatch, lift } from '../src/lift.js';
import { codesOf, OTHER, Ref, stepsOf } from '../src/shadow.js';
import { traceOf } from '../src/step-traces.js';
import { WhoPut } from '../src/who-put.js';

const [COUNT, SEED] = [Number(process.env.C1_COUNT ?? 12), Number(process.env.C1_SEED ?? 1)];
const NAMED = process.env.C1_CASES?.split(',');

/** What Rust says to these questions, or to those of the VM in the trace: [[object, name, step, answer]] */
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
function written(v) {
  if (v instanceof Ref) return v.what === 'text' ? { cut: v.id } : { object: v.id };
  if (v === undefined) return { u: 0 };
  if (v === OTHER || typeof v === 'symbol' || typeof v === 'bigint') return { x: 0 };
  return typeof v === 'number' ? { n: Object.is(v, -0) ? '-0' : String(v) } : v;
}
/** Every read of a field with a name: [{ asked, mine, reader }], what src/links.js says of it and who read it */
function readsOf(records) {
  const reads = [];
  let reader;
  const links = new Links(records, undefined, {
    generates: false, // So that the number of steps is right while the bytecodes run
    wants: (_, key) => typeof key === 'string' || typeof key === 'number',
    told({ id }, key, { v, writer, kind, why }) {
      const { steps } = links.check;
      const mine = { writer, isCertain: kind !== MAYBE, ...(why && { why: why.trim() }) };
      reads.push({ asked: [id, String(key), steps, steps, written(v)], v, mine, reader });
    },
  });
  const { eyes } = links.check;
  const { gave } = eyes;
  eyes.gave = (v, f) => {
    reader = f.program.code.number;
    gave(v, f);
  };
  links.run();
  return reads.map(({ mine: { writer, ...mine }, ...read }) => {
    const code = writer === NOBODY ? null : links.check.codeOf(writer).number;
    return { ...read, mine: { code, ...mine } };
  });
}
/** How many answers are the same, and the others: { same, more, less, wrong }. `more`: only Rust is certain. */
function compared(reads, answers) {
  const found = { same: 0, more: [], less: [], wrong: [], reason: [] };
  reads.forEach(({ asked, mine }, n) => {
    const [, , , other] = answers[n];
    const about = `${asked.slice(0, 2).join('.')} at ${asked[2]}: ${JSON.stringify(mine)}, in Rust ${JSON.stringify(other)}`;
    if (other && mine.isCertain === other.isCertain && mine.code === other.code && mine.why === other.why) found.same++;
    else if (!other || (mine.isCertain && other.isCertain)) found.wrong.push(about);
    else if (other.isCertain) found.more.push(about);
    else if (mine.isCertain) found.less.push(about);
    else found.reason.push(about);
  });
  return found;
}

const BYTES = 'const a = new Uint8Array([1, 2, 3, 4]);';
const w = (n, does) => `function w${n}() { ${does} } w${n}();`;
// What has to be certain. src/links.js does not know the first ones.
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
  'eval code without `with`': { does: `const o = {}; ${w(1, 'o.a = 1')} eval('var q = 2; q = 3');`, read: 'o.a', by: 'w1' },
  'a bound function of the script': { does: `const o = {}; ${w(1, 'o.a = 1')} const g = (function () { return 1; }).bind(null); g(); [1].forEach(g);`, read: 'o.a', by: 'w1' },
}; // prettier-ignore
// Where src/links.js can name somebody else, and where the value alone would not tell
const TRUE = {
  'what was taken out of a list that something changed': { does: `const a = []; function w1() { a[0] = 1; a[1] = 2; } w1(); ${w(2, 'Reflect.set(a, 1, 2)')} a.length; const b = a.splice(0, 2);`, read: 'b[1]', by: 'w2' },
  'entries that a function of the language gets one by one': { does: `const o = {}; ${w(1, 'o.a = 5')} ${w(2, "const all = [o, 'a', 5]; Reflect.set(...all)")}`, read: 'o.a', by: 'w2' },
  'a write behind a getter': { does: `const o = {}; ${w(2, 'Object.assign(o, { get b() { w1(); return 1; }, a: 5 })')} function w1() { o.a = 5; }`, read: 'o.a', by: 'w2' },
  'a getter of a literal': { does: `const o = { get a() { return 4; } };`, read: 'o.a', by: 'uncertain' },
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
  const reads = readsOf(records);
  const all = reads.map(({ asked }) => asked);
  if (process.env.C1_TELL) tell(name, compared(reads, inRust(records, all)));
  const last = reads.findLastIndex(({ reader }) => codes.get(reader).name === inside);
  if (last < 0) return null;
  // Nothing else is asked, so all that is kept is what this answer needs.
  const [[, , , answer]] = inRust(records, [reads[last].asked]);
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
  const [five, text] = readsOf(records).map(({ asked }) => asked);
  const others = [null, '5', { u: 0 }, { x: 0 }, { object: five[0] }, { cut: five[0] }, 6];
  const asked = [...others.map((v) => [...five.slice(0, 4), v]), five, [...text.slice(0, 4), 5], text];
  const found = inRust(records, asked).map(([, , , answer]) => answer?.isCertain ?? null);
  assert.deepEqual(found, [...others.map(() => null), true, null, true]);
});
test('what is certain now', { skip }, async () => {
  for (const [name, trap] of Object.entries(MORE)) assert.equal(await saysOf(name, trap), 'right', name);
});

// Every read of a field in programs of all kinds. What is certain is held against a walk that knows nothing of both.
async function everyRead(script, name) {
  const [records] = await traceOf(script);
  const reads = readsOf(records);
  const asked = reads.map((read) => read.asked);
  const answers = inRust(records, asked);
  const found = compared(reads, answers);
  if (process.env.C1_TELL) tell(name, found);
  assert.deepEqual([found.wrong, found.less], [[], []], name);
  const certain = reads.flatMap(({ asked: [id, key, step], v }, n) => {
    const { code, isCertain } = answers[n][3];
    return isCertain ? [{ cell: `${id}.${key}`, from: step, step, v, code }] : [];
  });
  assert.deepEqual(heldCertain(records, certain).different, [], name);
  return certain.length;
}
test('every read in handlers that change lists', { skip }, async () => {
  for (let n = SEED; n < SEED + COUNT; n++) assert.ok((await everyRead(handlersOf(n), `handlers ${n}`)) > 0);
});

// What the states of a VM leave open. src/who-put.js counts the steps in rows, so it can find a read that is one of
// the next step of the VM: those are `later`.
function isReadIn(reads, states, { cell, step, v }) {
  const from = step > 0 ? states.step(step - 1).at : 0;
  const to = step + 1 < states.length ? states.step(step + 1).at : Infinity;
  return reads.some(
    ({ asked: [id, key, at], v: found }) =>
      `${id}.${key}` === cell &&
      at >= from &&
      at <= to &&
      JSON.stringify(written(found)) === JSON.stringify(written(v)),
  );
}
async function questionsOf(script, name) {
  const [records] = await traceOf(script);
  const dispatch = findDispatch(records);
  const lifted = dispatch && lift(records, { dispatch });
  if (!lifted?.steps.length) return 0;
  const who = new WhoPut(records, lifted.states);
  // A step can have found several values in a place. Of two that are the same src/who-put.js only tells the first.
  const answers = Map.groupBy(inRust(records), ([object, key, step]) => `${object}.${key} ${step}`);
  const seen = new Set();
  const found = { same: 0, more: [], less: [], wrong: [], reason: [], lost: [], later: [] };
  const reads = readsOf(records);
  for (const { cell, step, v } of who.questions) {
    const [, , , other] = answers.get(`${cell} ${step}`).shift();
    const question = JSON.stringify([cell, step, written(v)]);
    if (seen.has(question)) continue;
    seen.add(question);
    const mine = who.of(cell, step, v);
    const about = `${cell} at ${step}: ${JSON.stringify(mine && { ...mine, code: mine.code?.number ?? null })}, in Rust ${JSON.stringify(other)}`;
    const isSame = mine && other && (mine.code?.number ?? null) === other.code;
    if (mine ? isSame && mine.isCertain === other.isCertain : !other) found.same++;
    else if (!other) (isReadIn(reads, lifted.states, { cell, step, v }) ? found.lost : found.later).push(about);
    else if (!mine || (other.isCertain && !mine.isCertain)) found.more.push(about);
    else if (!mine.isCertain) found.reason.push(about);
    else (other.isCertain ? found.wrong : found.less).push(about);
  }
  if (process.env.C1_TELL) tell(name, found);
  assert.deepEqual([found.wrong, found.less, found.lost], [[], [], []], name);
  return found.same;
}
test('the questions of random programs', { skip }, async () => {
  let count = 0;
  for (const [, name, script] of scripts()) if (script) count += await questionsOf(script, name);
  for (let n = SEED; n < SEED + COUNT; n++) count += await questionsOf(handlersOf(n), `handlers ${n}`);
  assert.ok(count > 0);
});
const CASES = ['functions/closures', 'functions/direct', 'functions/captured', 'chosen/subroutine', 'chosen/function'];
for (const name of NAMED ?? CASES)
  test(`the questions of the VM ${name}`, { skip }, async () => {
    const { script, seen } = caseNamed(name).load();
    await questionsOf(script(seen), name);
  });
function tell(name, { same, ...others }) {
  console.log(`${name}: ${same} the same`);
  for (const [what, all] of Object.entries(others)) for (const one of all.slice(0, 6)) console.log(`  ${what} ${one}`);
}
