// The Rust core gives the same index of a trace as src/step-check.js, in every number, or refuses what that refuses.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { caseNamed } from '../bench/benchmark/cases.js';
import { stepsOf } from '../src/shadow.js';
import { traceOf } from '../src/step-traces.js';
import { skip as noCore } from './built-core.js';
import { fromJavaScript, indexOf } from './core.js';
import { run, skip as noHook } from './hook.js';
import { MIXED } from './mixed-program.js';

const skip = noCore || noHook;
// The test program does not write down the source, as a recording of the browser does.
async function allValuesOf(source) {
  const { records } = (await run(source, true, null, ['--steps=all'])).recording;
  return [...records, { kind: 'ScriptCompiled', fields: { source } }];
}
const fromCore = (...given) => {
  const { unknown, ...index } = indexOf(...given).index;
  return { unknown, index };
};

for (const name of ['plain/fnv1a', 'functions/stack', 'merged/sort', 'hard/3', 'random-8/1', 'virtualizer/fnv'])
  test(`the core gives the same index: ${name}`, { skip }, async () => {
    const { script, seen } = caseNamed(name);
    for (const records of [(await traceOf(script(seen)))[0], await allValuesOf(script(seen))]) {
      const { unknown, index } = fromCore(records);
      assert.equal(unknown, 0);
      assert.deepEqual(index, fromJavaScript(records));
    }
  });

test('the core compares every kind of value', { skip }, async () => {
  const records = await allValuesOf(MIXED);
  const { index } = fromCore(records);
  assert.ok(index.compared > 1000 && index.odd === 0);
  assert.deepEqual(index, fromJavaScript(records));
});

// A V8 test program before build 53 writes a BigInt as something it does not know. That is read as well.
test('the core steps over a BigInt, in the code and on the way', { skip }, async () => {
  const program = `const f = (x) => { let n = -x * 0x1234567890abcdef1234567890abcdefn, k = 0;
    for (; n < -1n; n >>= 1n) k += 2; return [k, n, x << 70n]; }; f(5n); f(BigInt(77));`;
  const records = await allValuesOf(program);
  const { unknown, index } = fromCore(records);
  assert.equal(unknown, 0);
  assert.ok(index.compared > 100 && index.odd === 0, `${index.compared} compared, ${index.odd} odd`);
  assert.deepEqual(index, fromJavaScript(records));
});

test('the core knows long texts that stand in the script only', { skip }, async () => {
  const [one, other] = ['a', 'b'].map((letter) => 'x'.repeat(1500) + letter);
  const read = (literals) => `var o = { ${literals} }, n = 0; for (var k in o) n += o[k].charCodeAt(1500); n`;
  const records = await allValuesOf(read(`p: "${one}"`));
  assert.equal(fromCore(records).unknown, 0);
  assert.deepEqual(fromCore(records).index, fromJavaScript(records));
  // Both begin alike and are equally long, so nobody knows which one it was.
  const two = await allValuesOf(read(`p: "${one}", q: "${other}"`));
  assert.ok(fromCore(two).unknown > 0);
  assert.deepEqual(fromCore(two).index, fromJavaScript(two));
});

// Numbers that look random and are the same each time.
const dice = (seed) => (most) => {
  seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
  return Math.floor((seed / 2 ** 32) * most);
};
const DAMAGE = {
  'the end is gone': (bytes, at) => bytes.subarray(0, at),
  'a piece is gone': (bytes, at, die) => Buffer.concat([bytes.subarray(0, at), bytes.subarray(at + 1 + die(400))]),
  'a piece is there twice': (bytes, at, die) => Buffer.concat([bytes.subarray(0, at), bytes.subarray(at - die(at))]),
  'bytes are others': (bytes, at, die) => {
    const other = Buffer.from(bytes);
    for (const n of [at, die(bytes.length), die(bytes.length)]) other[n] = die(256);
    return other;
  },
};
const answerOf = (read) => {
  try {
    return { index: read() };
  } catch (error) {
    if (error.stderr) assert.equal(error.status, 1, 'refused with a reason, and not broken down'); // From the core
    return { why: String(error.stderr ?? error.message) };
  }
};
for (const [what, damaged] of Object.entries(DAMAGE))
  test(`the core and the JavaScript read a damaged trace the same way: ${what}`, { skip }, async () => {
    const records = await allValuesOf(MIXED);
    const whole = stepsOf(records);
    const die = dice(what.length);
    let holes = 0;
    for (let n = 0; n < 12; n++) {
      const bytes = damaged(whole, die(whole.length), die);
      for (const goesOn of [false, true]) {
        const core = answerOf(() => fromCore(records, bytes, { goesOn }).index);
        const mine = answerOf(() => fromJavaScript(records, bytes, { goesOn, generates: false }));
        assert.deepEqual(core.index, mine.index, `round ${n}: ${core.why} against ${mine.why}`);
        assert.equal(!core.why, !mine.why);
        holes += core.index?.holes.length ?? 0;
      }
    }
    assert.ok(holes > 0);
  });

test('a function without its bytecodes is a hole', { skip }, async () => {
  const records = await allValuesOf(MIXED);
  const last = records.findLast((r) => r.kind === 'FunctionCode');
  const without = records.filter((r) => r !== last);
  assert.throws(() => indexOf(without), /without its bytecodes/);
  const { index } = fromCore(without, stepsOf(without), { goesOn: true });
  assert.ok(index.holes.length > 0 && index.steps > 0);
  assert.deepEqual(index, fromJavaScript(without, stepsOf(without), { goesOn: true, generates: false }));
});

test('the core says that a trace ends too early and does not fail otherwise', { skip }, async () => {
  const { script, seen } = caseNamed('plain/fnv1a');
  const [records] = await traceOf(script(seen));
  assert.throws(() => indexOf(records, Buffer.of(128)), /the trace ends inside of a number/);
  assert.throws(() => indexOf(records, Buffer.of(0)), /A step outside any function/);
});
