// Every bytecode of V8 must be known to src/shadow.js or to src/bytecodes.js. One that is not would turn what it gives
// into a constant.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { OUTPUTS, ruled, ruleOf } from '../src/bytecodes.js';
import { Shadow, stepsOf } from '../src/shadow.js';
import { follow } from '../src/taint.js';
import { run, skip as noHook } from './hook.js';

const HEADER = process.env.C1_V8_BYTECODES ?? 'C:/src/c1/src/v8/src/interpreter/bytecodes.h';
const skip = fs.existsSync(HEADER) ? false : 'no source of V8 here';
// These only make the operands of the next one wider, or belong to V8's own debugger, or are never run.
const APART = /^(Wide|ExtraWide|DebugBreak\w*)$/;

// Name -> what it does with the accumulator, and its operand types in order.
function listOf(header) {
  const text = header
    .replace(/\/\*.*?\*\//gs, '')
    .replaceAll('\\\n', ' ')
    .replaceAll('\\\r\n', ' ');
  const all = text.matchAll(/\bV(?:_TSA)?\((\w+),\s*ImplicitRegisterUse::k(\w+)((?:,\s*OperandType::\w+)*)\s*\)/g);
  return new Map([...all].map(([, name, use, types]) => [name, { use, types }]));
}
// The names that have a formula in src/shadow.js.
function formulas(source) {
  const names = new Set([...source.matchAll(/case '([A-Z]\w+)':/g)].map((m) => m[1]));
  const two = /const TWO = \{(.*?)\n\};/s.exec(source)[1];
  const operators = [...two.matchAll(/^ {2}(\w+):/gm)].map((m) => m[1]);
  const asked = [.../const QUESTIONS = \{(.*?)\n\};/s.exec(source)[1].matchAll(/^ {2}(\w+):/gm)].map((m) => m[1]);
  for (const name of operators) names.add(name).add(`${name}Smi`);
  for (const name of asked) names.add(`JumpIf${name}`).add(`JumpIf${name}Constant`);
  return names;
}
const isFormula = (names, name) =>
  names.has(name) ||
  /^Star\d+$/.test(name) ||
  /^(Lda(Immutable)?|Sta)(Current)?ContextSlot(NoCell)?$/.test(name) ||
  /^Construct(WithSpread)?$/.test(name) ||
  /^Create(Empty)?(Array|Object)Literal$/.test(name);

test('every bytecode of V8 is known', { skip }, () => {
  const list = listOf(fs.readFileSync(HEADER, 'utf8'));
  assert.ok(list.size > 180, `only ${list.size} bytecodes were read from ${HEADER}`);
  const names = formulas(fs.readFileSync(new URL('../src/shadow.js', import.meta.url), 'utf8'));
  const missing = [...list.keys()].filter((n) => !APART.test(n) && !isFormula(names, n) && !ruleOf(n));
  assert.deepEqual(missing, [], 'add them to src/shadow.js or src/bytecodes.js');
  assert.deepEqual(
    ruled().filter((n) => !list.has(n)),
    [],
    'V8 has these no more',
  );
  assert.deepEqual(
    ruled().filter((n) => isFormula(names, n)),
    [],
    'known twice',
  );
  const kept = ruled().filter((n) => ruleOf(n) === 'nothing');
  assert.deepEqual(
    kept.filter((n) => /Write|Clobber/.test(list.get(n).use)),
    [],
    'they change the accumulator',
  );
  // A register that V8 writes, and that is not told so, would keep the value it had before.
  const writes = [...list].filter(([n, { types }]) => /Out/.test(types) && !names.has(n));
  assert.deepEqual(writes.map(([n]) => n).sort(), Object.keys(OUTPUTS).sort());
});

test('a field of a literal keeps what it was made of', { skip: noHook }, async () => {
  const { recording } = await run(`Symbol.for({ a: Date.now() }.a);`, true, undefined, ['--steps']);
  const { handed } = follow(recording.records);
  assert.deepEqual([...handed[0].pieces[0].from], [['Date.now', 'value']]);
});

test('comparing with an object or a BigInt keeps what it was made of', { skip: noHook }, async () => {
  const source = `let n = 0, big = 5n, list = [], long = 'a'.repeat(2000);
    if (list == '') n++;
    if (big == 5) n++;
    if (big === 5n) n++;
    if (big === 6n) n += 10;
    if (null == list) n += 10;
    if (long + 'b' == long + 'c') n += 10;
    if (long + 'b' === long + 'b') n++;
    result = n;`;
  const { recording, result } = await run(source, true, undefined, ['--steps']);
  const asked = [];
  const shadow = new Shadow(recording.records, { branch: ({ op, v }) => asked.push([op, v]) });
  shadow.run(stepsOf(recording.records));
  assert.equal(result, '4');
  assert.deepEqual([shadow.odd, [...shadow.unhandled]], [0, []]);
  assert.deepEqual(
    asked.map(([op]) => op),
    ['==', '==', '===', '===', '==', '==', '==='],
  );
});
