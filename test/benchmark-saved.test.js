// The regression check for recordings whose right answers nobody knows: what the analysis says is held against what it
// said before.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { changesSince, numbersOf } from '../bench/benchmark/numbers.js';
import { heldAgainst, namesOf, readSaved } from '../bench/benchmark/saved.js';
import { valuesOf } from '../bench/benchmark/says.js';
import { compile } from '../bench/compile.js';
import { traceOf } from '../src/step-traces.js';
import { skip } from './hook.js';
import { LOOP, folderOf, traceFile } from './vm-loop.js';

const HASH = `function f(s) { let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return h >>> 0; }`;
// Its highest bit is set, so `>>>` and `>>` differ.
const hash = compile(HASH, { seed: 4 }).source(['foobar']);

test('the same recording gives the same numbers, and one of which less is read gives others', { skip }, async (t) => {
  const file = await traceFile(t, hash);
  const read = async () => numbersOf([await readSaved(file)]);
  const before = await read();
  const name = path.basename(file);
  assert.ok(before[`saved ${name} says1 steps`] > 50);
  assert.equal(before[`saved ${name} says1 explained`], before[`saved ${name} says1 steps`]);
  assert.equal(before[`saved ${name} values odd`], 0);
  assert.deepEqual(heldAgainst(before, await read()), { lines: [], worse: false });
  fs.copyFileSync(await traceFile(t, compile(HASH, { seed: 4 }).source(['foo'])), file);
  const { lines, worse } = heldAgainst(before, await read());
  assert.ok(
    lines.some((line) => line.startsWith('WORSE') && line.includes('says1 explained')),
    lines.join('\n'),
  );
  assert.equal(worse, true);
});

// The same trace, with another name for a bytecode
const withOther = (records, name, other) =>
  records.map((r) => {
    const value = r.fields.value?.replaceAll?.(`"${name}`, `"${other}`);
    return r.kind === 'FunctionCode' ? { ...r, fields: { ...r.fields, value } } : r;
  });

// A wrong calculation agrees with itself: formulas, answers and the state stay as they are. Here the recorded code says
// `>>` where V8 had run `>>>`, which is the same as a wrong line in the table.
test('a mistake in the table of calculations is seen against the values of V8', { skip }, async () => {
  const [records] = await traceOf(hash, undefined, undefined, undefined, { isWhole: true });
  const right = valuesOf(records);
  assert.equal(right.odd, 0);
  assert.ok(right.compared > 100);
  const wrong = valuesOf(withOther(records, 'ShiftRightLogical', 'ShiftRight'));
  assert.ok(wrong.odd > 0);
  const numbers = (values) => numbersOf([{ name: 'a', part: 'own', values }]);
  assert.equal(changesSince(numbers(right), numbers(wrong)).worse, true);
});

// V8 does not write down what a jump asks, so only the way it took can tell. The same for a wrong idea of what is true.
test('a mistake in what a jump asks is seen against the way that V8 took', { skip }, async () => {
  const code = `function f(s) {
    let n = 0;
    for (const x of [0, 1, '', 'a', null, undefined, NaN, 0n, 1n, {}, -0]) {
      if (x) n += 1;
      if (x === null) n += 10;
      if (x !== undefined) n += 100;
      n += (x ?? 1000) === 1000 ? 1000 : 0;
      if (x?.a) n++;
    }
    return n + s;
  }
  Symbol.for(f(''));`;
  const [records] = await traceOf(code);
  assert.equal(valuesOf(records).odd, 0);
  const names = ['JumpIfToBooleanFalse', 'JumpIfNotNull', 'JumpIfUndefined', 'JumpIfUndefinedOrNull', 'JumpIfFalse'];
  const others = ['JumpIfToBooleanTrue', 'JumpIfNull', 'JumpIfNotUndefined', 'JumpIfNotNull', 'JumpIfTrue'];
  const inCode = names.filter((name) => records.some((r) => r.fields.value?.includes?.(`"${name}"`)));
  assert.ok(inCode.length > 2, `only ${inCode}`);
  for (const name of inCode) {
    const wrong = withOther(records, `${name}"`, `${others[names.indexOf(name)]}"`);
    assert.ok(valuesOf(wrong).odd > 0, name);
  }
});

test('another program with the same counts is named, and so is what was not run', () => {
  const counts = ['steps', 'explained', 'opcodes', 'known', 'instructions', 'missing', 'assumed', 'tried', 'same'];
  const says = [{ state: 4, ...Object.fromEntries(counts.map((name) => [name, 3])) }];
  const values = { odd: 0, compared: 3 };
  const of = (name, code) => numbersOf([{ name, part: 'saved', says, values, lines: 4, code }]);
  const { lines, worse } = heldAgainst({ ...of('a', 1), ...of('b', 1) }, of('a', 2));
  assert.deepEqual(lines, ['changed  saved a code: another text', 'not run  b']);
  assert.equal(worse, false);
  const fell = heldAgainst(of('a', 1), numbersOf([{ name: 'a', part: 'saved', failed: 'time' }]));
  assert.equal(fell.worse, true);
});

test('a folder stands for its traces, and two of one name are refused', (t) => {
  const folder = folderOf(t);
  const more = path.join(folder, 'more');
  fs.mkdirSync(more);
  for (const name of ['b.c1rec', 'a.c1rec', 'c.txt']) fs.writeFileSync(path.join(folder, name), '');
  assert.deepEqual(namesOf([folder, '3:4']), [path.join(folder, 'a.c1rec'), path.join(folder, 'b.c1rec'), '3:4']);
  fs.writeFileSync(path.join(more, 'a.c1rec'), '');
  assert.throws(() => namesOf([folder, more]), /have the same name/);
});

test('the command writes the numbers and ends with 1 when one fell', { skip }, async (t) => {
  const file = await traceFile(t, LOOP);
  const kept = path.join(path.dirname(file), 'kept.json');
  const command = path.join(import.meta.dirname, '../bench/benchmark/saved.js');
  const run = (...more) =>
    new Promise((done) => {
      execFile(process.execPath, [command, file, ...more], (error, out) => done({ code: error?.code ?? 0, out }));
    });
  const first = await run('--json', kept);
  assert.doesNotMatch(first.out, /failed/);
  assert.match(first.out, /A wrong calculation that shows in none of them is not seen/);
  assert.equal(first.code, 0);
  const same = await run('--against', kept);
  assert.deepEqual([same.code, /No number changed\s+Nothing fell/.test(same.out)], [0, true], same.out);
  const numbers = JSON.parse(fs.readFileSync(kept, 'utf8'));
  const key = Object.keys(numbers).find((k) => k.endsWith(' says1 explained'));
  fs.writeFileSync(kept, JSON.stringify({ ...numbers, [key]: numbers[key] + 1 }));
  const worse = await run('--against', kept);
  assert.equal(worse.code, 1);
  assert.match(worse.out, /WORSE.*says1 explained/);
});
