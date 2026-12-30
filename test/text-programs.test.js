// The same program as a list of numbers and as a text, however long the text is and however its letters are read.
import assert from 'node:assert/strict';
import test from 'node:test';
import { compile } from '../bench/compile.js';
import { decompile } from '../src/decompile.js';
import { explain } from '../src/explain.js';
import { lift } from '../src/lift.js';
import { traceOf } from '../src/step-traces.js';
import { TracedVm } from '../src/traced-vm.js';
import { skip } from './hook.js';

const SOURCE = `function f(a) {
  let x = 1;
  for (let i = 0; i < 9; i++) { x = (x * 3 + a) | 0; if (x > 5000) x = x - 77; }
  return x;
}`;
const { program, source } = compile(SOURCE, { inText: true });
const script = source([5]);
const lettersOf = (codes) => codes.map((c) => String.fromCharCode(c)).join('');
// What never runs follows behind the program.
const withLength = (size) =>
  Array.from({ length: Math.max(size, program.length) }, (_, n) => program[n % program.length]);
const quoted = JSON.stringify;
const asIs = (codes) => quoted(lettersOf(codes));
const TABLE = `const T = ${quoted(lettersOf(Array.from({ length: 128 }, (_, n) => n)))};`;

// How the interpreter reads one unit, what it is given, and what stands before it.
const READERS = {
  list: [(at) => `C[${at}]`, quoted],
  charCodeAt: [(at) => `C.charCodeAt(${at})`, asIs],
  codePointAt: [(at) => `C.codePointAt(${at})`, asIs],
  'a letter by its index': [(at) => `C[${at}].charCodeAt(0)`, asIs],
  charAt: [(at) => `C.charAt(${at}).charCodeAt(0)`, asIs],
  at: [(at) => `C.at(${at}).charCodeAt(0)`, asIs],
  slice: [(at) => `C.slice(${at}, ${at} + 1).charCodeAt(0)`, asIs],
  substr: [(at) => `C.substr(${at}, 1).charCodeAt(0)`, asIs],
  'an alphabet': [(at) => `T.indexOf(C.charAt(${at}))`, asIs, TABLE],
  'a list decoded first': [(at) => `C[${at}]`, (codes) => `${asIs(codes)}.split('').map((c) => c.charCodeAt(0))`],
  'a text made while it runs': [
    (at) => `C.charCodeAt(${at})`,
    (codes) => `${asIs(codes.toReversed())}.split('').reverse().join('')`,
  ],
  'a text in an object': [(at) => `C.charCodeAt(${at})`, (codes) => `({ code: ${asIs(codes)} }).code`],
};
function scriptOf(reader, size) {
  const [read, given, before = ''] = READERS[reader];
  const called = script.replace(/vm\("(?:[^"\\]|\\.)*"/, () => `vm(${given(withLength(size))}`);
  return before + called.replace(/C\.charCodeAt\(([^()]*)\)/g, (_, at) => read(at));
}
async function codeOf(reader, size) {
  const [records] = await traceOf(scriptOf(reader, size));
  const lifted = lift(records);
  assert.ok(lifted, `${reader}, ${size}: no VM was found`);
  const explained = explain(lifted);
  assert.equal(explained.score.stepsExplained, lifted.steps.length, `${reader}, ${size}`);
  return { code: decompile(lifted, explained).code, lifted };
}

test('a program in a text is read like one in a list, at every length', { skip }, async () => {
  const { code } = await codeOf('list', 500);
  assert.match(code, /while/);
  for (const size of [500, 5000, 200_000]) {
    for (const reader of ['charCodeAt', 'a text made while it runs', 'a text in an object'])
      assert.equal((await codeOf(reader, size)).code, code, `${reader}, ${size}`);
  }
  // The steps of the decoding are most of the trace.
  assert.equal((await codeOf('a list decoded first', 5000)).code, code);
});

test('every way to read a letter is the same', { skip }, async () => {
  const others = Object.keys(READERS).filter((reader) => !/list|a text/.test(reader));
  for (const size of [500, 5000]) {
    const { code } = await codeOf('list', size);
    for (const reader of others) assert.equal((await codeOf(reader, size)).code, code, `${reader}, ${size}`);
  }
});

test('whether the whole text is known', { skip }, async () => {
  const inScript = await codeOf('charCodeAt', 5000);
  assert.equal(inScript.lifted.runs[0].memory.length, 5000);
  const made = await codeOf('a text made while it runs', 5000);
  const { memory } = made.lifted.runs[0];
  assert.deepEqual([memory.what, memory.length], ['text', 5000]);
});

test('a long text that was read again and again is named when no VM is found', { skip }, async () => {
  const text = 'abcdefghij'.repeat(300);
  const [records] = await traceOf(
    `let n = 0; const t = ${quoted(text)}; for (let i = 0; i < 900; i++) n += t.charCodeAt(i); n`,
  );
  assert.throws(() => new TracedVm(records, 1), /text of 3000 characters.*read 900 times/s);
});
