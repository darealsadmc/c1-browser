// Every bytecode of V8 must be known to src/shadow.js or to src/bytecodes.js. One that is not would turn what it gives
// into a constant.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { INTRINSICS, OUTPUTS, ruled, ruleOf } from '../src/bytecodes.js';
import { Shadow, stepsOf } from '../src/shadow.js';
import { pieceOf, Program } from '../src/step-check.js';
import { follow } from '../src/taint.js';
import { KNOWN_LISTS, buildOf, doubtOf, hashOf } from '../src/trace-build.js';
import { run, skip as noHook } from './hook.js';

const HEADER = process.env.C1_V8_BYTECODES ?? 'C:/src/c1/src/v8/src/interpreter/bytecodes.h';
const INTRINSIC = HEADER.replace(/bytecodes\.h$/, 'interpreter-intrinsics.h');
const skip = fs.existsSync(HEADER) ? false : 'no source of V8 here';
// These only make the operands of the next one wider, or belong to V8's own debugger, or are never run.
const APART = /^(Wide|ExtraWide|DebugBreak\w*)$/;

// Name -> what it does with the accumulator, and its operand types in order.
function listOf(header) {
  const text = header
    .replace(/\/\*.*?\*\//gs, '')
    .replaceAll('\\\n', ' ')
    .replaceAll('\\\r\n', ' ');
  const all = text.matchAll(/\bV(?:_TSA)?\((\w+),\s*ImplicitRegisterUse::k(\w+)((?:\s*,\s*OperandType::\w+)*)\s*\)/g);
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

test('the functions behind InvokeIntrinsic have the numbers that V8 gives them', { skip }, () => {
  const names = [...fs.readFileSync(INTRINSIC, 'utf8').matchAll(/^\s+V\((\w+),/gm)].map(([, name]) => name);
  assert.deepEqual(INTRINSICS, names);
});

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

// An instruction with these operand types, and the registers that V8 says it reads and writes. Registers are far apart.
function instructionOf(name, types) {
  const [reads, writes] = [[], []];
  const count = 3;
  const operands = [...types.matchAll(/OperandType::k(\w+)/g)].map(([, type], n) => {
    const first = 10 * (n + 1);
    if (type === 'RegCount') return count;
    if (!type.startsWith('Reg')) return n + 1;
    const long = { List: count, Pair: 2, Triple: 3 }[/List|Pair|Triple/.exec(type)?.[0]] ?? 1;
    const all = Array.from({ length: long }, (_, k) => `r${first + k}`);
    if (!type.startsWith('RegOut')) reads.push(...all);
    if (/Out/.test(type)) writes.push(...all);
    return `r${first}`;
  });
  return { i: { offset: 0, name, operands, next: 9 }, reads, writes };
}
test('the quick check reads and writes the registers and the accumulator that V8 says', { skip }, () => {
  const list = listOf(fs.readFileSync(HEADER, 'utf8'));
  const wrong = [];
  for (const [name, { use, types }] of list) {
    if (APART.test(name)) continue;
    const { i, reads, writes } = instructionOf(name, types);
    const short = /^Star(\d+)$/.exec(name);
    if (short) writes.push(`r${short[1]}`);
    const program = new Program({ at: new Map([[0, i]]), heads: new Set(), number: 1, constants: [] });
    const uses = program.uses(0);
    const named = (slots) => [...new Set(slots.map((slot) => program.names[slot]))].sort().join();
    const [mine, right] = [
      [named(uses.reads), named(uses.writes)],
      [reads.sort().join(), writes.sort().join()],
    ];
    if (String(mine) !== String(right)) wrong.push(`${name}: registers ${mine.join(' > ')}, V8 ${right.join(' > ')}`);
    const [first] = pieceOf(program, 0).text.split('\n').slice(1);
    const isChanged = !!(program.flags[0] & 1) || /\ba = /.test(first);
    if (isChanged !== /Write(?!Short)|Clobber/.test(use))
      wrong.push(`${name}: accumulator changed ${isChanged}, V8 ${use}`);
  }
  assert.deepEqual(wrong, []);
});

test('a field of a literal keeps what it was made of', { skip: noHook }, async () => {
  const { recording } = await run(`Symbol.for({ a: Date.now() }.a);`, true, undefined, ['--steps']);
  const { handed } = follow(recording.records);
  assert.deepEqual([...handed[0].pieces[0].from], [['Date.now', 'value']]);
});

test('comparing with an object or a BigInt keeps what it was made of', { skip: noHook }, async () => {
  const source = `let n = 0, list = [], big = BigInt(list.length + 5), long = 'a'.repeat(2000);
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

const buildRecord = (more) => [
  {
    kind: 'Build',
    fields: { value: JSON.stringify({ v8: '15.9.1', bytecodes: '0', flags: '0', runs: 'ignition', ...more }) },
  },
];

test('the list of this V8 is one that the reader knows', { skip }, () => {
  const hash = hashOf(listOf(fs.readFileSync(HEADER, 'utf8')));
  assert.ok(
    KNOWN_LISTS.has(hash),
    `the list has the hash ${hash}: compare it with ours, then add it to src/trace-build.js`,
  );
});

test('a trace names the V8 that wrote it, with the hash of its own list', { skip: skip || noHook }, async () => {
  const { recording } = await run('1 + 1', true, null, ['--steps']);
  const build = buildOf(recording.records);
  assert.equal(build.bytecodes, hashOf(listOf(fs.readFileSync(HEADER, 'utf8'))));
  assert.match(build.v8, /^\d+\.\d+\.\d+/);
  assert.equal(build.runs, 'ignition');
  assert.equal(doubtOf(build), undefined);
});

test('a trace of a V8 with other bytecodes says that the results can be wrong', () => {
  assert.match(doubtOf(buildOf(buildRecord({ bytecodes: 'ffffffff' }))), /V8 15\.9\.1, whose bytecodes are other ones/);
  assert.equal(doubtOf(buildOf(buildRecord({ runs: 'liftoff' }))), undefined);
  assert.equal(doubtOf(buildOf([])), undefined); // Written before traces named their build
});
